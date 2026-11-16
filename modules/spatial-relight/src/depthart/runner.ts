import './runtimeCompatibility';
import { AppState } from 'react-native';
import { createVideoFrameFromNativeBuffer, GPUBufferUsage, GPUMapMode, type NativeVideoFrame } from 'react-native-webgpu';
import { tgpu, type TgpuRoot } from 'typegpu';
import { parseDepthBundle } from './inference/bundle';
import { DepthInferencePlan } from './inference/depthart';
import type { SceneContext, SessionState } from '../types';
import {createReconstructRunner} from './reconstructRunner';
import type {ReconstructNative} from './reconstructContracts';

import type {DepthARTModel, DepthARTNative, DepthARTWork, LoadWork, FrameWork} from './contracts';
const isDepthART = (state: SessionState) => !state.pipeline && state.depthSource !== 'sceneDepth' &&
  (state.depthModel === 'depthartSmall' || state.depthModel === 'depthartBase' || state.depthModel === 'depthartLarge');
const failure = (error: unknown) => `${error instanceof Error ? error.message : String(error)}。可手动切换 DA V2 / DA3（CoreML CPU+ANE）。`;

/** The native scheduler owns the queue and frame lifetime. This runner consumes
 * one lease at a time and acknowledges every load/frame, including failures. */
