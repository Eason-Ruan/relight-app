import {afterEach, describe, expect, it, vi} from 'vitest';
import type {TgpuRoot,TgpuCommandEncoder} from 'typegpu';
import type {ReconstructFrameWork,ReconstructLoadWork,ReconstructTimingMeasurement} from './reconstructContracts';
import {ReconstructTelemetry,preflightReconstructDevice,reconstructRequiredFeatures} from './reconstructTelemetry';

afterEach(()=>vi.unstubAllGlobals());
function globals(){
  vi.stubGlobal('GPUBufferUsage',{QUERY_RESOLVE:512,COPY_SRC:4,COPY_DST:8,MAP_READ:1});
  vi.stubGlobal('GPUTextureUsage',{RENDER_ATTACHMENT:16,TEXTURE_BINDING:4});vi.stubGlobal('GPUMapMode',{READ:1});
}
function timingHarness(supported=true){
  globals();
  const reads:Array<{finish:()=>void;mapAsync:ReturnType<typeof vi.fn>;destroy:ReturnType<typeof vi.fn>}>=[];
  const device={features:new Set(supported?['timestamp-query']:[]),createQuerySet:vi.fn(()=>({destroy:vi.fn()})),createBuffer:vi.fn((descriptor:{size:number})=>{
    if(descriptor.size>=256)return {destroy:vi.fn()};
    let finish!:()=>void;
    const bytes=new ArrayBuffer(32),view=new DataView(bytes);
    // Above the largest exactly representable JS integer: subtract as uint64.
    view.setBigUint64(0,9007199254740993n,true);view.setBigUint64(8,9007199255975560n,true);
    view.setBigUint64(16,9007199254740993n,true);view.setBigUint64(24,9007199257240993n,true);
    const buffer={mapState:'unmapped',getMappedRange:vi.fn(()=>bytes),unmap:vi.fn(()=>{buffer.mapState='unmapped';}),destroy:vi.fn(),
      mapAsync:vi.fn(()=>new Promise<void>(resolve=>{finish=()=>{buffer.mapState='mapped';resolve();};}))};
    reads.push({...buffer,finish:()=>finish()});return buffer;
  })};
  const raw={resolveQuerySet:vi.fn(),copyBufferToBuffer:vi.fn()};
  const root={device,unwrap:()=>raw} as unknown as TgpuRoot;
  const encoder={beginComputePass:vi.fn(()=>({end:vi.fn()}))} as unknown as TgpuCommandEncoder;
  const timer=new ReconstructTelemetry(root);
  const work=(id:number)=>({id:`frame-${id}`,frameId:id,generation:9,timingDebug:true} as ReconstructFrameWork);
  return {timer,encoder,reads,raw,device,work};
}

