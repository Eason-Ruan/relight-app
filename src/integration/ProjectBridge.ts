import type {LocalStore} from '../infrastructure/storage/LocalStore';
export interface LightingProject {
 id:string;name:string;source:'camera'|'photo';previewUri?:string;cloud?:boolean;syncState?:'synced'|'pending'|'conflict';updatedAt:string;status:'draft'|'previewed';
 style:string;lightCount:number;intensity:number;temperature:number;
}
/** Converts persisted business records to display summaries; never creates lighting snapshots. */
export class ProjectBridge {
  constructor(readonly store:LocalStore) {}
  async list():Promise<LightingProject[]> {
    const result:LightingProject[]=[];let cursor:string|undefined;
    do {
      const page=await this.store.projects.list(this.store.workspace.workspaceId,cursor,100);
      for(const project of page.projects) {
        const asset=project.sourceAssetId?await this.store.assets.getMetadata(project.sourceAssetId):null;
        if(asset?.kind==='video')continue;
        const revision=project.headRevisionId?await this.store.projects.getRevision(project.headRevisionId):null;
        const previewUri=project.sourceAssetId?await this.store.assets.resolveLocalUri(project.sourceAssetId).catch(()=>undefined):undefined;
        const sync=await this.store.syncQueue.status(project.projectId).catch(()=>null);
        const syncState=sync?.state==='synced'?'synced' as const:sync?.state==='conflict'?'conflict' as const:'pending' as const;
        result.push({id:project.projectId,name:project.name,source:asset?'photo':'camera',previewUri,cloud:project.syncMode==='cloud',syncState,
          updatedAt:project.updatedAt,status:'draft',style:'soft',lightCount:revision?.lights.length??0,
          intensity:revision?.lights[0]?.intensityScale??0,temperature:revision?.lights[0]?.colorTemperatureK??0});
      }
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
