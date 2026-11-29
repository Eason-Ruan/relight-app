import type {SyncService,SyncConflictDTO,SyncResultDTO} from '../../features/sync/models/contracts';
import type {CloudApi} from '../../features/cloud/models/contracts';
import type {LocalStore} from '../storage/LocalStore';
import {BusinessError} from '../../core/models/errors';
import {canonical} from '../../features/cloud/validation';
import {requireInput} from '../../core/models/validation';
import {SerialQueue} from '../storage/SqlDatabase';
export class CloudSyncService implements SyncService{
  private readonly work=new SerialQueue();
  constructor(private readonly store:LocalStore,private readonly api:CloudApi,private readonly assertCurrent:()=>void){
    requireInput(store.workspace.accountUserId,'cloud.account');
    store.configureCloudUpload(id=>this.upload(id));
  }
  private async upload(id:string){
    this.assertCurrent();const source=await this.store.uploadMaterial(id);this.assertCurrent();
    const result=await this.api.upload(source.metadata,source.bytes);this.assertCurrent();return result;
  }
  synchronize(workspaceId:string,forceRetry=false,projectIds?:ReadonlySet<string>,kind?:'delete'):Promise<SyncResultDTO>{
    return this.work.run(async()=>{
      this.assertCurrent();requireInput(workspaceId===this.store.workspace.workspaceId,'workspaceId');
      const acknowledgedOpIds:string[]=[],conflicts:SyncConflictDTO[]=[];
      for(let count=0;count<100;count++){
        this.assertCurrent();const claimed=await this.store.syncQueue.claim(forceRetry,projectIds,kind);if(!claimed)break;
        try{
          if(claimed.operation.kind!=='delete')for(const id of claimed.operation.dependsOnAssetIds){await this.upload(id);}
          this.assertCurrent();const receipt=await this.api.mutate(claimed.request);this.assertCurrent();
          await this.store.syncQueue.verifyReceipt(claimed.request,receipt);
          if(receipt.status==='acknowledged')acknowledgedOpIds.push(receipt.opId);
          else conflicts.push({opId:receipt.opId,projectId:receipt.projectId,localRevisionId:receipt.targetRevisionId,remoteVersion:receipt.remoteVersion});
        }catch(error){
          this.assertCurrent();await this.store.syncQueue.markFailed(claimed.operation.opId,'failed');
          if(error instanceof BusinessError&&error.code==='UNAUTHENTICATED')throw error;
          // A failed predecessor blocks later operations for this project; do not hot-loop it.
          break;
        }
      }
      return {acknowledgedOpIds,conflicts};
    });
  }
  async pull(projectId:string){
    return this.work.run(async()=>{
      this.assertCurrent();let head:string|null=null;
      try{head=(await this.store.syncQueue.status(projectId)).localRevisionId;}catch(e){if(!(e instanceof BusinessError&&e.code==='NOT_FOUND'))throw e;}
      const remote=await this.api.getProject(projectId);this.assertCurrent();
      if(remote.document.deletedAt){await this.store.applyCloudDeletion(remote);return;}
      const assets=await this.store.receiveCloudAssets(remote,id=>this.api.download(id));this.assertCurrent();
      await this.store.integrateCloud(remote,assets,head,'pull');this.assertCurrent();
    });
  }
  resolve(conflict:SyncConflictDTO,resolution:'local'|'remote'):Promise<SyncResultDTO>{
    return this.work.run(async()=>{
      this.assertCurrent();requireInput(resolution==='local'||resolution==='remote','resolution');
      const known=await this.store.syncQueue.conflict(conflict.opId);
      requireInput(canonical(known)===canonical(conflict),'conflict');
      let head:string|null=null;
      try{head=(await this.store.syncQueue.status(conflict.projectId)).localRevisionId;}catch(e){if(!(e instanceof BusinessError&&e.code==='NOT_FOUND'))throw e;}
      const remote=await this.api.getProject(conflict.projectId);this.assertCurrent();
      const assets=await this.store.receiveCloudAssets(remote,id=>this.api.download(id));this.assertCurrent();
      await this.store.integrateCloud(remote,assets,head,resolution,conflict.opId);
      return {acknowledgedOpIds:[],conflicts:[]}; // resolution is queued, not falsely reported cloud-confirmed.
    });
  }
}