describe('inference timestamp telemetry',()=>{
  it('measures only compute with a bounded 3-slot ring and asynchronously reads exactly 16 timestamp bytes',async()=>{
    const h=timingHarness();const measured:ReconstructTimingMeasurement[]=[];
    for(let i=1;i<=4;i++){
      h.timer.beginInferencePass(h.encoder,h.work(i));h.timer.resolve(h.encoder);h.timer.afterSubmit((_id,value)=>measured.push(value));
    }
    expect(h.device.createQuerySet).toHaveBeenCalledTimes(1);
    expect(h.device.createQuerySet).toHaveBeenCalledWith(expect.objectContaining({type:'timestamp',count:6}));
    expect(h.device.createBuffer).toHaveBeenCalledTimes(6);
    expect(h.raw.resolveQuerySet.mock.calls.map(call=>call.slice(1,3))).toEqual([[0,2],[2,2],[4,2]]);
    expect(h.raw.copyBufferToBuffer.mock.calls.every(call=>call[4]===16)).toBe(true);
    expect(measured).toEqual([]); // No waiting for telemetry in the submission path.
    for(const read of h.reads){expect(read.mapAsync).toHaveBeenCalledWith(1,0,16);read.finish();}
    await vi.waitFor(()=>expect(measured).toHaveLength(3));
    expect(measured[0]).toEqual({generation:9,frameId:1,cameraFrameId:1,measurement:'timestamp-query',inferenceGpuMilliseconds:1.234567,renderGpuMilliseconds:undefined,telemetryReadbackBytes:16});
    h.timer.destroy();for(const read of h.reads)expect(read.destroy).toHaveBeenCalledOnce();
  });
  it('does not fabricate a GPU duration or allocate query/readback buffers when unsupported',()=>{
    const h=timingHarness(false);const sink=vi.fn();
    h.timer.beginInferencePass(h.encoder,h.work(1));h.timer.resolve(h.encoder);h.timer.afterSubmit(sink);
    expect(h.timer.available).toBe(false);expect(h.device.createQuerySet).not.toHaveBeenCalled();
    expect(h.device.createBuffer).not.toHaveBeenCalled();expect(sink).not.toHaveBeenCalled();h.timer.destroy();
  });
  it('returns separate inference and actual render GPU durations with one asynchronous 32-byte readback',async()=>{
    const h=timingHarness(),measurements:ReconstructTimingMeasurement[]=[];
    h.timer.configureDiagnostics(true);
    const work={...h.work(7),cameraFrameId:12};
    h.timer.beginInferencePass(h.encoder,work);
    expect(h.timer.renderTimestampWrites(work)).toMatchObject({beginningOfPassWriteIndex:0,endOfPassWriteIndex:1});
    h.timer.resolve(h.encoder);h.timer.afterSubmit((_id,value)=>measurements.push(value));
    expect(h.raw.resolveQuerySet.mock.calls.map(call=>call.slice(1,3))).toEqual([[0,2],[0,2]]);
    expect(h.raw.resolveQuerySet.mock.calls[0]?.[0]).not.toBe(h.raw.resolveQuerySet.mock.calls[1]?.[0]);
    expect(h.reads[0]!.mapAsync).toHaveBeenCalledWith(1,0,32);
    h.reads[0]!.finish();await vi.waitFor(()=>expect(measurements).toHaveLength(1));
    expect(measurements[0]).toMatchObject({frameId:7,cameraFrameId:12,inferenceGpuMilliseconds:1.234567,renderGpuMilliseconds:2.5,telemetryReadbackBytes:32});
    h.timer.destroy();
  });
  it('times camera/light redraws without inventing inference or advancing its history, using 16 bytes',async()=>{
    const h=timingHarness(),measurements:ReconstructTimingMeasurement[]=[];
    h.timer.configureDiagnostics(true);
    const work={...h.work(3),op:'draw' as const,cameraFrameId:20};
    h.timer.renderTimestampWrites(work);h.timer.resolve(h.encoder);h.timer.afterSubmit((_id,value)=>measurements.push(value));
    expect(h.raw.resolveQuerySet.mock.calls[0]?.slice(1,3)).toEqual([0,2]);
    expect(h.reads[0]!.mapAsync).toHaveBeenCalledWith(1,0,16);
    h.reads[0]!.finish();await vi.waitFor(()=>expect(measurements).toHaveLength(1));
    expect(measurements[0]).toMatchObject({frameId:3,cameraFrameId:20,renderGpuMilliseconds:1.234567,telemetryReadbackBytes:16});
    expect(measurements[0]?.inferenceGpuMilliseconds).toBeUndefined();h.timer.destroy();
  });
  it('keeps experimental render probes off for the ordinary application path',()=>{
    const h=timingHarness();
    expect(h.timer.renderTimestampWrites(h.work(1))).toBeUndefined();
    expect(h.device.createQuerySet).toHaveBeenCalledTimes(1);
    h.timer.configureDiagnostics(true);
    expect(h.timer.renderTimestampWrites({...h.work(1),timingDebug:false})).toBeUndefined();
    h.timer.destroy();
  });
  it('records bounded raw decimal timestamps only when benchmark diagnostics opt in',async()=>{
    const h=timingHarness(),measurements:ReconstructTimingMeasurement[]=[];
    h.timer.configureDiagnostics(true);
    for(let index=0;index<10;index++){
      const work={...h.work(index),cameraFrameId:index+10};
      h.timer.renderTimestampWrites(work);h.timer.resolve(h.encoder);h.timer.afterSubmit((_id,value)=>measurements.push(value));
      h.reads[0]!.finish();await vi.waitFor(()=>expect(measurements).toHaveLength(index+1));
    }
    expect(measurements.filter(value=>value.diagnostic)).toHaveLength(8);
    expect(measurements[0]?.diagnostic?.render).toEqual({begin:'9007199254740993',end:'9007199255975560',status:'valid'});
    h.timer.destroy();
  });
});

