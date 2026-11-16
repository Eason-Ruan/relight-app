import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {ReconstructLoadWork,ReconstructDetachWork} from './reconstructContracts';
const fake=vi.hoisted(()=>({
  queueDone:vi.fn(async()=>undefined),deviceDestroy:vi.fn(),rootDestroy:vi.fn(),
  planInit:vi.fn(async():Promise<void>=>undefined),planDestroy:vi.fn(),planCreated:vi.fn(),
  rendererInit:vi.fn(async()=>undefined),rendererDetach:vi.fn(),rendererDestroy:vi.fn(),resetHistory:vi.fn(),
  hybridDestroy:vi.fn(),fencesReleased:vi.fn(),telemetryDestroy:vi.fn(),
  canvasContext:vi.fn(),preflight:vi.fn(async()=>({shaderF16:true})),
}));
vi.mock('typegpu',()=>({tgpu:{initFromDevice:({device}: {device:GPUDevice})=>({device,destroy:fake.rootDestroy})}}));
vi.mock('./inference/bundle',()=>({parseDepthBundle:()=>({output:{tensorId:'output'},tensorById:new Map([['output',{dtype:'f32',layout:'hwc4',shape:[1,1,448,448]}]])})}));
vi.mock('./inference/depthart',()=>({DepthInferencePlan:class {constructor(){fake.planCreated();}initAsync=fake.planInit;destroy=fake.planDestroy;}}));
vi.mock('./reconstructRenderer',()=>({ReconstructRenderer:class {initAsync=fake.rendererInit;detach=fake.rendererDetach;destroy=fake.rendererDestroy;resetHistory=fake.resetHistory;}}));
vi.mock('./hybridDepthOutput',()=>({HybridDepthOutput:class {initAsync=async()=>undefined;destroy=fake.hybridDestroy;releaseFences=fake.fencesReleased;abort=async()=>[];}}));
vi.mock('./reconstructTelemetry',()=>({
  reconstructRequiredFeatures:()=>['shader-f16'],preflightReconstructDevice:fake.preflight,
  ReconstructTelemetry:class {destroy=fake.telemetryDestroy;cancelEncoding=()=>undefined;configureDiagnostics=()=>undefined;},
}));
import {closeReconstructWorker,executeReconstructWork} from './reconstructWorker';
const load=(id='load',pipeline:'typegpu'|'typegpuMetal'='typegpu'):ReconstructLoadWork=>({id,kind:'load',pipeline,model:'depthartLarge',generation:1,timing:'matched'});
const detach=(releaseModel:boolean):ReconstructDetachWork=>({id:'detach',kind:'detach',pipeline:'typegpu',model:'depthartLarge',generation:2,timing:'matched',releaseModel});
beforeEach(()=>{
  vi.clearAllMocks();
  const device={queue:{onSubmittedWorkDone:fake.queueDone},destroy:fake.deviceDestroy,lost:new Promise(()=>undefined),addEventListener:vi.fn()};
  vi.stubGlobal('navigator',{gpu:{requestAdapter:async()=>({info:{},limits:{maxStorageBufferBindingSize:1e9,maxBufferSize:1e9,maxStorageBuffersPerShaderStage:10},requestDevice:async()=>device})}});
  vi.stubGlobal('RNWebGPU',{MakeWebGPUCanvasContextFromNativeWindow:fake.canvasContext});
});
afterEach(async()=>{await closeReconstructWorker();vi.unstubAllGlobals();});
it('does not acquire the presentation layer while a long model initialization is pending',async()=>{
  let ready!:()=>void;fake.planInit.mockImplementationOnce(()=>new Promise<void>(resolve=>{ready=resolve;}));
  const loading=executeReconstructWork(load(),new ArrayBuffer(8));
  for(let i=0;i<12;i++)await Promise.resolve();
  expect(fake.planCreated).toHaveBeenCalledOnce();expect(fake.canvasContext).not.toHaveBeenCalled();
  // Native camera preroll and 1m placement keep sole ownership while this waits.
  ready();expect((await loading).error).toBeNull();expect(fake.canvasContext).not.toHaveBeenCalled();
});
it('preserves the same model plan across A/B and acknowledges only a presentation detach',async()=>{
  await executeReconstructWork(load(),new ArrayBuffer(8));
  expect(await executeReconstructWork(detach(false))).toMatchObject({error:null,releasedModel:false});
  expect(fake.rendererDetach).toHaveBeenCalledOnce();expect(fake.planDestroy).not.toHaveBeenCalled();expect(fake.deviceDestroy).not.toHaveBeenCalled();
  expect((await executeReconstructWork(load('hybrid','typegpuMetal'))).error).toBeNull();
  expect(fake.planCreated).toHaveBeenCalledOnce();expect(fake.resetHistory).toHaveBeenCalledOnce();
});
it('actively frees weights, plan and device before acknowledging an A/B to C retirement',async()=>{
  await executeReconstructWork(load(),new ArrayBuffer(8));
  expect(await executeReconstructWork(detach(true))).toMatchObject({error:null,releasedModel:true});
  expect(fake.queueDone).toHaveBeenCalled();expect(fake.planDestroy).toHaveBeenCalledOnce();expect(fake.rendererDestroy).toHaveBeenCalledOnce();
  expect(fake.hybridDestroy).toHaveBeenCalledOnce();expect(fake.telemetryDestroy).toHaveBeenCalledOnce();expect(fake.rootDestroy).toHaveBeenCalledOnce();expect(fake.deviceDestroy).toHaveBeenCalledOnce();
  await executeReconstructWork(load('reload'),new ArrayBuffer(8));expect(fake.planCreated).toHaveBeenCalledTimes(2);
});
