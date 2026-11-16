import type {TgpuRoot, TgpuCommandEncoder, TgpuComputePass} from 'typegpu';
import type {GPUSharedFence, GPUSharedTextureMemory} from 'react-native-webgpu';
import type {ReconstructCapabilities, ReconstructFrameWork, ReconstructLoadWork, ReconstructPipeline, ReconstructTimingMeasurement} from './reconstructContracts';

declare const GPUBufferUsage: {QUERY_RESOLVE:number; COPY_SRC:number; COPY_DST:number; MAP_READ:number};
declare const GPUTextureUsage: {RENDER_ATTACHMENT:number; TEXTURE_BINDING:number};
declare const GPUMapMode: {READ:number};

interface TimingSlot {
  index:number;resolve:GPUBuffer;readback:GPUBuffer;busy:boolean;
  id:string;generation:number;frameId:number;cameraFrameId:number;
  inference:boolean;render:boolean;bytes:number;
  beganAt:number;
}
export type ReconstructTimingSink=(id:string,measurement:ReconstructTimingMeasurement)=>void;

/** Three bounded slots. Inference-only and draw-only map 16 B; combined work
 * maps 32 B (four uint64 timestamps). No pixel buffers or submission waits. */
export class ReconstructTelemetry {
  readonly available:boolean;
  private readonly inferenceQuery?:GPUQuerySet;
  private renderQuery?:GPUQuerySet;
  private experimentalRenderProbe=false;
  private diagnosticBudget=0;
  private readonly slots:TimingSlot[]=[];
  private current?:TimingSlot;
  private destroyed=false;
  constructor(private readonly root:TgpuRoot){
    this.available=root.device.features.has('timestamp-query');
    if(!this.available)return;
    this.inferenceQuery=root.device.createQuerySet({type:'timestamp',count:6,label:'Reconstruct inference-only timestamps'});
    for(let index=0;index<3;index++)this.slots.push({index,busy:false,id:'',generation:0,frameId:0,cameraFrameId:0,inference:false,render:false,bytes:0,beganAt:0,
      resolve:root.device.createBuffer({size:512,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC,label:`Query resolve ${index}`}),
      readback:root.device.createBuffer({size:32,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ,label:`16/32-byte GPU telemetry ${index}`})});
  }
  configureDiagnostics(enabled:boolean):void{
    this.experimentalRenderProbe=enabled;this.diagnosticBudget=enabled?8:0;
    if(enabled&&this.available&&!this.renderQuery)this.renderQuery=this.root.device.createQuerySet({type:'timestamp',count:6,label:'Experimental render-only timestamps'});
  }
  private reserve(work:ReconstructFrameWork):TimingSlot|undefined{
    if(this.current){if(this.current.id!==work.id)throw new Error('GPU timing work was not submitted or cancelled');return this.current;}
    const slot=!this.destroyed&&this.inferenceQuery?this.slots.find(value=>!value.busy):undefined;
    if(!slot)return;
    Object.assign(slot,{busy:true,id:work.id,generation:work.generation,frameId:work.frameId,cameraFrameId:work.cameraFrameId??work.frameId,inference:false,render:false,bytes:0,beganAt:performance.now()});
    this.current=slot;return slot;
  }
  beginInferencePass(encoder:TgpuCommandEncoder,work:ReconstructFrameWork):TgpuComputePass{
    const slot=this.reserve(work);if(!slot)return encoder.beginComputePass();
    slot.inference=true;
    return encoder.beginComputePass({timestampWrites:{querySet:this.inferenceQuery!,beginningOfPassWriteIndex:slot.index*2,endOfPassWriteIndex:slot.index*2+1}});
  }
  /** Scope is the actual camera/relight fullscreen render pass, equivalent to
   * native Metal's presentation command duration, not inference or surface AO. */
  renderTimestampWrites(work:ReconstructFrameWork):GPURenderPassTimestampWrites|undefined{
    if(!this.experimentalRenderProbe||work.timingDebug!==true||!this.renderQuery)return;
    const slot=this.reserve(work);if(!slot)return;
    slot.render=true;
    return {querySet:this.renderQuery!,beginningOfPassWriteIndex:slot.index*2,endOfPassWriteIndex:slot.index*2+1};
  }
  resolve(encoder:TgpuCommandEncoder):void{
    if(!this.current||!this.inferenceQuery)return;
    const slot=this.current,raw=this.root.unwrap(encoder);slot.bytes=0;
    if(slot.inference){
      raw.resolveQuerySet(this.inferenceQuery,slot.index*2,2,slot.resolve,0);
      raw.copyBufferToBuffer(slot.resolve,0,slot.readback,0,16);slot.bytes=16;
    }
    if(slot.render){
      // Independent counter sample buffers and 256-byte-aligned resolve offsets
      // isolate Metal render counters from compute counters on tile GPUs.
      const offset=slot.inference?256:0;
      raw.resolveQuerySet(this.renderQuery!,slot.index*2,2,slot.resolve,offset);
      raw.copyBufferToBuffer(slot.resolve,offset,slot.readback,slot.bytes,16);slot.bytes+=16;
    }
  }
  afterSubmit(sink?:ReconstructTimingSink):void{
    const slot=this.current;this.current=undefined;if(!slot)return;
    if(!slot.bytes){slot.busy=false;return;}
    void slot.readback.mapAsync(GPUMapMode.READ,0,slot.bytes).then(()=>{
      if(this.destroyed)return;
      const view=new DataView(slot.readback.getMappedRange(0,slot.bytes));
      const pair=(offset:number)=>{
        const begin=view.getBigUint64(offset,true),end=view.getBigUint64(offset+8,true);
        const milliseconds=end>begin?Number(end-begin)/1_000_000:undefined;
        const status=begin===0n?'zero-begin':end===0n?'zero-end':end<=begin?'non-increasing':milliseconds===undefined||!Number.isFinite(milliseconds)||milliseconds>60_000?'out-of-range':'valid';
        return {begin:begin.toString(),end:end.toString(),status,milliseconds:status==='valid'?milliseconds:undefined};
      };
      const inference=slot.inference?pair(0):undefined;
      const render=slot.render?pair(slot.inference?16:0):undefined;
      const diagnostic=this.diagnosticBudget>0?{backend:'separate-query-sets/raw-render-pass-v2',slot:slot.index,readbackArrivalWallMilliseconds:performance.now()-slot.beganAt,
        inference:inference?{begin:inference.begin,end:inference.end,status:inference.status}:undefined,
        render:render?{begin:render.begin,end:render.end,status:render.status}:undefined}:undefined;
      if(diagnostic)this.diagnosticBudget--;
      if(inference?.milliseconds===undefined&&render?.milliseconds===undefined&&!diagnostic)return;
      sink?.(slot.id,{generation:slot.generation,frameId:slot.frameId,cameraFrameId:slot.cameraFrameId,
        measurement:'timestamp-query',inferenceGpuMilliseconds:inference?.milliseconds,renderGpuMilliseconds:render?.milliseconds,
        renderTimestampStatus:render?.status,diagnostic,telemetryReadbackBytes:slot.bytes});
    }).catch(()=>{/* Device loss drops timing; the normal receipt owns failure. */}).finally(()=>{
      if(slot.readback.mapState==='mapped')slot.readback.unmap();slot.busy=false;
    });
  }
  cancelEncoding():void{if(this.current){this.current.busy=false;this.current=undefined;}}
  destroy():void{this.destroyed=true;this.cancelEncoding();for(const slot of this.slots){slot.readback.destroy();slot.resolve.destroy();}this.inferenceQuery?.destroy();this.renderQuery?.destroy();}
}

