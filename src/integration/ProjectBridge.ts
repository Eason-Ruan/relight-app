import type {LocalStore} from '../infrastructure/storage/LocalStore';
export interface LightingProject {
 id:string;name:string;source:'camera'|'photo';previewUri?:string;cloud?:boolean;syncState?:'synced'|'pending'|'conflict';
  hasRevision?:boolean;createdAt:string;updatedAt:string;status:'draft'|'previewed';
 style:string;lightCount:number;intensity:number;temperature:number;
}
/** Converts persisted business records to display summaries; never creates lighting snapshots. */
export class ProjectBridge {
  constructor(readonly store:LocalStore) {}
  async list():Promise<LightingProject[]> {
    const result:LightingProject[]=[];let cursor:string|undefined;
    do {
      const page=await this.store.projects.list(this.store.workspace.workspaceId,cursor,100);
      // 每个项目要读资源、版本、封面、同步状态；并发执行，避免列表随项目数线性变慢。
      const rows=await Promise.all(page.projects.map(async project=>{
        const asset=project.sourceAssetId?await this.store.assets.getMetadata(project.sourceAssetId):null;
        if(asset?.kind==='video')return null;
        const [revision,previewUri,sync]=await Promise.all([
          project.headRevisionId?this.store.projects.getRevision(project.headRevisionId):Promise.resolve(null),
          project.sourceAssetId?this.store.assets.resolveLocalUri(project.sourceAssetId).catch(()=>undefined):Promise.resolve(undefined),
          this.store.syncQueue.status(project.projectId).catch(()=>null),
        ]);
        const syncState=sync?.state==='synced'?'synced' as const:sync?.state==='conflict'?'conflict' as const:'pending' as const;
        return {id:project.projectId,name:project.name,source:(asset?'photo':'camera') as 'photo'|'camera',previewUri,cloud:project.syncMode==='cloud',syncState,hasRevision:Boolean(project.headRevisionId),
          createdAt:project.createdAt,updatedAt:project.updatedAt,status:'draft' as const,style:'soft',lightCount:revision?.lights.length??0,
          intensity:revision?.lights[0]?.intensityScale??0,temperature:revision?.lights[0]?.colorTemperatureK??0};
      }));
      for(const row of rows)if(row)result.push(row);
      cursor=page.nextCursor;
    } while(cursor);
    return result;
  }
  async createCamera() {
    return (await this.store.projects.create({workspaceId:this.store.workspace.workspaceId,name:'实时相机布光',syncMode:'localOnly'})).projectId;
  }
  async importImage(uri:string,contentType:string) {
    const asset=await this.store.assets.importToPersistentStorage(uri,{workspaceId:this.store.workspace.workspaceId,kind:'image',contentType});
    const {localRelativePath:_,...metadata}=asset;
    return (await this.store.projects.create({workspaceId:this.store.workspace.workspaceId,name:'新图片布光',sourceAsset:metadata,syncMode:'localOnly'})).projectId;
  }
  async duplicate(id:string){return this.store.duplicateImageProject(id);}
  async rename(id:string,name:string){await this.store.projects.updateMetadata(id,{name});}
  async remove(id:string){await this.store.projects.remove(id);}
}
