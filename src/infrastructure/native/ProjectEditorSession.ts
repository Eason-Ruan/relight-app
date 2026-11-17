import type {TemplatePlacement} from '../../core/models/cylinderTemplate';
import {migrateLightingSnapshot} from '../../core/models/migration';
import type {SceneReferenceDTO} from '../../core/models/lighting';
import type {LightCapabilitiesDTO} from '../../features/translation/models/contracts';
import type {SavePresetOptionsDTO} from '../../features/preset/models/contracts';
import type { CapturedSnapshot, LightDraft } from '../../../modules/spatial-relight/src/types';
import type { ProjectEditorPort } from '../../features/editor/ProjectEditorPort';
import { BusinessError } from '../../core/models/errors';
import type { LocalStore } from '../storage/LocalStore';
import { adaptNativeSnapshot } from './NativeSnapshotAdapter';
import type { ArchiveReader } from '../expo/openLocalStore';
import type { PreparedAssetDTO } from '../../features/assets/models/contracts';
export class ProjectEditorSession implements ProjectEditorPort {
  private head: string|null=null;
  private mapId?:string;
  private savedRevision?:string;
  get conversionAvailable(){return this.store.lightTranslation.available;}
  constructor(private readonly store:LocalStore, private readonly projectId:string,
    private readonly archives:ArchiveReader, private selectedRevisionId?:string) {}
  async open(revisionId?:string){
    if(revisionId)this.selectedRevisionId=revisionId;
    const p=await this.store.projects.get(this.projectId);this.head=p.headRevisionId??null;
    const version=this.selectedRevisionId??p.headRevisionId;

    if(!version){this.mapId=undefined;this.savedRevision=undefined;return {projectId:this.projectId,projectName:p.name};}
    const plan=await this.store.projects.prepareRestore(this.projectId,version);
    if(!plan.map)throw new BusinessError('UNSUPPORTED_CAPABILITY','Image rendering is not implemented by the current native engine.');
    const info=await this.archives(plan.map.mapId).catch(()=>{
      throw new BusinessError('MAP_NOT_READY','当前设备没有这份地图的原生场景存档。跨设备地图导入尚未接入，请在原设备打开。');
    });
    const lights:LightDraft[]=migrateLightingSnapshot(plan.snapshot).lights.map(light=>{
      if(light.space!=='arWorld')throw new BusinessError('UNSUPPORTED_CAPABILITY','This editor requires AR world lights.');
      return {...light,pose:{positionM:{...light.pose.positionM},orientationQuat:[...light.pose.orientationQuat]}};
    });
    this.selectedRevisionId=undefined;this.mapId=plan.map.mapId;this.savedRevision=version;
    const source=(await this.store.projects.getRevision(version)).sourcePresetRevisionId;
    return {projectId:this.projectId,projectName:p.name,headRevisionId:p.headRevisionId,revisionId:version,sourcePresetRevisionId:source,mapId:plan.map.mapId,lights,ambientExposure:plan.snapshot.ambientExposure??0.50,referenceImageUri:info.preview?.uri,templatePlacements:plan.snapshot.templatePlacements};
  }
  async save(capture:CapturedSnapshot,expectedDraftSeq:number,expectedStateRevision:number,sourcePresetRevisionId?:string,templatePlacements?:readonly TemplatePlacement[]){
    if(capture.sourceAssetId!==undefined){
      const project=await this.store.projects.get(this.projectId);
      const snapshot=adaptNativeSnapshot(capture,undefined,{workspaceId:this.store.workspace.workspaceId,projectId:this.projectId,sourceAssetId:project.sourceAssetId,expectedDraftSeq,expectedStateRevision});
      const revision=await this.store.commitPrepared({projectId:this.projectId,expectedHead:this.head,snapshot:{...snapshot,templatePlacements},assets:[],sourcePresetRevisionId});
      this.head=revision;this.savedRevision=revision;return revision;
    }
    if(!capture.mapId)throw new BusinessError('MAP_NOT_READY','AR capture requires a map.');
    const files=await this.archives(capture.mapId);
    const workspaceId=this.store.workspace.workspaceId,mapId=capture.mapId;
    const make=(part:'worldMap'|'reference'):PreparedAssetDTO=>{
      const info=part==='worldMap'?files.worldMap:files.preview;
      if(!info)throw new BusinessError('ASSET_UNAVAILABLE','Archive preview unavailable.');
      return {metadata:{assetId:'archive-'+capture.mapId+'-'+part,workspaceId,kind:part==='worldMap'?'worldMap':'mapPreview',
        contentType:part==='worldMap'?'application/octet-stream':'image/jpeg',byteSize:info.byteSize,sha256:info.sha256},
        locator:{kind:'nativeArchive',mapId,part}};
    };
    const worldMap=make('worldMap'),preview=files.preview?make('reference'):undefined;
    const map={mapId:capture.mapId,projectId:this.projectId,worldMapAssetId:worldMap.metadata.assetId,
      ...(preview?{mapPreviewAssetId:preview.metadata.assetId}:{}),format:'arkit-world-map-v1',createdAt:capture.createdAt};
    const snapshot=adaptNativeSnapshot(capture,{map,worldMap,preview},{workspaceId,projectId:this.projectId,expectedDraftSeq,expectedStateRevision});
    const revision=await this.store.commitPrepared({projectId:this.projectId,expectedHead:this.head,snapshot:{...snapshot,templatePlacements},
      assets:[worldMap,...(preview?[preview]:[])],map,sourcePresetRevisionId});
    this.head=revision;this.savedRevision=revision;this.mapId=capture.mapId;return revision;
  }
  async preparePreset(revisionId:string,reference:SceneReferenceDTO|null,capabilities:LightCapabilitiesDTO){
    const result=await this.store.presetApplications.prepare(revisionId,{projectId:this.projectId,space:'arWorld',mapId:this.mapId,reference,capabilities});
    if(result.status!=='resolved')return result;
    if(result.value.expectedHead!==this.head)throw new BusinessError('HEAD_CONFLICT','项目版本已变化，请重新打开后应用模板。');
    const lights:LightDraft[]=result.value.lights.map(light=>{
      if(light.space!=='arWorld')throw new BusinessError('UNSUPPORTED_CAPABILITY','当前编辑器只支持 AR 灯光。');
      return {...light,pose:{positionM:{...light.pose.positionM},orientationQuat:[...light.pose.orientationQuat]}};
    });
    return {status:'resolved' as const,value:lights};
  }
  async saveAsPreset(reference:SceneReferenceDTO|null,options?:SavePresetOptionsDTO){
    if(!this.savedRevision)throw new BusinessError('INVALID_INPUT','请先保存一次项目，再从已保存版本提取模板。');
    return this.store.presets.saveFromLightingRevision(this.savedRevision,reference,options);
  }}
