import {afterEach, describe, expect, it, vi} from 'vitest';
import type {TgpuRoot, TgpuCommandEncoder} from 'typegpu';
import type {DepthInferencePlan} from './inference/depthart';
import type {ReconstructFrameWork} from './reconstructContracts';
import {HybridDepthOutput} from './hybridDepthOutput';

function harness() {
  vi.stubGlobal('GPUTextureUsage', {RENDER_ATTACHMENT: 16, TEXTURE_BINDING: 4});
  const producer = [0,1].map(index => ({destroy: vi.fn(), export: vi.fn(() => ({type: 'mtl-shared-event', handle: 9007199254740993n + BigInt(index)}))}));
  const returnFence = {destroy: vi.fn()};
  const texture = {createView: vi.fn(() => ({})), destroy: vi.fn()};
  const memory = {createTexture: vi.fn(() => texture), beginAccess: vi.fn(),
    endAccess: vi.fn(() => ({initialized: true, fences: producer.map((fence,index) => ({fence, signaledValue: 9007199254740995n + BigInt(index)}))})), destroy: vi.fn()};
  const pipeline = {initAsync: vi.fn(async () => undefined), with: vi.fn(), draw: vi.fn()};
  pipeline.with.mockReturnValue(pipeline);
  const device = {importSharedTextureMemory: vi.fn(() => memory), importSharedFence: vi.fn(() => returnFence),
    queue: {onSubmittedWorkDone: vi.fn(async () => undefined)}};
  const root = {device, createBuffer: vi.fn(() => ({$usage: () => ({})})), createBindGroup: vi.fn(() => ({})),
    createRenderPipeline: vi.fn(() => pipeline)} as unknown as TgpuRoot;
  const output = new HybridDepthOutput(root, {outputBuffer: {}} as DepthInferencePlan);
  const work = {op: 'infer', outputSurface: {slot: 1,pointer: '1234567',width:448,height:448,format:'r32float',
    waitFence: {pointer:'7654321',value:'0'}}} as ReconstructFrameWork;
  const pass = {end: vi.fn()};
  const encoder = {beginRenderPass: vi.fn(() => pass)} as unknown as TgpuCommandEncoder;
  return {output,work,device,memory,texture,returnFence,producer,encoder,pipeline,pass};
}
afterEach(() => vi.unstubAllGlobals());

describe('hybrid shared-texture ownership', () => {
  it('uses render attachments, transfers every full-width fence, and holds them until native acknowledgement', () => {
    const h = harness();
    h.output.prepare(h.work); h.output.encode(h.encoder,h.work);
    expect(h.memory.createTexture).toHaveBeenCalledWith(expect.objectContaining({format:'r32float',usage:20}));
    expect(h.memory.beginAccess).toHaveBeenCalledWith(h.texture,false,[{fence:h.returnFence,signaledValue:0n}]);
    expect(h.pipeline.draw).toHaveBeenCalledWith(3);
    expect(h.pass.end).toHaveBeenCalledOnce();
    const {producerFences} = h.output.endAccess();
    expect(producerFences).toEqual([
      {pointer:'9007199254740993',value:'9007199254740995'},
      {pointer:'9007199254740994',value:'9007199254740996'},
    ]);
    for (const fence of h.producer) expect(fence.destroy).not.toHaveBeenCalled();
    expect(() => h.output.destroy()).toThrow('Acknowledge');
    h.output.releaseFences();
    for (const fence of h.producer) expect(fence.destroy).toHaveBeenCalledOnce();
    h.output.destroy();
    expect(h.returnFence.destroy).toHaveBeenCalledOnce();
    expect(h.memory.destroy).toHaveBeenCalledOnce();
  });
  it('caches the native imports while waiting for the new Metal return timeline before slot reuse', () => {
    const h = harness();
    h.output.prepare(h.work); h.output.endAccess(); h.output.releaseFences();
    const next = {...h.work,outputSurface:{...h.work.outputSurface!,waitFence:{pointer:'7654321',value:'17'}}};
    h.output.prepare(next);
    expect(h.device.importSharedTextureMemory).toHaveBeenCalledOnce();
    expect(h.device.importSharedFence).toHaveBeenCalledOnce();
    expect(h.memory.beginAccess).toHaveBeenLastCalledWith(h.texture,false,[{fence:h.returnFence,signaledValue:17n}]);
    h.output.endAccess(); h.output.releaseFences(); h.output.destroy();
  });
  it('drains a failed submission before ending access and never releases an open shared-memory lease', async () => {
    const h = harness();
    h.output.prepare(h.work);
    expect(() => h.output.destroy()).toThrow('End hybrid');
    const fences = await h.output.abort();
    expect(h.device.queue.onSubmittedWorkDone).toHaveBeenCalledOnce();
    expect(h.memory.endAccess).toHaveBeenCalledOnce();
    expect(fences).toHaveLength(2);
    expect(h.device.queue.onSubmittedWorkDone.mock.invocationCallOrder[0]).toBeLessThan(h.memory.endAccess.mock.invocationCallOrder[0]!);
    h.output.releaseFences(); h.output.destroy();
  });
});
