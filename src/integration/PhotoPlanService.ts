import type {LocalStore} from '../infrastructure/storage/LocalStore';
import {BusinessError} from '../core/models/errors';
import {validateName} from '../core/models/validation';
import {photoLightsForEditing,photoLightsFromSnapshot,photoLightsToSnapshot} from './PhotoLighting';
/** Explicit normalized-photo layout reuse; never performs AR space conversion or rendering. */
export class PhotoPlanService{
  constructor(private readonly store:LocalStore){}
  async prepareGroupForEditing(groupId:string){
    const group=(await this.store.photoGroups.list()).find(g=>g.id===groupId);
    if(!group)throw new BusinessError('INVALID_INPUT','图片灯光组不存在。');
    return photoLightsForEditing(group.lights);
  }
  async apply(projectId:string,groupId:string){
    const group=(await this.store.photoGroups.list()).find(g=>g.id===groupId);
    if(!group)throw new BusinessError('UNSUPPORTED_CAPABILITY','此模板需要场景转换接口。当前可直接复用个人图片灯光组。');
    const project=await this.store.projects.get(projectId);
    if(!project.sourceAssetId||(await this.store.assets.getMetadata(project.sourceAssetId)).kind!=='image')
      throw new BusinessError('UNSUPPORTED_CAPABILITY','图片灯光组只能应用到图片项目。');
    return this.store.projects.commitRevision(projectId,project.headRevisionId??null,photoLightsToSnapshot(group.lights));
  }
  async save(projectId:string,name:string){
    validateName(name);const project=await this.store.projects.get(projectId);
    if(!project.sourceAssetId||!project.headRevisionId||(await this.store.assets.getMetadata(project.sourceAssetId)).kind!=='image')
      throw new BusinessError('UNSUPPORTED_CAPABILITY','请先保存图片布光方案；AR 模板需要空间转换服务。');
    const revision=await this.store.projects.getRevision(project.headRevisionId);
    return this.store.photoGroups.save(name,photoLightsFromSnapshot(revision.lights));
  }
  /** Explicit copy into another workspace; original project/history stay untouched. Copies saved head only. */
  async copySavedImageTo(projectId:string,target:LocalStore){
    const p=await this.store.projects.get(projectId);
    if(!p.sourceAssetId)throw new BusinessError('UNSUPPORTED_CAPABILITY','当前只支持导入本机图片项目。');
    const metadata=await this.store.assets.getMetadata(p.sourceAssetId);
    if(metadata.kind!=='image')throw new BusinessError('UNSUPPORTED_CAPABILITY','当前只支持导入本机图片项目。');
    const revision=p.headRevisionId?await this.store.projects.getRevision(p.headRevisionId):null;
    if(revision?.mapId)throw new BusinessError('UNSUPPORTED_CAPABILITY','AR 地图需要原生跨工作区导入接口。');
    const imported=await target.assets.importToPersistentStorage(await this.store.assets.resolveLocalUri(metadata.assetId),{
      workspaceId:target.workspace.workspaceId,kind:'image',contentType:metadata.contentType,
    });
    const {localRelativePath:_,...sourceAsset}=imported;
    const created=await target.projects.create({workspaceId:target.workspace.workspaceId,name:p.name,sourceAsset,syncMode:target.workspace.accountUserId?'cloud':'localOnly'});
    try{
      if(revision)await target.projects.commitRevision(created.projectId,null,{schemaVersion:revision.schemaVersion,lights:revision.lights,ambientExposure:revision.ambientExposure});
      return created.projectId;
    }catch(error){await target.projects.remove(created.projectId);throw error;}
  }
}