/** Fail at selection time with the missing native capability, not on frame 1. */
export function reconstructRequiredFeatures(adapter:GPUAdapter,pipeline:ReconstructPipeline):GPUFeatureName[] {
  const has=(feature:string)=>adapter.features.has(feature as GPUFeatureName);
  if(!has('shader-f16'))throw new Error('WebGPU preflight: DepthART requires shader-f16');
  if(!has('shared-texture-memory-iosurface'))throw new Error('WebGPU preflight: native camera input requires IOSurface shared-texture import');
  if(pipeline==='typegpuMetal'&&!has('shared-fence-mtl-shared-event'))throw new Error('WebGPU preflight: TypeGPU→Metal requires MTLSharedEvent shared fences');
  return ['shader-f16',...['shared-texture-memory-iosurface','shared-fence-mtl-shared-event','timestamp-query'].filter(has)] as GPUFeatureName[];
}

/** Validate real texture/fence creation under a WebGPU validation scope. Imports
 * do not begin access or submit GPU work, so the native triple pool stays free. */
export async function preflightReconstructDevice(device:GPUDevice,work:ReconstructLoadWork):Promise<ReconstructCapabilities> {
  const has=(feature:string)=>device.features.has(feature as GPUFeatureName);
  const capabilities:ReconstructCapabilities={shaderF16:has('shader-f16'),iosurfaceImport:has('shared-texture-memory-iosurface'),
    sharedEvent:has('shared-fence-mtl-shared-event'),r32RenderAttachment:false,nativeIOSurfacePool:work.nativeCapabilities?.r32FloatIOSurface===true,
    timestampQuery:has('timestamp-query'),nativeWindowPresentation:typeof globalThis.RNWebGPU?.MakeWebGPUCanvasContextFromNativeWindow==='function',
    nativePresentationHandoff:work.nativeCapabilities?.nativePresentationHandoff===true,
    effectiveOptions:{inferenceInputSize:[448,448],modelOutput:'f32-hwc4',
      sharedOutput:work.pipeline==='typegpuMetal'?'r32float':null,sharedOutputUsage:work.pipeline==='typegpuMetal'?'render-attachment':null,
      sharedStorageBinding:false,inferenceGpuTiming:has('timestamp-query')?'timestamp-query':'unavailable',
      renderGpuTiming:work.pipeline==='typegpu'&&work.timingDebug===true&&has('timestamp-query')?'timestamp-query':'unavailable',
      producerCompletionTiming:work.pipeline==='typegpuMetal'?'shared-event-wall':'queue-completion-wall',
      telemetryBytesPerSample:has('timestamp-query')?(work.pipeline==='typegpu'&&work.timingDebug===true?32:16):0,pixelReadbackBytes:0,
      presentationOwner:work.pipeline==='typegpu'?'native-preroll-then-dawn':'native-metal',
      timestampBackend:work.timingDebug===true?'separate-query-sets/raw-render-pass-v2':'standard-typegpu/inference-only',experimentalRenderProbe:work.timingDebug===true}};
  if(!capabilities.shaderF16||!capabilities.iosurfaceImport)throw new Error('WebGPU preflight: the requested device lacks DepthART native input features');
  if(work.pipeline==='typegpu'&&(!capabilities.nativeWindowPresentation||!capabilities.nativePresentationHandoff)) {
    throw new Error('WebGPU preflight: pure TypeGPU requires the native-window presentation API and an acknowledged native camera handoff');
  }
  if(work.pipeline==='typegpuMetal'&&(!capabilities.sharedEvent||!capabilities.nativeIOSurfacePool||!work.preflightSurface)) {
    throw new Error(`WebGPU preflight: native R32Float IOSurface / MTLSharedEvent failed: ${work.nativeCapabilities?.error??'missing native triple pool'}`);
  }
  let texture:GPUTexture|undefined,memory:GPUSharedTextureMemory|undefined,fence:GPUSharedFence|undefined;
  device.pushErrorScope('validation');
  let failure:unknown;
  try {
    const descriptor:GPUTextureDescriptor={size:[448,448],format:'r32float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING};
    if(work.pipeline==='typegpuMetal'){
      const surface=work.preflightSurface!;
      memory=device.importSharedTextureMemory({handle:BigInt(surface.pointer),label:'R32 IOSurface preflight'});
      texture=memory.createTexture(descriptor);
      fence=device.importSharedFence({type:'mtl-shared-event',handle:BigInt(surface.waitFence.pointer),label:'Metal return-event preflight'});
    }else texture=device.createTexture(descriptor);
    texture.createView();
    if(texture.format!=='r32float')throw new Error('WebGPU preflight: the shared texture is not R32Float');
    capabilities.r32RenderAttachment=true;
  }catch(error){failure=error;}
  finally {fence?.destroy();texture?.destroy();memory?.destroy();}
  const validation=await device.popErrorScope();
  if(failure)throw new Error(`WebGPU preflight: ${failure instanceof Error?failure.message:String(failure)}`);
  if(validation)throw new Error(`WebGPU preflight: R32Float render attachment: ${validation.message}`);
  return capabilities;
}