class SessionRunner {
  private selected = true;
  private closed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;
  private root?: TgpuRoot;
  private plan?: DepthInferencePlan;
  private readback?: GPUBuffer;
  private loaded?: DepthARTModel;
  private deviceFailure?: string;
  private latestEventSeq = -1;
  private readonly context: SceneContext;
  constructor(private readonly native: DepthARTNative, state: SessionState) {
    this.context = {sessionId: state.sessionId, sceneEpoch: state.sceneEpoch, requestId: 'depthart-runner'};
    this.observe(state);
  }
  observe(state: SessionState): void {
    if (state.eventSeq < this.latestEventSeq) return;
    this.latestEventSeq = state.eventSeq;
    this.selected = isDepthART(state) && state.lifecycle !== 'closed';
    if (!this.selected && !this.running) this.release();
    if (this.selected && !this.running && !this.closed) this.schedule(0);
  }
  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    if (!this.running) this.release();
  }
  private schedule(delay = 40): void {
    if (this.timer || this.closed) return;
    this.timer = setTimeout(() => { this.timer = undefined; void this.pump(); }, delay);
  }
  private release(): void {
    this.readback?.destroy(); this.readback = undefined;
    this.plan?.destroy(); this.plan = undefined;
    const root = this.root; this.root = undefined;
    root?.destroy(); root?.device.destroy();
    this.loaded = undefined; this.deviceFailure = undefined;
  }
  private async load(work: LoadWork): Promise<void> {
    this.release();
    const adapter = await navigator.gpu.requestAdapter({powerPreference: 'high-performance'});
    if (!adapter || adapter.info?.isFallbackAdapter) throw new Error('设备没有可用的原生 WebGPU 适配器');
    // Bundled balanced models contain native-f16 kernels. Never substitute CoreML,
    // CPU inference, a browser texture effect, or an untracked network model.
    if (!adapter.features.has('shader-f16')) throw new Error('当前 WebGPU 设备不支持 DepthART 所需 shader-f16');
    const device = await adapter.requestDevice({requiredFeatures: ['shader-f16'], requiredLimits: {
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      maxBufferSize: adapter.limits.maxBufferSize,
      maxStorageBuffersPerShaderStage: Math.min(10, adapter.limits.maxStorageBuffersPerShaderStage),
    }});
    device.lost.then(info => { if (this.root?.device === device) this.deviceFailure = `WebGPU device lost: ${info.message}`; });
    device.addEventListener('uncapturederror', event => { if (this.root?.device === device) this.deviceFailure = event.error.message; });
    this.root = tgpu.initFromDevice({device});
    const bundle = parseDepthBundle(await this.native.readDepthARTBundle(this.context, work.model));
    const output = bundle.tensorById.get(bundle.output.tensorId);
    if (!output || output.dtype !== 'f32' || output.layout !== 'hwc4' || output.shape.slice(-2).some(n => n !== 448)) {
      throw new Error('DepthART 输出契约不匹配（需要 448×448 f32 HWC4）');
    }
    this.plan = new DepthInferencePlan(this.root, bundle);
    await this.plan.initAsync();
    this.readback = device.createBuffer({size: 448 * 448 * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
    this.loaded = work.model;
  }
  private async infer(work: FrameWork): Promise<{bytes: ArrayBuffer; milliseconds: number}> {
    if (this.deviceFailure) throw new Error(this.deviceFailure);
    const root = this.root, plan = this.plan, readback = this.readback;
    if (!root || !plan || !readback || this.loaded !== work.model) throw new Error('DepthART 推理模型尚未就绪');
    if (work.width !== 448 || work.height !== 448 || work.modelToImage.length !== 9 || work.contentRect.length !== 4) throw new Error('相机帧几何不匹配');
    let frame: NativeVideoFrame | undefined;
    let external: GPUExternalTexture | undefined;
    const start = performance.now();
    try {
      frame = createVideoFrameFromNativeBuffer(BigInt(work.pointer));
      external = root.device.importExternalTexture({source: frame, rotation: 0, mirrored: false, colorSpace: 'srgb'});
      const encoder = root['~unstable'].createCommandEncoder();
      const pass = encoder.beginComputePass();
      plan.encodeFrame(pass, external, work);
      pass.end();
      root.unwrap(encoder).copyBufferToBuffer(plan.outputBuffer, 0, readback, 0, work.width * work.height * 16);
      encoder.submit();
      // Import owns native surface access through submission; Swift owns the
      // original FramePacket until binary output has reached its consumer.
      external.destroy(); external = undefined;
      frame.release(); frame = undefined;
      await readback.mapAsync(GPUMapMode.READ);
      if (this.deviceFailure) throw new Error(this.deviceFailure);
      // No Float32Array / number[] pixel materialization. Expo copies the mapped
      // HWC4 binary bytes before unmap; Swift extracts .x and masks letterbox.
      return {bytes: readback.getMappedRange(), milliseconds: performance.now() - start};
    } finally {
      external?.destroy(); frame?.release();
    }
  }
  private async pump(): Promise<void> {
    if (this.running || this.closed || !this.selected) return;
    if (AppState.currentState !== 'active') { this.schedule(100); return; }
    this.running = true;
    let work: DepthARTWork | null = null;
    try {
      work = await this.native.takeDepthARTWork(this.context);
      if (work?.kind === 'finished') { this.closed = true; return; }
      if (work) {
        try {
          if (work.kind === 'load') {
            await this.load(work);
            await this.native.completeDepthARTWork(this.context, work.id, new ArrayBuffer(0), 0, null);
          } else {
            const result = await this.infer(work);
            try { await this.native.completeDepthARTWork(this.context, work.id, result.bytes, result.milliseconds, null); }
            finally { if (this.readback?.mapState === 'mapped') this.readback.unmap(); }
          }
        } catch (error) {
          if (this.readback?.mapState === 'mapped') this.readback.unmap();
          await this.native.completeDepthARTWork(this.context, work.id, new ArrayBuffer(0), 0, failure(error));
          this.release();
        }
      }
    } catch {
      // Native close drains borrowed work before removing its session. A missing
      // context after that boundary means this runner no longer has an owner.
      this.closed = true;
    } finally {
      this.running = false;
      if (!this.selected || this.closed) this.release();
      else this.schedule(work ? 0 : 40);
    }
  }
}

function createLegacyDepthARTRunner(native: DepthARTNative) {
  const sessions = new Map<string, SessionRunner>();
  return {
    observe(state: SessionState): void {
      let runner = sessions.get(state.sessionId);
      if (!runner && isDepthART(state) && state.lifecycle !== 'closed') {
        runner = new SessionRunner(native, state); sessions.set(state.sessionId, runner);
      } else { runner?.observe(state); }
    },
    close(sessionId: string): void { sessions.get(sessionId)?.close(); sessions.delete(sessionId); },
  };
}

/** The explicit reconstruction path and the retained legacy calibration path
 * share one public bootstrap. Native pipeline ownership prevents concurrent
 * use of the preview layer. */
export function createDepthARTRunner(native:DepthARTNative & ReconstructNative) {
  const legacy=createLegacyDepthARTRunner(native);
  const reconstruct=createReconstructRunner(native);
  return {
    observe(state:SessionState):void {legacy.observe(state);reconstruct.observe(state);},
    close(id:string):void {legacy.close(id);reconstruct.close(id);},
  };
}
