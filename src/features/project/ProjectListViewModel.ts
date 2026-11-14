import type { ProjectRepository, ProjectSummaryDTO, LightingRevisionDTO } from './models/contracts';
import type { AssetRepository } from '../assets/models/contracts';
import { ObservableViewModel } from '../../shared/ObservableViewModel';
export interface ProjectListSnapshot {
  status: 'unconnected'|'loading'|'ready'|'error';
  projects:readonly ProjectSummaryDTO[]|null; message:string; nextCursor?:string;
  histories:Readonly<Record<string,readonly LightingRevisionDTO[]>>;
  historyCursors:Readonly<Record<string,string|undefined>>;
}
export interface ProjectListDependencies {projects:ProjectRepository; assets:AssetRepository;workspaceId:string;observeChanges:(listener:()=>void)=>()=>void}
export class ProjectListViewModel extends ObservableViewModel<ProjectListSnapshot>{
  private generation=0;private request=0;
  constructor(private readonly services?:ProjectListDependencies){
    super({status:'unconnected',projects:null,message:'项目资料库尚未接入。当前可使用本机 AR 补光演示。',histories:{},historyCursors:{}});
  }
  connect():()=>void{
    const generation=++this.generation;
    const off=this.services?.observeChanges(()=>{void this.refresh();})??(()=>{});
    void this.refresh();
    return()=>{if(generation===this.generation){++this.generation;++this.request;}off();};
  }
  readonly refresh=async():Promise<void>=>{
    if(!this.services)return;const generation=this.generation,request=++this.request;
    this.publish({...this.snapshot,status:'loading',message:'正在读取本机项目…'});
    try{
      const result=await this.services.projects.list(this.services.workspaceId);
      if(generation!==this.generation||request!==this.request)return;
      this.publish({...this.snapshot,status:'ready',projects:result.projects,nextCursor:result.nextCursor,histories:{},historyCursors:{},message:result.projects.length?'项目已保存在本机。':'还没有项目，可以新建一个。'});
    }catch(error){if(generation===this.generation&&request===this.request)this.fail(error);}
  };
  readonly loadMore=async():Promise<void>=>{
    if(!this.services||!this.snapshot.nextCursor)return;
    const generation=this.generation,request=++this.request,cursor=this.snapshot.nextCursor;
    try{
      const result=await this.services.projects.list(this.services.workspaceId,cursor);
      if(generation!==this.generation||request!==this.request)return;
      const items=new Map((this.snapshot.projects??[]).map(p=>[p.projectId,p]));
      for(const p of result.projects)items.set(p.projectId,p);
      this.publish({...this.snapshot,projects:[...items.values()],nextCursor:result.nextCursor});
    }catch(error){if(generation===this.generation&&request===this.request)this.fail(error);}
  };
  async create(name:string){
    if(!this.services)return null;
    try{return await this.services.projects.create({workspaceId:this.services.workspaceId,name,syncMode:'localOnly'});}
    catch(error){this.fail(error);return null;}
  }
  async createFromImage(uri:string,name:string,contentType:string){
    if(!this.services)return null;
    try{
      const imported=await this.services.assets.importToPersistentStorage(uri,{workspaceId:this.services.workspaceId,kind:'image',contentType});
      const {localRelativePath:_,...metadata}=imported;
      return await this.services.projects.create({workspaceId:this.services.workspaceId,name,sourceAsset:metadata,syncMode:'localOnly'});
    }catch(error){this.fail(error);return null;}
  }
  async rename(id:string,name:string){try{await this.services?.projects.updateMetadata(id,{name});}catch(error){this.fail(error);}}
  async remove(id:string){try{await this.services?.projects.remove(id);}catch(error){this.fail(error);}}
  async loadHistory(id:string,more=false){
    if(!this.services)return;const generation=this.generation;
    try{
      const result=await this.services.projects.listRevisions(id,more?this.snapshot.historyCursors[id]:undefined);
      if(generation!==this.generation)return;
      this.publish({...this.snapshot,histories:{...this.snapshot.histories,[id]:[...(more?this.snapshot.histories[id]??[]:[]),...result.items]},
        historyCursors:{...this.snapshot.historyCursors,[id]:result.nextCursor}});
    }catch(error){if(generation===this.generation)this.fail(error);}
  }
  private fail(error:unknown){this.publish({...this.snapshot,status:'error',message:error instanceof Error?error.message:'操作失败，请重试。'});}
}
