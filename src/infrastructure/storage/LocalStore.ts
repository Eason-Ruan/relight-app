import {migrateLightingSnapshot} from '../../core/models/migration';
import {SqlLibrary} from './SqlLibrary';
import {SqlPhotoGroups} from './SqlPhotoGroups';
import type {CloudRecord} from '../../features/cloud/models/contracts';
import {validateCloudDocument} from '../../features/cloud/validation';
import {SqlSyncQueue} from './SqlSyncQueue';
import {enqueueCloud} from './cloudDocument';
import {PresetApplicationService} from '../../features/preset/PresetApplicationService';
import {SqlPresetRepository} from './SqlPresetRepository';
import {ValidatedLightTranslation} from '../../features/translation/ValidatedLightTranslation';
import type {LightTranslationService} from '../../features/translation/models/contracts';
import type { ProjectRepository, ARMapDTO, CreateProjectDTO, RestorePlanDTO } from '../../features/project/models/contracts';
import type { AssetDTO, AssetRepository, PreparedAssetDTO } from '../../features/assets/models/contracts';
import type { WorkspaceDTO } from '../../features/workspace/models/contracts';
import type { LightingSnapshotDTO } from '../../core/models/lighting';
import { BusinessError } from '../../core/models/errors';
import { requireInput, validateAsset, validateId, validateLightingSnapshot, validateMap, validateName, validatePreparedAsset, validateUTC } from '../../core/models/validation';
import { SerialQueue, SqlDatabase, type SqlConnection } from './SqlDatabase';
import { assetDTO, preparedDTO, projectDTO, revisionDTO, mapDTO, type AssetRow, type ProjectRow, type RevisionRow, type MapRow } from './rows';
import { matchesFile, type FileStore } from './FileStore';
import { LocalEvents } from './LocalEvents';
import { migrate, ensureWorkspace } from './migrations';
import { pageInput, pageOutput } from './pagination';

