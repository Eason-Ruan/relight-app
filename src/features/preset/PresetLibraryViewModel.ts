import {ObservableViewModel} from '../../shared/ObservableViewModel';
import type {PresetRepository,PresetDTO,PresetRevisionDTO} from './models/contracts';
export interface PresetLibrarySnapshot{
  status:'loading'|'ready'|'error';presets:readonly PresetDTO[];message:string;nextCursor?:string;
  histories:Readonly<Record<string,readonly PresetRevisionDTO[]>>;historyCursors:Readonly<Record<string,string|undefined>>;
}
export class PresetLibraryViewModel extends ObservableViewModel<PresetLibrarySnapshot>{
  private generation=0;private request=0;private historyEpoch=0;
  private historyRequests=new Map<string,number>();
  constructor(private readonly repository:PresetRepository,private readonly workspaceId:string,private readonly observe:(f:()=>void)=>()=>void){
    super({status:'loading',presets:[],message:'正在读取个人模板…',histories:{},historyCursors:{}});
  }
  connect(){
    const generation=++this.generation;const off=this.observe(()=>{void this.refresh();});void this.refresh();
    return()=>{if(generation===this.generation){++this.generation;++this.request;}off();};
  }
  readonly refresh=async()=>{
    const generation=this.generation,request=++this.request;++this.historyEpoch;this.historyRequests.clear();
    try{
      const result=await this.repository.listMine(this.workspaceId);
      if(generation!==this.generation||request!==this.request)return;
      this.publish({status:'ready',presets:result.presets,nextCursor:result.nextCursor,message:result.presets.length?'个人模板保存在本机。':'还没有个人模板，可导入已有模板文件。',histories:{},historyCursors:{}});
    }catch(error){if(generation===this.generation&&request===this.request)this.fail(error);}
  };
  readonly loadMore=async()=>{
    const cursor=this.snapshot.nextCursor;if(!cursor)return;
    const generation=this.generation,request=++this.request;
    try{
      const result=await this.repository.listMine(this.workspaceId,cursor);
      if(generation!==this.generation||request!==this.request)return;
      const records=new Map(this.snapshot.presets.map(p=>[p.presetId,p]));for(const p of result.presets)records.set(p.presetId,p);
      this.publish({...this.snapshot,presets:[...records.values()],nextCursor:result.nextCursor});
    }catch(error){if(generation===this.generation&&request===this.request)this.fail(error);}
  };
  async importDocument(document:unknown,name?:string){
    const generation=this.generation;
    try{
      // Repository runtime validation rejects private fields/invalid vectors before mutation.
      const imported=await this.repository.importRevision(document as PresetRevisionDTO,{name});
      if(generation===this.generation)await this.refresh();return imported;
    }catch(error){if(generation===this.generation)this.fail(error);return null;}
  }
  async rename(id:string,name:string){
    const generation=this.generation;
    try{await this.repository.rename(id,name);}catch(error){if(generation===this.generation)this.fail(error);}
  }
  async remove(id:string){
    const generation=this.generation;
    try{await this.repository.remove(id);}catch(error){if(generation===this.generation)this.fail(error);}
  }
  async loadHistory(id:string,more=false){
    const generation=this.generation,epoch=this.historyEpoch,request=(this.historyRequests.get(id)??0)+1;
    this.historyRequests.set(id,request);
    const current=()=>generation===this.generation&&epoch===this.historyEpoch&&this.historyRequests.get(id)===request;
    try{
      const cursor=more?this.snapshot.historyCursors[id]:undefined;if(more&&!cursor)return;
      const result=await this.repository.listRevisions(id,cursor);
      if(!current())return;
      const records=new Map((more?this.snapshot.histories[id]??[]:[]).map(r=>[r.presetRevisionId,r]));
      for(const r of result.items)records.set(r.presetRevisionId,r);
      this.publish({...this.snapshot,histories:{...this.snapshot.histories,[id]:[...records.values()]},
        historyCursors:{...this.snapshot.historyCursors,[id]:result.nextCursor}});
    }catch(error){if(current())this.fail(error);}
  }
  private fail(error:unknown){this.publish({...this.snapshot,status:'error',message:error instanceof Error?error.message:'模板操作失败，请重试。'});}
}
