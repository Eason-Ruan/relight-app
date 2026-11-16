import {beforeEach,expect,it,vi} from 'vitest';
import type {Capabilities,SessionState,ReconstructionOptions,SceneContext} from './types';
const mocked=vi.hoisted(()=>({
  getCapabilities:vi.fn(),openScene:vi.fn(),setReconstruction:vi.fn(),
  depthARTValidationEnabled:vi.fn(),beginDepthARTValidation:vi.fn(),
  reconstructBenchmarkEnabled:vi.fn(),beginReconstructBenchmark:vi.fn(),
  addListener:vi.fn(),
}));
vi.mock('expo-modules-core',()=>({requireNativeModule:()=>mocked,requireNativeViewManager:()=>()=>null}));
vi.mock('react-native',()=>({View:()=>null}));
const capabilities:Capabilities={arSupported:true,imageSupported:true,maxLights:8,supportedSpaces:['arWorld','imageUV'],supportedColorModes:['rgb'],orientationSupported:true,models:['daV2Small','da3','depthartSmall','depthartBase','depthartLarge'],renderModes:['camera','relight','depth','normals'],computePolicy:'native',reconstructCombinations:[{pipeline:'typegpu',model:'depthartSmall'},{pipeline:'typegpuMetal',model:'depthartLarge'},{pipeline:'coremlMetal',model:'daV2Small'}]};
const context:SceneContext={sessionId:'s',sceneEpoch:1,requestId:'test'};
function state(extra:Partial<SessionState>={}):SessionState{return {sessionId:'s',sceneEpoch:1,eventSeq:1,stateRevision:0,appliedDraftSeq:0,lifecycle:'created',previewReady:false,viewportRevision:0,depthModel:'depthartSmall',modelState:'loading',tracking:'initializing',mapping:'notAvailable',calibrationSelected:false,geometryStatus:'stale',lights:[],canSave:false,...extra};}
const listeners=new Set<(state:SessionState)=>void>();
const settle=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
beforeEach(()=>{
  vi.resetModules();vi.clearAllMocks();listeners.clear();
  mocked.getCapabilities.mockResolvedValue(capabilities);mocked.openScene.mockResolvedValue(state({pipeline:'typegpu',timing:'matched',showBulbs:true}));
  mocked.depthARTValidationEnabled.mockReturnValue(false);mocked.reconstructBenchmarkEnabled.mockReturnValue(false);
  mocked.addListener.mockImplementation((event:string,callback:(state:SessionState)=>void)=>{if(event==='onStateChanged')listeners.add(callback);return {remove:()=>listeners.delete(callback)};});
});
it('keeps reconstruction and DepthART out of the product adapter without the technical installer',async()=>{
  const {spatialRelight}=await import('./native');
  const available=await spatialRelight.getCapabilities();
  expect(available.models).toEqual(['daV2Small','da3']);expect(available.reconstructCombinations).toEqual([]);
  mocked.openScene.mockResolvedValue(state({depthModel:'daV2Small'}));
  await spatialRelight.openScene({projectId:'product',mode:'ar'});
  expect(mocked.openScene).toHaveBeenCalledWith({projectId:'product',mode:'ar'});
  await expect(spatialRelight.setReconstruction!(context,{pipeline:'coremlMetal',model:'daV2Small',timing:'matched',showBulbs:false})).rejects.toThrow('技术 Demo');
  expect(mocked.setReconstruction).not.toHaveBeenCalled();
});
it('forwards one atomic reconstruction command and observes its returned state',async()=>{
  const {spatialRelight,registerDepthARTDemoRuntime}=await import('./native');
  const runner={observe:vi.fn(),close:vi.fn()},loader=vi.fn(async()=>runner);
  registerDepthARTDemoRuntime(loader);
  await spatialRelight.openScene({projectId:'demo',mode:'ar',depthProfile:'computeReconstruct'});await settle();
  const options:ReconstructionOptions={pipeline:'typegpuMetal',model:'depthartLarge',timing:'live',showBulbs:false};
  const selected=state({pipeline:options.pipeline,depthModel:options.model,timing:options.timing,showBulbs:options.showBulbs,eventSeq:2});
  mocked.setReconstruction.mockResolvedValue(selected);
  expect(await spatialRelight.setReconstruction!(context,options)).toBe(selected);await settle();
  expect(mocked.setReconstruction).toHaveBeenCalledWith(context,options);expect(loader).toHaveBeenCalledOnce();
  expect(runner.observe).toHaveBeenCalledWith(selected);
  expect(await spatialRelight.getCapabilities()).toEqual({...capabilities,reconstructSupport:{javascriptRuntimeRegistered:true}});
});
it('observes benchmark startup and starts GPU work after a later native pipeline switch',async()=>{
  mocked.reconstructBenchmarkEnabled.mockReturnValue(true);
  mocked.beginReconstructBenchmark.mockResolvedValue(state({pipeline:'coremlMetal',depthModel:'daV2Small'}));
  const {registerDepthARTDemoRuntime}=await import('./native');
  const runner={observe:vi.fn(),close:vi.fn()},loader=vi.fn(async()=>runner);
  registerDepthARTDemoRuntime(loader);await settle();expect(mocked.beginReconstructBenchmark).toHaveBeenCalledOnce();
  expect(loader).not.toHaveBeenCalled();
  const switched=state({pipeline:'typegpu',depthModel:'depthartSmall',eventSeq:2});listeners.forEach(listener=>listener(switched));await settle();
  expect(loader).toHaveBeenCalledOnce();expect(runner.observe).toHaveBeenCalledWith(switched);
});