function equal(a: unknown, b: unknown): boolean {
  function sorted(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(sorted);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([,x]) => x !== undefined).sort(([a],[b]) => a.localeCompare(b)).map(([k,x]) => [k,sorted(x)]));
    return v;
  }
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}
export interface LocalStoreOptions { db: SqlDatabase; files: FileStore; id: () => string; now?: () => string; workspaceId?: string; translation?:LightTranslationService }
export interface PreparedCommit {
  projectId: string; expectedHead: string | null; snapshot: LightingSnapshotDTO;
  assets: readonly PreparedAssetDTO[]; map?: ARMapDTO; sourcePresetRevisionId?: string;
  newProjectName?: string;
}
/** Production repositories, one workspace scope per instance. No native or UI imports. */
export class LocalStore {
  readonly events = new LocalEvents();
  private readonly fileOperations = new SerialQueue();
  private cloudUploader?: (id:string)=>Promise<{assetId:string;objectKey:string}>;
  configureCloudUpload(upload:(id:string)=>Promise<{assetId:string;objectKey:string}>){this.cloudUploader=upload;}
  readonly syncQueue:SqlSyncQueue;
  readonly presetEvents=new LocalEvents();
  readonly lightTranslation:ValidatedLightTranslation;
  readonly presets:SqlPresetRepository;
  readonly photoGroups:SqlPhotoGroups;
  readonly library:SqlLibrary;
  readonly presetApplications:PresetApplicationService;
  private constructor(private readonly options: LocalStoreOptions, readonly workspace: WorkspaceDTO) {
    Object.freeze(workspace);
    this.library=new SqlLibrary(options.db,workspace.workspaceId,options.id,()=>this.now(),()=>this.presetEvents.emit());
    this.photoGroups=new SqlPhotoGroups(options.db,workspace.workspaceId,options.id,()=>this.now(),()=>this.presetEvents.emit());
    this.syncQueue=new SqlSyncQueue(options.db,workspace.workspaceId);
    this.lightTranslation=new ValidatedLightTranslation(options.translation);
    this.presets=new SqlPresetRepository({db:options.db,workspaceId:workspace.workspaceId,id:options.id,now:()=>this.now(),
      events:this.presetEvents,projects:this.projects,translation:this.lightTranslation});
    this.presetApplications=new PresetApplicationService(this.projects,this.presets,this.lightTranslation);
  }
  static async open(options: LocalStoreOptions): Promise<LocalStore> {
    await migrate(options.db);
    const workspaceId = await options.db.transaction(c => options.workspaceId ? Promise.resolve(options.workspaceId) : ensureWorkspace(c, options.id, options.now ?? (() => new Date().toISOString())));
    validateId(workspaceId);
    const row = await options.db.read(c => c.get<{ workspace_id: string; label: string; account_user_id: string | null; created_at: string }>('SELECT * FROM workspaces WHERE workspace_id=?', [workspaceId]));
    if (!row) throw new BusinessError('NOT_FOUND', 'Workspace not found.');
    return new LocalStore(options, { workspaceId, label: row.label, createdAt: row.created_at, ...(row.account_user_id ? { accountUserId: row.account_user_id } : {}) });
  }
  readonly workspaces = { getCurrent: async (): Promise<WorkspaceDTO> => ({...this.workspace}) };
  private now(): string { const value = this.options.now?.() ?? new Date().toISOString(); validateUTC(value); return new Date(value).toISOString(); }
  private scope(id: string): void { validateId(id); if (id !== this.workspace.workspaceId) throw new BusinessError('WORKSPACE_MISMATCH', 'Wrong workspace.'); }
  private async project(c: SqlConnection, id: string, includeDeleted = false): Promise<ProjectRow> {
    validateId(id);
    const row = await c.get<ProjectRow>('SELECT * FROM projects WHERE project_id=? AND workspace_id=?' + (includeDeleted ? '' : ' AND deleted_at IS NULL'), [id, this.workspace.workspaceId]);
    if (!row) throw new BusinessError('NOT_FOUND', 'Project not found.'); return row;
  }
  private async asset(c: SqlConnection, id: string): Promise<PreparedAssetDTO> {
    validateId(id);
    const row = await c.get<AssetRow>('SELECT * FROM assets WHERE asset_id=? AND workspace_id=?', [id, this.workspace.workspaceId]);
    const prepared = row && preparedDTO(row);
    if (!prepared) throw new BusinessError('ASSET_UNAVAILABLE', 'Local asset unavailable.', { assetId: id });
    validatePreparedAsset(prepared); return prepared;
  }
  private async verify(input: PreparedAssetDTO): Promise<void> {
    validatePreparedAsset(input); this.scope(input.metadata.workspaceId);
    try {
      if (!matchesFile(input.metadata, await this.options.files.inspect(input.locator))) throw new Error('mismatch');
    } catch { throw new BusinessError('ASSET_UNAVAILABLE', 'Asset is missing or its content changed.', { assetId: input.metadata.assetId }); }
  }
  private async putAsset(c: SqlConnection, input: PreparedAssetDTO): Promise<void> {
    const prior = await c.get<AssetRow>('SELECT * FROM assets WHERE asset_id=?', [input.metadata.assetId]);
    if (prior) { requireInput(prior.workspace_id === this.workspace.workspaceId && equal(preparedDTO(prior), input), 'asset.immutable'); return; }
    const a = input.metadata, l = input.locator;
    await c.run('INSERT INTO assets(asset_id,workspace_id,kind,content_type,byte_size,sha256,width_px,height_px,duration_ms,locator_kind,local_relative_path,native_map_id,native_part,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [a.assetId,a.workspaceId,a.kind,a.contentType,a.byteSize,a.sha256,a.widthPx??null,a.heightPx??null,a.durationMs??null,l.kind,l.kind==='relativePath'?l.relativePath:null,l.kind==='nativeArchive'?l.mapId:null,l.kind==='nativeArchive'?l.part:null,this.now()]);
  }
  private async putMap(c: SqlConnection, map: ARMapDTO,includeDeleted=false): Promise<void> {
    validateMap(map); map={...map,createdAt:new Date(map.createdAt).toISOString()}; await this.project(c,map.projectId,includeDeleted);
    const world = await this.asset(c,map.worldMapAssetId);
    requireInput(world.metadata.kind === 'worldMap','worldMap.kind');
    const inputs = [world];
    if (map.mapPreviewAssetId) { const preview = await this.asset(c,map.mapPreviewAssetId); requireInput(preview.metadata.kind === 'mapPreview','preview.kind'); inputs.push(preview); }
    for (const input of inputs) if (input.locator.kind === 'nativeArchive') requireInput(input.locator.mapId === map.mapId,'map.locator');
    const prior = await c.get<MapRow>('SELECT * FROM ar_maps WHERE map_id=?',[map.mapId]);
    if (prior) { requireInput(equal(mapDTO(prior),map) && prior.project_id === map.projectId,'map.immutable'); return; }
    await c.run('INSERT INTO ar_maps(map_id,workspace_id,project_id,world_map_asset_id,map_preview_asset_id,format,created_at) VALUES(?,?,?,?,?,?,?)',
      [map.mapId,this.workspace.workspaceId,map.projectId,map.worldMapAssetId,map.mapPreviewAssetId??null,map.format,new Date(map.createdAt).toISOString()]);
  }
  private async revision(c: SqlConnection, id: string): Promise<RevisionRow> {
    validateId(id);
    const row = await c.get<RevisionRow>('SELECT r.* FROM lighting_revisions r JOIN projects p ON p.project_id=r.project_id WHERE r.revision_id=? AND p.workspace_id=? AND p.deleted_at IS NULL',[id,this.workspace.workspaceId]);
    if (!row) throw new BusinessError('NOT_FOUND','Version not found.'); return row;
  }
  private async map(c: SqlConnection, id: string): Promise<ARMapDTO> {
    validateId(id);
    const row=await c.get<MapRow>('SELECT m.* FROM ar_maps m JOIN projects p ON p.project_id=m.project_id WHERE m.map_id=? AND p.workspace_id=? AND p.deleted_at IS NULL',[id,this.workspace.workspaceId]);
    if (!row) throw new BusinessError('MAP_NOT_READY','Project map unavailable.'); return mapDTO(row);
  }
  private async queue(c:SqlConnection,p:ProjectRow,kind:'upsert'|'delete',revisionId=p.head_revision_id):Promise<void>{
    await enqueueCloud(c,{...p,head_revision_id:revisionId},kind,this.options.id,this.now());
  }
  async accountWorkspace(user:{userId:string;displayName?:string}):Promise<LocalStore>{
    validateId(user.userId);const workspaceId='account-'+user.userId;
    await this.options.db.transaction(async c=>{
      const existing=await c.get<{workspace_id:string}>('SELECT workspace_id FROM workspaces WHERE account_user_id=?',[user.userId]);
      if(existing){requireInput(existing.workspace_id===workspaceId,'account.workspace');return;}
      await c.run('INSERT INTO workspaces(workspace_id,account_user_id,label,created_at) VALUES(?,?,?,?)',[workspaceId,user.userId,user.displayName??'账号工作区',this.now()]);
    });
    return LocalStore.open({...this.options,workspaceId});
  }
  readonly assets: AssetRepository = {
    registerPrepared: input => this.fileOperations.run(async()=> {
      await this.verify(input);
      await this.options.db.transaction(c=>this.putAsset(c,input));
      return { ...input.metadata };
    }),
    getMetadata: async id => this.options.db.read(async c => assetDTO((await c.get<AssetRow>('SELECT * FROM assets WHERE asset_id=? AND workspace_id=?',[id,this.workspace.workspaceId])) ?? (()=>{throw new BusinessError('ASSET_UNAVAILABLE','Asset not found.');})())),
    importToPersistentStorage: (uri,input) => this.fileOperations.run(async()=> {
      this.scope(input.workspaceId);
      const assetId=this.options.id();
      let imported: Awaited<ReturnType<FileStore['importFile']>>;
      try { imported=await this.options.files.importFile(uri,assetId); }
      catch(error) { throw error instanceof BusinessError?error:new BusinessError('ASSET_UNAVAILABLE','素材导入失败，请重新选择。'); }
      const metadata: AssetDTO={assetId,workspaceId:input.workspaceId,kind:input.kind,contentType:input.contentType,byteSize:imported.info.byteSize,sha256:imported.info.sha256};
      try {
        const prepared={metadata,locator:imported.locator}; await this.verify(prepared);
        await this.options.db.transaction(c=>this.putAsset(c,prepared));
        return {...metadata,localRelativePath:imported.locator.relativePath};
      } catch(error) { await this.options.files.discard(imported.locator).catch(()=>undefined); throw error; }
    }),
    resolveLocalUri: id => this.fileOperations.run(async()=> {
      const prepared=await this.options.db.read(c=>this.asset(c,id)); await this.verify(prepared);
      return (await this.options.files.inspect(prepared.locator)).uri;
    }),
    upload: async id=>{if(!this.cloudUploader)throw new BusinessError('UNAUTHENTICATED','请先登录并配置云服务。');return this.cloudUploader(id);},
    remove: id => this.fileOperations.run(async()=> {
      await this.options.db.transaction(async c=>{
        await this.asset(c,id);
        const refs=await c.get<{n:number}>('SELECT (SELECT count(*) FROM projects WHERE source_asset_id=?) + (SELECT count(*) FROM ar_maps WHERE world_map_asset_id=? OR map_preview_asset_id=?) AS n',[id,id,id]);
        requireInput(refs?.n===0,'asset.inUse');
        await c.run('DELETE FROM assets WHERE asset_id=? AND workspace_id=?',[id,this.workspace.workspaceId]);
      });
      // Retain orphan files for explicit maintenance; never race readers or native archive owners.
    }),
  };
  readonly projects: ProjectRepository = {
    list: async(workspaceId,cursor,size)=>{
      this.scope(workspaceId); const query='projects:'+workspaceId, page=pageInput(query,cursor,size);
      const rows=await this.options.db.read(c=>c.all<ProjectRow>('SELECT * FROM projects WHERE workspace_id=? AND deleted_at IS NULL'+(page.after?' AND (updated_at < ? OR (updated_at=? AND project_id<?))':'')+' ORDER BY updated_at DESC,project_id DESC LIMIT ?',
        [workspaceId,...(page.after?[page.after[0],page.after[0],page.after[1]]:[]),page.size+1]));
      const result=pageOutput(rows,page.size,query,r=>[r.updated_at,r.project_id]);
      return {projects:result.items.map(projectDTO),...(result.nextCursor?{nextCursor:result.nextCursor}:{})};
    },
    create: input => this.fileOperations.run(async()=> {
      this.scope(input.workspaceId); validateName(input.name); requireInput(['localOnly','cloud'].includes(input.syncMode),'syncMode');
      if(input.sourceAsset) {
        validateAsset(input.sourceAsset); this.scope(input.sourceAsset.workspaceId);
        const prepared=await this.options.db.read(c=>this.asset(c,input.sourceAsset!.assetId));
        requireInput(equal(prepared.metadata,input.sourceAsset)&&['image','video'].includes(prepared.metadata.kind),'sourceAsset');
        await this.verify(prepared);
      }
      const created=await this.options.db.transaction(async c=>{
        const id=this.options.id(),time=this.now();
        await c.run('INSERT INTO projects(project_id,workspace_id,name,source_asset_id,sync_mode,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
          [id,input.workspaceId,input.name,input.sourceAsset?.assetId??null,input.syncMode,time,time]);
        const p=await this.project(c,id); await this.queue(c,p,'upsert'); return projectDTO(p);
      }); this.events.emit(); return created;
    }),
    get: id=>this.options.db.read(async c=>projectDTO(await this.project(c,id))),
    getRevision: id=>this.options.db.read(async c=>revisionDTO(await this.revision(c,id))),
    listRevisions: async(id,cursor,size)=>{
      const query='revisions:'+this.workspace.workspaceId+':'+id,page=pageInput(query,cursor,size);
      return this.options.db.read(async c=>{
        await this.project(c,id);
        const rows=await c.all<RevisionRow>('SELECT * FROM lighting_revisions WHERE project_id=?'+(page.after?' AND (created_at<? OR (created_at=? AND revision_id<?))':'')+' ORDER BY created_at DESC,revision_id DESC LIMIT ?',
          [id,...(page.after?[page.after[0],page.after[0],page.after[1]]:[]),page.size+1]);
        const result=pageOutput(rows,page.size,query,r=>[r.created_at,r.revision_id]);
        return {...result,items:result.items.map(revisionDTO)};
      });
    },
    prepareRestore: async(projectId,revisionId)=>{
      const plan=await this.options.db.read(async c=>{
        const p=await this.project(c,projectId),r=await this.revision(c,revisionId);
        requireInput(r.project_id===projectId,'revision.projectId');
        const map=r.map_id?await this.map(c,r.map_id):undefined;
        const snapshot: LightingSnapshotDTO={schemaVersion:r.schema_version,lights:revisionDTO(r).lights,templatePlacements:revisionDTO(r).templatePlacements,ambientExposure:r.ambient_exposure ?? 0.5,...(map?{mapId:map.mapId,mapAssetRefs:{worldMapAssetId:map.worldMapAssetId,...(map.mapPreviewAssetId?{mapPreviewAssetId:map.mapPreviewAssetId}:{})}}:{})};
        validateLightingSnapshot(snapshot);
        return {projectId,sourceRevisionId:revisionId,expectedHead:p.head_revision_id,snapshot,requiresRelocalization:!!map,...(map?{map}:{})} satisfies RestorePlanDTO;
      });
      const p=await this.projects.get(projectId);
      const ids=[p.sourceAssetId,plan.map?.worldMapAssetId,plan.map?.mapPreviewAssetId].filter((v):v is string=>!!v);
      for(const id of ids) await this.assets.resolveLocalUri(id);
      return plan;
    },
    registerMap: map=>this.fileOperations.run(async()=>{
      const ids=[map.worldMapAssetId,map.mapPreviewAssetId].filter((v):v is string=>!!v);
      for(const id of ids) await this.verify(await this.options.db.read(c=>this.asset(c,id)));
      await this.options.db.transaction(c=>this.putMap(c,map)); return {...map};
    }),
    getMap:id=>this.options.db.read(c=>this.map(c,id)),
    updateMetadata: async(id,patch)=>{
      requireInput(patch!==null&&typeof patch==='object'&&Object.keys(patch).every(k=>k==='name'||k==='syncMode'),'patch');
      if(patch.name!==undefined)validateName(patch.name);
      if(patch.syncMode!==undefined)requireInput(['localOnly','cloud'].includes(patch.syncMode),'syncMode');
      const result=await this.options.db.transaction(async c=>{
        const p=await this.project(c,id);
        if(p.sync_mode==='cloud'&&patch.syncMode==='localOnly') {
          const pending=await c.get<{n:number}>("SELECT count(*) AS n FROM sync_operations WHERE project_id=? AND state!='synced' AND superseded_by IS NULL",[id]); requireInput(pending?.n===0,'sync.pending');
        }
        await c.run('UPDATE projects SET name=?,sync_mode=?,updated_at=? WHERE project_id=? AND workspace_id=?',[patch.name??p.name,patch.syncMode??p.sync_mode,this.now(),id,this.workspace.workspaceId]);
        const updated=await this.project(c,id); await this.queue(c,updated,'upsert'); return projectDTO(updated);
      }); this.events.emit(); return result;
    },
    detachFromCloud: async(id)=>{
      const result=await this.options.db.transaction(async c=>{
        const p=await this.project(c,id);
        if(p.sync_mode==='localOnly')return projectDTO(p);
        await this.queue(c,p,'delete');
        await c.run("UPDATE projects SET sync_mode='localOnly', remote_head_revision_id=NULL, remote_version=NULL, updated_at=? WHERE project_id=? AND workspace_id=?",[this.now(),id,this.workspace.workspaceId]);
        return projectDTO(await this.project(c,id));
      }); this.events.emit(); return result;
    },
    commitRevision:(projectId,expectedHead,snapshot,sourcePresetRevisionId)=>this.commitPrepared({projectId,expectedHead,snapshot,assets:[],sourcePresetRevisionId}),
    remove:async id=>{
      await this.options.db.transaction(async c=>{
        const p=await this.project(c,id);
        await this.queue(c,p,'delete');
        if(p.sync_mode==='cloud'){
          const deletion=await c.get<{op_id:string}>("SELECT op_id FROM sync_operations WHERE project_id=? AND workspace_id=? AND kind='delete' AND superseded_by IS NULL ORDER BY outbox_seq DESC LIMIT 1",[id,this.workspace.workspaceId]);
          if(deletion)await c.run("UPDATE sync_operations SET superseded_by=?,lease_until=0 WHERE project_id=? AND workspace_id=? AND state!='synced' AND op_id!=? AND superseded_by IS NULL",[deletion.op_id,id,this.workspace.workspaceId,deletion.op_id]);
        }
        const time=this.now(); await c.run('UPDATE projects SET deleted_at=?,updated_at=? WHERE project_id=? AND workspace_id=?',[time,time,id,this.workspace.workspaceId]);
      }); this.events.emit();
    },
    observe:(id,listener)=>{
      validateId(id); let active=true, sequence=0;
      const refresh=()=>{const request=++sequence; void this.projects.get(id).then(p=>{if(active&&request===sequence){try{listener(p);}catch{}}}).catch(error=>{
        if(active&&request===sequence&&error instanceof BusinessError&&error.code==='NOT_FOUND'){try{listener(null);}catch{}}
      });};
      const off=this.events.subscribe(refresh);refresh();
      return ()=>{active=false;sequence++;off();};
    },
  };
  /** Copy the last saved image plan atomically, reusing the immutable source asset. */
  async duplicateImageProject(id:string):Promise<string>{
    const p=await this.projects.get(id);
    if(!p.sourceAssetId)throw new BusinessError('UNSUPPORTED_CAPABILITY','AR 项目复制需要原生地图克隆支持。');
    const asset=await this.options.db.read(c=>this.asset(c,p.sourceAssetId!));await this.verify(asset);
    requireInput(asset.metadata.kind==='image','project.image');
    const result=await this.options.db.transaction(async c=>{
      const current=await this.project(c,id),projectId=this.options.id(),time=this.now();
      const revision=current.head_revision_id?await this.revision(c,current.head_revision_id):null;
      requireInput(!revision?.map_id,'project.image');
      await c.run('INSERT INTO projects(project_id,workspace_id,name,source_asset_id,sync_mode,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
        [projectId,this.workspace.workspaceId,current.name.slice(0,115)+' 副本',current.source_asset_id,'localOnly',time,time]);
      if(revision){
        const revisionId=this.options.id();
        await c.run('INSERT INTO lighting_revisions(revision_id,workspace_id,project_id,source_preset_revision_id,space,schema_version,lights_json,ambient_exposure,template_placements_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
          [revisionId,this.workspace.workspaceId,projectId,revision.source_preset_revision_id,JSON.parse(revision.lights_json).length?'imageUV':null,revision.schema_version,revision.lights_json,revision.ambient_exposure,revision.template_placements_json,time]);
        await c.run('UPDATE projects SET head_revision_id=? WHERE project_id=?',[revisionId,projectId]);
      }
      const created=await this.project(c,projectId);await this.queue(c,created,'upsert');return projectId;
    });this.events.emit();return result;
  }
  async uploadMaterial(id:string){
    const prepared=await this.options.db.read(c=>this.asset(c,id));await this.verify(prepared);
    if(!this.options.files.readBytes)throw new BusinessError('UNSUPPORTED_CAPABILITY','File byte reader unavailable.');
    const bytes=await this.options.files.readBytes(prepared.locator);
    return {metadata:prepared.metadata,bytes};
  }
  async receiveCloudAssets(record:CloudRecord,download:(id:string)=>Promise<Uint8Array>){
    validateCloudDocument(record.document);this.scope(record.document.project.workspaceId);
    const prepared:PreparedAssetDTO[]=[];
    for(const metadata of record.document.assets){
      const existing=await this.options.db.read(c=>c.get<AssetRow>('SELECT * FROM assets WHERE asset_id=? AND workspace_id=?',[metadata.assetId,this.workspace.workspaceId]));
      if(existing){const local=preparedDTO(existing);requireInput(local&&equal(local.metadata,metadata),'asset.immutable');await this.verify(local);continue;}
      if(!this.options.files.writeDownloaded)throw new BusinessError('UNSUPPORTED_CAPABILITY','File download writer unavailable.');
      const bytes=await download(metadata.assetId);
      // The file adapter computes actual hash/size; SQL metadata is published only after it matches.
      const stored=await this.options.files.writeDownloaded(bytes,metadata.assetId),asset={metadata,locator:stored.locator};
      if(!matchesFile(metadata,stored.info)){await this.options.files.discard(stored.locator);throw new BusinessError('ASSET_UNAVAILABLE','Downloaded file integrity failure.');}
      prepared.push(asset);
    }
    return prepared;
  }
  async applyCloudDeletion(record:CloudRecord){
    validateCloudDocument(record.document);validateId(record.remoteVersion);
    const deletedAt=record.document.deletedAt;
    requireInput(deletedAt,'project.deletedAt');validateUTC(deletedAt);
    this.scope(record.document.project.workspaceId);
    const changed=await this.options.db.transaction(async c=>{
      const id=record.document.project.projectId;
      const project=await c.get<ProjectRow>('SELECT * FROM projects WHERE project_id=? AND workspace_id=?',[id,this.workspace.workspaceId]);
      if(!project||project.sync_mode==='localOnly')return false;
      const pending=await c.get<{n:number}>("SELECT count(*) AS n FROM sync_operations WHERE project_id=? AND workspace_id=? AND state!='synced' AND superseded_by IS NULL",[id,this.workspace.workspaceId]);
      if(pending?.n)throw new BusinessError('HEAD_CONFLICT','本机存在未确认修改，请先处理同步冲突。');
      await c.run('UPDATE projects SET deleted_at=?,remote_version=?,remote_head_revision_id=? WHERE project_id=? AND workspace_id=?',[deletedAt,record.remoteVersion,record.document.project.headRevisionId??null,id,this.workspace.workspaceId]);
      return true;
    });
    if(changed)this.events.emit();
  }
  async integrateCloud(record:CloudRecord,prepared:readonly PreparedAssetDTO[],expectedHead:string|null,mode:'pull'|'local'|'remote',conflictOpId?:string){
    validateCloudDocument(record.document);validateId(record.remoteVersion);this.scope(record.document.project.workspaceId);
    record=JSON.parse(JSON.stringify(record)) as CloudRecord;
    for(const a of prepared)await this.verify(a);
    const {document:doc}=record;
    const result=await this.options.db.transaction(async c=>{
      let p=await c.get<ProjectRow>('SELECT * FROM projects WHERE project_id=? AND workspace_id=?',[doc.project.projectId,this.workspace.workspaceId]);
      if((p?.head_revision_id??null)!==expectedHead)throw new BusinessError('HEAD_CONFLICT','项目在下载期间发生变化，请重试。');
      if(mode==='pull'){
        const pending=await c.get<{n:number}>("SELECT count(*) n FROM sync_operations WHERE project_id=? AND state!='synced' AND superseded_by IS NULL AND superseded_by IS NULL",[doc.project.projectId]);
        if(pending?.n)throw new BusinessError('HEAD_CONFLICT','本机存在未确认修改，请先处理同步冲突。');
      }else{
        requireInput(conflictOpId,'conflict.opId');
        const conflict=await c.get('SELECT 1 FROM sync_operations WHERE op_id=? AND workspace_id=? AND project_id=? AND state=? AND superseded_by IS NULL',[conflictOpId,this.workspace.workspaceId,doc.project.projectId,'conflict']);
        requireInput(conflict,'conflict.state');requireInput(p,'conflict.project');
      }
      for(const a of prepared)await this.putAsset(c,a);
      for(const a of doc.assets){const local=await this.asset(c,a.assetId);requireInput(equal(local.metadata,a),'asset.metadata');}
      if(!p){
        await c.run('INSERT INTO projects(project_id,workspace_id,name,source_asset_id,sync_mode,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',[doc.project.projectId,this.workspace.workspaceId,doc.project.name,doc.project.sourceAssetId??null,'cloud',doc.project.createdAt,doc.project.updatedAt]);
        p=await this.project(c,doc.project.projectId);
      }
      requireInput(p.created_at===doc.project.createdAt&&p.source_asset_id===(doc.project.sourceAssetId??null),'project.immutable');
      for(const r of doc.presets){
        const previous=await c.get<{light_intents_json:string;cylinder_template_json:string|null;schema_version:number;preset_id:string;created_at:string}>('SELECT * FROM preset_revisions WHERE preset_revision_id=?',[r.presetRevisionId]);
        if(previous){requireInput(previous.preset_id===r.presetId&&previous.schema_version===r.schemaVersion&&previous.created_at===r.createdAt&&equal(JSON.parse(previous.light_intents_json),r.lightIntents)&&equal(previous.cylinder_template_json?JSON.parse(previous.cylinder_template_json):undefined,r.cylinderTemplate),'preset.immutable');continue;}
        const root=await c.get<{workspace_id:string}>('SELECT workspace_id FROM presets WHERE preset_id=?',[r.presetId]);
        if(root)requireInput(root.workspace_id===this.workspace.workspaceId,'preset.workspace');
        else await c.run('INSERT INTO presets(preset_id,workspace_id,name,created_at,updated_at) VALUES(?,?,?,?,?)',[r.presetId,this.workspace.workspaceId,'云端来源模板',r.createdAt,r.createdAt]);
        await c.run('INSERT INTO preset_revisions(preset_revision_id,workspace_id,preset_id,schema_version,light_intents_json,cylinder_template_json,created_at) VALUES(?,?,?,?,?,?,?)',[r.presetRevisionId,this.workspace.workspaceId,r.presetId,r.schemaVersion,JSON.stringify(r.lightIntents),r.cylinderTemplate?JSON.stringify(r.cylinderTemplate):null,r.createdAt]);
        await c.run('UPDATE presets SET head_preset_revision_id=COALESCE(head_preset_revision_id,?) WHERE preset_id=?',[r.presetRevisionId,r.presetId]);
      }
      for(const m of doc.maps)await this.putMap(c,m,true);
      const remaining=[...doc.revisions];let progress=true;
      while(remaining.length&&progress){
        progress=false;
        for(let i=remaining.length-1;i>=0;i--){
          const r=remaining[i],old=await c.get<RevisionRow>('SELECT * FROM lighting_revisions WHERE revision_id=?',[r.revisionId]);
          if(old){requireInput(equal(revisionDTO(old),r),'revision.immutable');remaining.splice(i,1);progress=true;continue;}
          if(r.parentRevisionId&&!await c.get('SELECT 1 FROM lighting_revisions WHERE revision_id=? AND project_id=?',[r.parentRevisionId,r.projectId]))continue;
          await c.run('INSERT INTO lighting_revisions(revision_id,workspace_id,project_id,parent_revision_id,source_preset_revision_id,map_id,space,schema_version,lights_json,ambient_exposure,template_placements_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
            [r.revisionId,this.workspace.workspaceId,r.projectId,r.parentRevisionId??null,r.sourcePresetRevisionId??null,r.mapId??null,r.mapId?'arWorld':r.lights.length?'imageUV':null,r.schemaVersion,JSON.stringify(r.lights),r.ambientExposure??null,r.templatePlacements?JSON.stringify(r.templatePlacements):null,r.createdAt]);
          remaining.splice(i,1);progress=true;
        }
      }
      requireInput(remaining.length===0,'revision.parents');
      const local=mode==='local',time=this.now();
      const maxOrder=(await c.get<{n:number}>('SELECT COALESCE(MAX(outbox_seq),0) n FROM sync_operations WHERE project_id=?',[p.project_id]))!.n;
      await c.run('UPDATE projects SET name=?,head_revision_id=?,updated_at=?,deleted_at=?,remote_version=?,remote_head_revision_id=?,remote_ack_order=MAX(remote_ack_order,?) WHERE project_id=?',
        [local?p.name:doc.project.name,local?p.head_revision_id:doc.project.headRevisionId??null,time,local?p.deleted_at:doc.deletedAt??null,record.remoteVersion,doc.project.headRevisionId??null,maxOrder,p.project_id]);
      let newOpId:string|undefined;
      if(mode!=='pull'){
        const merged=(await c.get<ProjectRow>('SELECT * FROM projects WHERE project_id=?',[p.project_id]))!;
        newOpId=await enqueueCloud(c,merged,merged.deleted_at?'delete':'upsert',this.options.id,time);
        await c.run("UPDATE sync_operations SET superseded_by=?,lease_until=0 WHERE project_id=? AND workspace_id=? AND state!='synced' AND op_id!=? AND superseded_by IS NULL",[newOpId!,p.project_id,this.workspace.workspaceId,newOpId!]);
      }
      return newOpId;
    });
    this.events.emit();this.presetEvents.emit();return result;
  }
  /** Prepared files + metadata + map + version/head/outbox in ONE database transaction. */
  async commitPrepared(input: PreparedCommit): Promise<string> {
    validateLightingSnapshot(input.snapshot);
    input={...input,snapshot:migrateLightingSnapshot(input.snapshot)};
    for(const prepared of input.assets)validatePreparedAsset(prepared);
    if(input.map) {
      validateMap(input.map);
      requireInput(input.map.mapId===input.snapshot.mapId && input.map.projectId===input.projectId,'map.snapshot');
    }
    // Snapshot caller-owned mutable objects before waiting on the operation queue.
    input=JSON.parse(JSON.stringify(input)) as PreparedCommit;
    return this.fileOperations.run(async()=>{
      validateLightingSnapshot(input.snapshot);
      if(input.expectedHead!==null)validateId(input.expectedHead,'expectedHead');
      const staged=new Map(input.assets.map(a=>[a.metadata.assetId,a]));
      requireInput(staged.size===input.assets.length,'assets.duplicate');
      if(input.newProjectName!==undefined) {
        validateId(input.projectId,'projectId');
        validateName(input.newProjectName);
        requireInput(input.expectedHead===null && input.map,'newProject');
      }
      const p=input.newProjectName===undefined?await this.projects.get(input.projectId):undefined;
      const ids=new Set(input.assets.map(a=>a.metadata.assetId));
      if(p?.sourceAssetId)ids.add(p.sourceAssetId);
      if(input.snapshot.mapAssetRefs) {
        ids.add(input.snapshot.mapAssetRefs.worldMapAssetId);
        if(input.snapshot.mapAssetRefs.mapPreviewAssetId)ids.add(input.snapshot.mapAssetRefs.mapPreviewAssetId);
      }
      for(const id of ids)await this.verify(staged.get(id)??await this.options.db.read(c=>this.asset(c,id)));
      const revisionId=await this.options.db.transaction(async c=>{
        if(input.newProjectName!==undefined) {
          const time=this.now();
          await c.run('INSERT INTO projects(project_id,workspace_id,name,sync_mode,created_at,updated_at) VALUES(?,?,?,?,?,?)',
            [input.projectId,this.workspace.workspaceId,input.newProjectName,this.workspace.accountUserId?'cloud':'localOnly',time,time]);
        }
        const row=await this.project(c,input.projectId);
        if(row.head_revision_id!==input.expectedHead)throw new BusinessError('HEAD_CONFLICT','Project head changed.',{expectedHead:input.expectedHead,actualHead:row.head_revision_id});
        for(const asset of input.assets)await this.putAsset(c,asset);
        if(input.map) {requireInput(input.map.projectId===input.projectId,'map.project');await this.putMap(c,input.map);}
        for(const placement of input.snapshot.templatePlacements??[]){
          requireInput(await c.get('SELECT 1 FROM preset_revisions WHERE preset_revision_id=? AND workspace_id=?',[placement.presetRevisionId,this.workspace.workspaceId]),'templatePlacement.presetRevisionId');
        }
        if(input.sourcePresetRevisionId) {
          const preset=await c.get('SELECT 1 FROM preset_revisions WHERE preset_revision_id=? AND workspace_id=?',[input.sourcePresetRevisionId,this.workspace.workspaceId]);
          requireInput(preset,'sourcePresetRevisionId');
        }
        if(input.snapshot.lights.some(l=>l.space==='imageUV')) {
          requireInput(row.source_asset_id,'sourceAsset');
          requireInput((await this.asset(c,row.source_asset_id)).metadata.kind==='image','sourceAsset.kind');
        }
        if(input.snapshot.mapId) {
          const map=await this.map(c,input.snapshot.mapId);
          requireInput(map.projectId===row.project_id&&map.worldMapAssetId===input.snapshot.mapAssetRefs?.worldMapAssetId&&map.mapPreviewAssetId===input.snapshot.mapAssetRefs?.mapPreviewAssetId,'mapAssetRefs');
        }
        const id=this.options.id(),time=this.now();
        await c.run('INSERT INTO lighting_revisions(revision_id,workspace_id,project_id,parent_revision_id,source_preset_revision_id,map_id,space,schema_version,lights_json,ambient_exposure,template_placements_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
          [id,this.workspace.workspaceId,row.project_id,row.head_revision_id,input.sourcePresetRevisionId??null,input.snapshot.mapId??null,input.snapshot.mapId?'arWorld':input.snapshot.lights.length?'imageUV':null,input.snapshot.schemaVersion,JSON.stringify(input.snapshot.lights),input.snapshot.ambientExposure??null,input.snapshot.templatePlacements?JSON.stringify(input.snapshot.templatePlacements):null,time]);
        const result=await c.run('UPDATE projects SET head_revision_id=?,updated_at=? WHERE project_id=? AND workspace_id=? AND head_revision_id IS ? AND deleted_at IS NULL',
          [id,time,row.project_id,this.workspace.workspaceId,input.expectedHead]);
        if(result.changes!==1)throw new BusinessError('HEAD_CONFLICT','Project changed during save.');
        await this.queue(c,{...row,head_revision_id:id},'upsert',id);return id;
      });this.events.emit();return revisionId;
    });
  }
}