describe('reconstruct capability preflight',()=>{
  const features=['shader-f16','shared-texture-memory-iosurface','shared-fence-mtl-shared-event','timestamp-query'];
  it('requires native AR input and hybrid fences explicitly; timestamps remain optional',()=>{
    const adapter=(values:string[])=>({features:new Set(values)} as unknown as GPUAdapter);
    expect(reconstructRequiredFeatures(adapter(features),'typegpuMetal')).toContain('timestamp-query');
    expect(reconstructRequiredFeatures(adapter(features.slice(0,3)),'typegpuMetal')).not.toContain('timestamp-query');
    expect(()=>reconstructRequiredFeatures(adapter(['shader-f16']),'typegpu')).toThrow('IOSurface');
    expect(()=>reconstructRequiredFeatures(adapter(features.slice(0,2)),'typegpuMetal')).toThrow('MTLSharedEvent');
  });
  it('tests native R32 texture/fence creation without beginning shared access and exposes effective options',async()=>{
    globals();
    const texture={format:'r32float',createView:vi.fn(),destroy:vi.fn()};
    const fence={destroy:vi.fn()};const memory={createTexture:vi.fn(()=>texture),destroy:vi.fn(),beginAccess:vi.fn()};
    const device={features:new Set(features),pushErrorScope:vi.fn(),popErrorScope:vi.fn(async()=>null),
      importSharedTextureMemory:vi.fn(()=>memory),importSharedFence:vi.fn(()=>fence)} as unknown as GPUDevice;
    const work={kind:'load',pipeline:'typegpuMetal',nativeCapabilities:{r32FloatIOSurface:true,sharedEvent:true,slots:3,error:null},
      preflightSurface:{pointer:'123',waitFence:{pointer:'456',value:'0'}}} as ReconstructLoadWork;
    const capabilities=await preflightReconstructDevice(device,work);
    expect(capabilities.r32RenderAttachment).toBe(true);expect(capabilities.nativeIOSurfacePool).toBe(true);
    expect(capabilities.effectiveOptions).toMatchObject({sharedOutput:'r32float',sharedStorageBinding:false,inferenceGpuTiming:'timestamp-query',telemetryBytesPerSample:16,pixelReadbackBytes:0});
    expect(memory.beginAccess).not.toHaveBeenCalled();expect(texture.destroy).toHaveBeenCalledOnce();expect(fence.destroy).toHaveBeenCalledOnce();
  });
  it('refuses pure presentation before both its native API and native drain handshake are available',async()=>{
    globals();
    const device={features:new Set(features)} as unknown as GPUDevice;
    const work={kind:'load',pipeline:'typegpu',nativeCapabilities:{nativePresentationHandoff:true}} as ReconstructLoadWork;
    await expect(preflightReconstructDevice(device,work)).rejects.toThrow('native-window');
    vi.stubGlobal('RNWebGPU',{MakeWebGPUCanvasContextFromNativeWindow:()=>({})});
    await expect(preflightReconstructDevice(device,{...work,nativeCapabilities:{...work.nativeCapabilities!,nativePresentationHandoff:false}})).rejects.toThrow('handoff');
  });
});
