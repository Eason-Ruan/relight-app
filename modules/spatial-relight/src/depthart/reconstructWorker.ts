// This module is import-forwarded by Worklets bundle mode. Its module state,
// TypeGPU root, model weights and command encoding live on the GPU runtime.
import './runtimeCompatibility';
import {tgpu, type TgpuRoot} from 'typegpu';
import type {NativeVideoFrame} from 'react-native-webgpu';
import {parseDepthBundle} from './inference/bundle';
import {DepthInferencePlan} from './inference/depthart';
import {ReconstructRenderer} from './reconstructRenderer';
import {HybridDepthOutput} from './hybridDepthOutput';
import {ReconstructTelemetry,reconstructRequiredFeatures,preflightReconstructDevice,type ReconstructTimingSink} from './reconstructTelemetry';
import type {DepthARTModel} from './contracts';
import type {ReconstructWork,ReconstructReceipt} from './reconstructContracts';

let root:TgpuRoot|undefined;
let plan:DepthInferencePlan|undefined;
let renderer:ReconstructRenderer|undefined;
let hybrid:HybridDepthOutput|undefined;
let telemetry:ReconstructTelemetry|undefined;
let loaded:DepthARTModel|undefined;
let deviceFailure:string|undefined;

export async function closeReconstructWorker():Promise<void> {
  if(root) await root.device.queue.onSubmittedWorkDone().catch(()=>undefined);
  telemetry?.destroy();telemetry=undefined;
  hybrid?.releaseFences();hybrid?.destroy();hybrid=undefined;
  renderer?.destroy();renderer=undefined;plan?.destroy();plan=undefined;
  const previous=root;root=undefined;previous?.destroy();previous?.device.destroy();
  loaded=undefined;deviceFailure=undefined;
}
export function acknowledgeReconstructWorker():void {hybrid?.releaseFences();}

