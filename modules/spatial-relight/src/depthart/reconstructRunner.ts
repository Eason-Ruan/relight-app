import 'react-native-webgpu';
import {createWorkletRuntime,scheduleOnRuntime,scheduleOnRN,type WorkletRuntime} from 'react-native-worklets';
import {installWebGPU} from 'react-native-webgpu';
import type {SceneContext,SessionState} from '../types';
import type {ReconstructNative,ReconstructReceipt,ReconstructWork,ReconstructTimingMeasurement} from './reconstructContracts';
import {acknowledgeReconstructWorker,closeReconstructWorker,executeReconstructWork} from './reconstructWorker';

/** A single async native waiter drives the worker. There are no timers, camera
 * pixel copies, pixel readbacks, concurrent infer calls, or JS animation loops. */
class ReconstructSessionRunner {
  private closed=false;
  private loadedModel?:import('./contracts').DepthARTModel;
  private readonly context:SceneContext;
  private readonly runtime:WorkletRuntime;
  constructor(private readonly native:ReconstructNative,state:SessionState){
    this.context={sessionId:state.sessionId,sceneEpoch:state.sceneEpoch,requestId:'reconstruct-runner'};
    // Metro inlines named imports lazily; install before the first native
    // global read rather than waiting for the initializer closure to capture it.
    installWebGPU();
    const nativeGPU=globalThis.RNWebGPU;
    this.runtime=createWorkletRuntime({name:`DepthART ${state.sessionId.slice(0,8)}`,enableEventLoop:true,enableNetworking:false,initializer:()=>{
      'worklet';
      installWebGPU();
      globalThis.RNWebGPU=nativeGPU;
      // Bundle manifests are UTF-8; Hermes worker runtimes need the native
      // decoder when TextDecoder was installed only on the RN runtime.
      if(typeof globalThis.TextDecoder==='undefined'){
        // @ts-expect-error Minimal TextDecoder used only by pinned manifests.
        globalThis.TextDecoder=class {decode(bytes:Uint8Array){return nativeGPU.DecodeToUTF8(bytes);}};
      }
    }});
    void this.pump();
  }
  observe(_state:SessionState):void { /* native broker owns selection and wakes */ }
  close():void {
    // Native close must first deliver and acknowledge its detach barrier. Keep
    // consuming until finished so CAMetalLayer ownership cannot deadlock.
  }
  private execute(work:ReconstructWork,bytes?:ArrayBuffer):Promise<ReconstructReceipt>{
    const reportTiming=(id:string,measurement:ReconstructTimingMeasurement)=>{
      void this.native.reportReconstructTiming?.(this.context,id,measurement).catch(()=>undefined);
    };
    return new Promise((resolve,reject)=>{
      scheduleOnRuntime(this.runtime,(item:ReconstructWork,bundle:ArrayBuffer|undefined)=>{
        'worklet';
        void executeReconstructWork(item,bundle,(id,measurement)=>{scheduleOnRN(reportTiming,id,measurement);}).then(receipt=>{scheduleOnRN(resolve,receipt);},error=>{scheduleOnRN(reject,error);});
      },work,bytes);
    });
  }
  private acknowledge():Promise<void>{
    return new Promise(resolve=>{scheduleOnRuntime(this.runtime,()=>{'worklet';acknowledgeReconstructWorker();scheduleOnRN(resolve);});});
  }
  private async pump():Promise<void>{
    try {
      while(!this.closed){
        const work=await this.native.nextReconstructWork(this.context);
        if(!work)continue;
        if(work.kind==='finished')break;
        let receipt:ReconstructReceipt;
        try {
          const bytes=work.kind==='load'&&this.loadedModel!==work.model?await this.native.readDepthARTBundle(this.context,work.model):undefined;
          receipt=await this.execute(work,bytes);
          if(receipt.error || (work.kind==='detach'&&work.releaseModel===true))this.loadedModel=undefined;
          else if(work.kind==='load')this.loadedModel=work.model;
        }catch(error){this.loadedModel=undefined;receipt={generation:work.generation,milliseconds:0,error:error instanceof Error?error.message:String(error),cpuReadbackBytes:0};}
        try {await this.native.finishReconstructWork(this.context,work.id,receipt);}
        finally {await this.acknowledge();}
      }
    } catch { /* native session close cancels the suspended waiter */ }
    finally {
      this.closed=true;
      scheduleOnRuntime(this.runtime,()=>{'worklet';void closeReconstructWorker();});
    }
  }
}
export function createReconstructRunner(native:ReconstructNative){
  const sessions=new Map<string,ReconstructSessionRunner>();
  return {
    observe(state:SessionState):void{
      let runner=sessions.get(state.sessionId);
      if(!runner&&state.pipeline&&state.pipeline!=='coremlMetal'&&state.lifecycle!=='closed'){
        runner=new ReconstructSessionRunner(native,state);sessions.set(state.sessionId,runner);
      }else runner?.observe(state);
    },
    close(id:string):void{sessions.get(id)?.close();sessions.delete(id);},
  };
}
