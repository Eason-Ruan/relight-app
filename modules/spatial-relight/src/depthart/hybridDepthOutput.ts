import {d, tgpu, type TgpuRoot, type TgpuCommandEncoder} from 'typegpu';
import type {GPUSharedFence, GPUSharedTextureMemory} from 'react-native-webgpu';
import type {DepthInferencePlan} from './inference/depthart';
import type {ReconstructFence, ReconstructFrameWork} from './reconstructContracts';

declare const GPUTextureUsage: {RENDER_ATTACHMENT: number; TEXTURE_BINDING: number};

const layout = tgpu.bindGroupLayout({
  disparity: {storage: d.arrayOf(d.vec4f)},
});
const fullscreen = tgpu.vertexFn({in: {index: d.builtin.vertexIndex}, out: {position: d.builtin.position}})(({index}) => {
  'use gpu';
  const x = d.f32((index << 1) & 2);
  const y = d.f32(index & 2);
  return {position: d.vec4f(x * 2 - 1, 1 - y * 2, 0, 1)};
});
const firstChannel = tgpu.fragmentFn({in: {position: d.builtin.position}, out: d.vec4f})(({position}) => {
  'use gpu';
  const index = d.u32(position.y) * 448 + d.u32(position.x);
  // R32Float render attachments retain signed finite IEEE float values. Other
  // channels are ignored. Validity/letterbox masking belongs to Metal, using the
  // same immutable contentRect. No normalization, quantization or CPU mapping.
  return d.vec4f(layout.$.disparity[index].x, 0, 0, 1);
});

interface SlotImport {
  pointer: string;
  memory: GPUSharedTextureMemory;
  texture: GPUTexture;
  view: GPUTextureView;
  returnFence: GPUSharedFence;
  returnPointer: string;
}

/** Native owns each IOSurface and release event. This object imports each once,
 * never creates a storage binding (rnwgpu's Dawn import explicitly forbids it),
 * and brackets the render-attachment write with Dawn shared-memory access. */
export class HybridDepthOutput {
  private readonly pipeline;
  private readonly bindGroup;
  private readonly slots = new Map<number, SlotImport>();
  private current?: SlotImport;
  private accessOpen = false;
  private exported: GPUSharedFence[] = [];
  private exportedStates: ReconstructFence[] = [];
  private destroyed = false;

  constructor(private readonly root: TgpuRoot, plan: DepthInferencePlan) {
    // This wrapper borrows the arena's GPUBuffer; the inference plan owns it.
    const output = root.createBuffer(d.arrayOf(d.vec4f, 448 * 448), plan.outputBuffer).$usage('storage');
    this.bindGroup = root.createBindGroup(layout, {disparity: output});
    this.pipeline = root.createRenderPipeline({vertex: fullscreen, fragment: firstChannel, targets: {format: 'r32float'}});
  }

  async initAsync(): Promise<void> { await this.pipeline.initAsync(); }

  prepare(work: ReconstructFrameWork): void {
    if (this.destroyed || this.accessOpen || this.exported.length) throw new Error('Hybrid surface access was not acknowledged');
    const surface = work.outputSurface;
    if (!surface || work.op !== 'infer' || surface.width !== 448 || surface.height !== 448 || surface.format !== 'r32float') {
      throw new Error('Expected a native 448×448 R32Float inference surface');
    }
    let slot = this.slots.get(surface.slot);
    if (slot && (slot.pointer !== surface.pointer || slot.returnPointer !== surface.waitFence.pointer)) {
      this.destroySlot(slot); this.slots.delete(surface.slot); slot = undefined;
    }
    if (!slot) {
      const memory = this.root.device.importSharedTextureMemory({handle: BigInt(surface.pointer), label: `Reconstruct R32 slot ${surface.slot}`});
      let texture: GPUTexture | undefined;
      let returnFence: GPUSharedFence | undefined;
      try {
        // Numeric flags come from the worker's installed native WebGPU globals.
        texture = memory.createTexture({label: `Reconstruct R32 slot ${surface.slot}`, size: [448,448],
          format: 'r32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING});
        returnFence = this.root.device.importSharedFence({type: 'mtl-shared-event', handle: BigInt(surface.waitFence.pointer)});
        slot = {pointer: surface.pointer, memory, texture, view: texture.createView(), returnFence, returnPointer: surface.waitFence.pointer};
        this.slots.set(surface.slot, slot);
      } catch (error) {
        returnFence?.destroy(); texture?.destroy(); memory.destroy(); throw error;
      }
    }
    slot.memory.beginAccess(slot.texture, false, [{fence: slot.returnFence, signaledValue: BigInt(surface.waitFence.value)}]);
    this.current = slot; this.accessOpen = true;
  }

  /** Append after plan.encodeFrame to the SAME encoder, before its submit(). */
  encode(encoder: TgpuCommandEncoder, work: ReconstructFrameWork): void {
    if (!this.accessOpen || !this.current || work.outputSurface?.pointer !== this.current.pointer) throw new Error('Hybrid surface has no open access');
    const pass = encoder.beginRenderPass({colorAttachments: {view: this.current.view, loadOp: 'clear', storeOp: 'store'}});
    this.pipeline.with(this.bindGroup).with(pass).draw(3);
    pass.end();
  }

  /** Call immediately after submit. Native retains every exported MTLSharedEvent
   * synchronously in finishReconstructWork; releaseFences is only safe after its
   * promise resolves, even on cancellation, close, or obsolete generations. */
  endAccess(): {producerFences: ReconstructFence[]} {
    if (!this.accessOpen || !this.current) return {producerFences: [...this.exportedStates]};
    const end = this.current.memory.endAccess(this.current.texture);
    this.accessOpen = false; this.current = undefined;
    // Keep ALL fences, not only index 0; Dawn may export more than one producer.
    this.exported = end.fences.map(state => state.fence);
    this.exportedStates = end.fences.map(state => {
      const info = state.fence.export();
      if (info.type !== 'mtl-shared-event') throw new Error('Hybrid producer did not export an MTLSharedEvent');
      return {pointer: info.handle.toString(), value: state.signaledValue.toString()};
    });
    if (!end.initialized) throw new Error('Dawn did not initialize the shared R32Float render attachment');
    return {producerFences: [...this.exportedStates]};
  }

  /** Failure acknowledgement is safe only after submitted GPU commands drain.
   * Normal successful inference uses native GPU waits and never awaits this. */
  async abort(): Promise<ReconstructFence[]> {
    try { await this.root.device.queue.onSubmittedWorkDone(); }
    finally { this.endAccess(); }
    return [...this.exportedStates];
  }

  releaseFences(): void {
    for (const fence of this.exported) fence.destroy();
    this.exported = []; this.exportedStates = [];
  }

  destroy(): void {
    if (this.accessOpen) throw new Error('End hybrid shared-memory access before destroy');
    if (this.exported.length) throw new Error('Acknowledge producer fences before destroy');
    for (const slot of this.slots.values()) this.destroySlot(slot);
    this.slots.clear(); this.destroyed = true;
  }

  private destroySlot(slot: SlotImport): void {
    slot.returnFence.destroy(); slot.texture.destroy(); slot.memory.destroy();
  }
}