export async function executeReconstructWork(work:ReconstructWork,bundleBytes?:ArrayBuffer,timingSink?:ReconstructTimingSink):Promise<ReconstructReceipt> {
  if(work.kind==='finished'){await closeReconstructWorker();return {generation:0,milliseconds:0,error:null,cpuReadbackBytes:0};}
  const start=performance.now();
  let inferenceFrame:NativeVideoFrame|undefined,cameraFrame:NativeVideoFrame|undefined;
  let inferenceTexture:GPUExternalTexture|undefined,cameraTexture:GPUExternalTexture|undefined;
  try {
    if(work.kind==='detach'){
      try {await root?.device.queue.onSubmittedWorkDone();}
      catch { /* a lost device still has to release drawable ownership */ }
      finally {renderer?.detach();}
      // A/B share their inference allocations. C and a genuine close retire
      // the whole device graph after the drawable and GPU leases have drained.
      if(work.releaseModel===true)await closeReconstructWorker();
      return {generation:work.generation,milliseconds:performance.now()-start,error:null,cpuReadbackBytes:0,releasedModel:work.releaseModel===true};
    }
    if(work.kind==='load'){
      if(deviceFailure)await closeReconstructWorker();
      // Switching only the renderer keeps the selected model's GPU allocations.
      if(loaded===work.model && root && plan){
        telemetry?.configureDiagnostics(work.timingDebug===true);
        const capabilities=await preflightReconstructDevice(root.device,work);
        renderer?.resetHistory();return {generation:work.generation,milliseconds:performance.now()-start,error:null,cpuReadbackBytes:0,capabilities};
      }
      await closeReconstructWorker();
      if(!bundleBytes)throw new Error('DepthART bundle is missing');
      const adapter=await navigator.gpu.requestAdapter({powerPreference:'high-performance'});
      if(!adapter||adapter.info?.isFallbackAdapter)throw new Error('Native WebGPU adapter is unavailable');
      const device=await adapter.requestDevice({requiredFeatures:reconstructRequiredFeatures(adapter,work.pipeline),requiredLimits:{maxStorageBufferBindingSize:adapter.limits.maxStorageBufferBindingSize,maxBufferSize:adapter.limits.maxBufferSize,maxStorageBuffersPerShaderStage:Math.min(10,adapter.limits.maxStorageBuffersPerShaderStage)}});
      device.lost.then(info=>{if(root?.device===device)deviceFailure=`WebGPU device lost: ${info.message}`;});
      device.addEventListener('uncapturederror',event=>{if(root?.device===device)deviceFailure=event.error.message;});
      root=tgpu.initFromDevice({device});
      const capabilities=await preflightReconstructDevice(device,work);
      telemetry=new ReconstructTelemetry(root);
      telemetry.configureDiagnostics(work.timingDebug===true);
      const bundle=parseDepthBundle(bundleBytes);
      const output=bundle.tensorById.get(bundle.output.tensorId);
      if(!output||output.dtype!=='f32'||output.layout!=='hwc4'||output.shape.slice(-2).some(n=>n!==448))throw new Error('DepthART output must be 448×448 f32 HWC4');
      plan=new DepthInferencePlan(root,bundle);
      renderer=new ReconstructRenderer(root,plan);
      hybrid=new HybridDepthOutput(root,plan);
      await Promise.all([plan.initAsync(),renderer.initAsync(),hybrid.initAsync()]);
      loaded=work.model;
      return {generation:work.generation,milliseconds:performance.now()-start,error:null,cpuReadbackBytes:0,capabilities};
    }
    if(deviceFailure)throw new Error(deviceFailure);
    if(!root||!plan||!renderer||!hybrid||loaded!==work.model)throw new Error('DepthART model is not ready');
    if(work.width!==448||work.height!==448||work.modelToImage.length!==9||work.contentRect.length!==4||work.cameraDisplayToImage.length!==9||work.cameraDisplayToModel.length!==9)throw new Error('Invalid reconstruct camera mapping');
    const encoder=root['~unstable'].createCommandEncoder();
    if(work.op==='infer'){
      inferenceFrame=RNWebGPU.createVideoFrameFromNativeBuffer(BigInt(work.pointer));
      inferenceTexture=root.device.importExternalTexture({source:inferenceFrame,rotation:0,mirrored:false,colorSpace:'srgb'});
      const pass=telemetry!.beginInferencePass(encoder,work);plan.encodeFrame(pass,inferenceTexture,work);pass.end();
      if(work.pipeline==='typegpu')renderer.encodeSurface(encoder,work);
      else {hybrid.prepare(work);hybrid.encode(encoder,work);}
    }
    if(work.pipeline==='typegpu'){
      if(work.cameraPointer===work.pointer&&inferenceFrame&&inferenceTexture){cameraFrame=inferenceFrame;cameraTexture=inferenceTexture;}
      else {cameraFrame=RNWebGPU.createVideoFrameFromNativeBuffer(BigInt(work.cameraPointer));cameraTexture=root.device.importExternalTexture({source:cameraFrame,rotation:0,mirrored:false,colorSpace:'srgb'});}
      renderer.encodeDraw(encoder,cameraTexture,work,telemetry?.renderTimestampWrites(work));
    }
    telemetry?.resolve(encoder);
    encoder.submit();
    telemetry?.afterSubmit(timingSink);
    if(work.pipeline==='typegpu'){
      renderer.present();
      // The native broker releases both source leases at this receipt. GPU
      // completion keeps all IOSurfaces alive through their final sampling.
      await root.device.queue.onSubmittedWorkDone();
      if(deviceFailure)throw new Error(deviceFailure);
      return {generation:work.generation,frameId:work.frameId,milliseconds:performance.now()-start,error:null,presented:true,cpuReadbackBytes:0};
    }
    const fences=hybrid.endAccess();
    return {generation:work.generation,frameId:work.frameId,milliseconds:performance.now()-start,producerEncodeMilliseconds:performance.now()-start,error:null,producerFences:fences.producerFences,cpuReadbackBytes:0};
  } catch(error){
    telemetry?.cancelEncoding();
    let fences:import('./reconstructContracts').ReconstructFence[]|undefined;
    try {fences=await hybrid?.abort();}
    catch {
      try {fences=hybrid?.endAccess().producerFences;} catch { /* device lost */ }
    }
    await root?.device.queue.onSubmittedWorkDone().catch(()=>undefined);
    if(work.kind==='load')await closeReconstructWorker();
    return {generation:work.generation,frameId:work.kind==='frame'?work.frameId:undefined,milliseconds:performance.now()-start,error:error instanceof Error?error.message:String(error),producerFences:fences,cpuReadbackBytes:0};
  } finally {
    if(cameraTexture!==inferenceTexture)cameraTexture?.destroy();
    if(cameraFrame!==inferenceFrame)cameraFrame?.release();
    inferenceTexture?.destroy();inferenceFrame?.release();
  }
}
