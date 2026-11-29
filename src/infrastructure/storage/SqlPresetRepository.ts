import type {PresetDTO,PresetRepository,PresetRevisionDTO,SavePresetOptionsDTO,PresetRevisionInputDTO} from '../../features/preset/models/contracts';
import type {CylinderTemplatePayload} from '../../core/models/cylinderTemplate';
import type {ProjectRepository} from '../../features/project/models/contracts';
import type {LightingSnapshotDTO,LightIntentDTO,SceneReferenceDTO,TranslationResultDTO} from '../../core/models/lighting';
import type {LightTranslationService} from '../../features/translation/models/contracts';
import {BusinessError} from '../../core/models/errors';
import {requireInput,validateId,validateName,validatePresetRevision,validateUTC,validateSceneReference,validateCylinderTemplate} from '../../core/models/validation';
import type {SqlConnection,SqlDatabase} from './SqlDatabase';
import type {LocalEvents} from './LocalEvents';
import {pageInput,pageOutput} from './pagination';
interface PresetRow{preset_id:string;workspace_id:string;name:string;head_preset_revision_id:string;updated_at:string;deleted_at:string|null}
interface VersionRow{preset_revision_id:string;preset_id:string;schema_version:number;light_intents_json:string;cylinder_template_json:string|null;created_at:string}
const clone=<T>(v:T):T=>JSON.parse(JSON.stringify(v)) as T;
function presetDTO(r:PresetRow):PresetDTO{return {presetId:r.preset_id,workspaceId:r.workspace_id,name:r.name,headPresetRevisionId:r.head_preset_revision_id};}
function versionDTO(r:VersionRow):PresetRevisionDTO{
  const value={presetRevisionId:r.preset_revision_id,presetId:r.preset_id,schemaVersion:r.schema_version,lightIntents:JSON.parse(r.light_intents_json) as LightIntentDTO[],createdAt:r.created_at,...(r.cylinder_template_json?{cylinderTemplate:JSON.parse(r.cylinder_template_json) as CylinderTemplatePayload}:{})};
  validatePresetRevision(value);return value;
}
export interface PresetStorageOptions{db:SqlDatabase;workspaceId:string;id:()=>string;now:()=>string;events:LocalEvents;projects:ProjectRepository;translation:LightTranslationService}
export class SqlPresetRepository implements PresetRepository{
  constructor(private readonly options:PresetStorageOptions){}
  private scope(id:string){validateId(id);if(id!==this.options.workspaceId)throw new BusinessError('WORKSPACE_MISMATCH','Wrong workspace.');}
  private time(){const time=this.options.now();validateUTC(time);return new Date(time).toISOString();}
  private async preset(c:SqlConnection,id:string){
    validateId(id);const p=await c.get<PresetRow>('SELECT * FROM presets WHERE preset_id=? AND workspace_id=? AND deleted_at IS NULL AND head_preset_revision_id IS NOT NULL',[id,this.options.workspaceId]);
    if(!p)throw new BusinessError('NOT_FOUND','Personal preset not found.');return p;
  }
  private async version(c:SqlConnection,id:string){
    validateId(id);const r=await c.get<VersionRow>('SELECT r.* FROM preset_revisions r JOIN presets p ON p.preset_id=r.preset_id WHERE r.preset_revision_id=? AND p.workspace_id=?',[id,this.options.workspaceId]);
    if(!r)throw new BusinessError('NOT_FOUND','Personal preset version not found.');return r;
  }
  async listMine(workspaceId:string,cursor?:string,size?:number){
    this.scope(workspaceId);const query='presets:'+workspaceId,page=pageInput(query,cursor,size);
    const rows=await this.options.db.read(c=>c.all<PresetRow>('SELECT * FROM presets WHERE workspace_id=? AND deleted_at IS NULL AND head_preset_revision_id IS NOT NULL'+(page.after?' AND (updated_at<? OR (updated_at=? AND preset_id<?))':'')+' ORDER BY updated_at DESC,preset_id DESC LIMIT ?',
      [workspaceId,...(page.after?[page.after[0],page.after[0],page.after[1]]:[]),page.size+1]));
    const result=pageOutput(rows,page.size,query,r=>[r.updated_at,r.preset_id]);
    return {presets:result.items.map(presetDTO),...(result.nextCursor?{nextCursor:result.nextCursor}:{})};
  }
  get(id:string){return this.options.db.read(async c=>presetDTO(await this.preset(c,id)));}
  getRevision(id:string){return this.options.db.read(async c=>versionDTO(await this.version(c,id)));}
  async listRevisions(id:string,cursor?:string,size?:number){
    const query='preset-versions:'+this.options.workspaceId+':'+id,page=pageInput(query,cursor,size);
    return this.options.db.read(async c=>{
      await this.preset(c,id);
      const rows=await c.all<VersionRow>('SELECT * FROM preset_revisions WHERE preset_id=?'+(page.after?' AND (created_at<? OR (created_at=? AND preset_revision_id<?))':'')+' ORDER BY created_at DESC,preset_revision_id DESC LIMIT ?',
        [id,...(page.after?[page.after[0],page.after[0],page.after[1]]:[]),page.size+1]);
      const result=pageOutput(rows,page.size,query,r=>[r.created_at,r.preset_revision_id]);return {...result,items:result.items.map(versionDTO)};
    });
  }
  private validateIntents(schemaVersion:number,lightIntents:readonly LightIntentDTO[],cylinderTemplate?:CylinderTemplatePayload){
    validatePresetRevision({presetId:'validation',presetRevisionId:'validation-version',createdAt:'2026-01-01T00:00:00.000Z',schemaVersion,lightIntents,...(cylinderTemplate?{cylinderTemplate}:{})});
  }
  private async insert(c:SqlConnection,name:string,schemaVersion:number,intents:readonly LightIntentDTO[],target?:{presetId:string;expectedHead:string},cylinderTemplate?:CylinderTemplatePayload):Promise<PresetRevisionDTO>{
    validateName(name);this.validateIntents(schemaVersion,intents,cylinderTemplate);
    const time=this.time(),versionId=this.options.id(),presetId=target?.presetId??this.options.id();
    if(target){
      const p=await this.preset(c,target.presetId);
      if(p.head_preset_revision_id!==target.expectedHead)throw new BusinessError('HEAD_CONFLICT','Template head changed.',{expectedHead:target.expectedHead,actualHead:p.head_preset_revision_id});
    }else await c.run('INSERT INTO presets(preset_id,workspace_id,name,created_at,updated_at) VALUES(?,?,?,?,?)',[presetId,this.options.workspaceId,name,time,time]);
    await c.run('INSERT INTO preset_revisions(preset_revision_id,workspace_id,preset_id,schema_version,light_intents_json,cylinder_template_json,created_at) VALUES(?,?,?,?,?,?,?)',
      [versionId,this.options.workspaceId,presetId,schemaVersion,JSON.stringify(intents),cylinderTemplate?JSON.stringify(cylinderTemplate):null,time]);
    const update=await c.run('UPDATE presets SET head_preset_revision_id=?,name=?,updated_at=? WHERE preset_id=? AND workspace_id=? AND head_preset_revision_id IS ? AND deleted_at IS NULL',
      [versionId,name,time,presetId,this.options.workspaceId,target?.expectedHead??null]);
    if(update.changes!==1)throw new BusinessError('HEAD_CONFLICT','Template changed during save.');
    return {presetRevisionId:versionId,presetId,schemaVersion,lightIntents:clone(intents),createdAt:time,...(cylinderTemplate?{cylinderTemplate:clone(cylinderTemplate)}:{})};
  }
  async importRevision(template:PresetRevisionDTO,settings?:{name?:string}){
    validatePresetRevision(template);const input=clone(template),name=settings?.name??'导入的模板';validateName(name);
    const result=await this.options.db.transaction(c=>this.insert(c,name,input.schemaVersion,input.lightIntents,undefined,input.cylinderTemplate));this.options.events.emit();return result;
  }
  async commitRevision(presetId:string,expectedHead:string,input:PresetRevisionInputDTO){
    validateId(presetId);validateId(expectedHead);this.validateIntents(input.schemaVersion,input.lightIntents,input.cylinderTemplate);
    const copy=clone(input);
    const result=await this.options.db.transaction(async c=>{
      const p=await this.preset(c,presetId);return this.insert(c,p.name,copy.schemaVersion,copy.lightIntents,{presetId,expectedHead},copy.cylinderTemplate);
    });this.options.events.emit();return result;
  }
  async saveFromCylinderTemplate(payload:CylinderTemplatePayload,settings:SavePresetOptionsDTO={}){
    validateCylinderTemplate(payload);
    requireInput(settings!==null&&typeof settings==='object'&&Object.keys(settings).every(k=>['name','presetId','expectedHead'].includes(k)),'preset.options');
    requireInput((settings.presetId===undefined)===(settings.expectedHead===undefined),'preset.options.expectedHead');
    if(settings.name!==undefined)validateName(settings.name);
    if(settings.presetId!==undefined){validateId(settings.presetId);validateId(settings.expectedHead,'expectedHead');}
    const captured=clone(payload),options=clone(settings);
    const saved=await this.options.db.transaction(async c=>{
      const name=options.name??(options.presetId?(await this.preset(c,options.presetId)).name:'布光模板');
      return this.insert(c,name,3,[],options.presetId?{presetId:options.presetId,expectedHead:options.expectedHead}:undefined,captured);
    });this.options.events.emit();return saved;
  }
  async saveFromLightingRevision(revisionId:string,reference:SceneReferenceDTO|null,settings:SavePresetOptionsDTO={}):Promise<TranslationResultDTO<PresetRevisionDTO>>{
    validateId(revisionId);
    requireInput(settings!==null&&typeof settings==='object'&&Object.keys(settings).every(k=>['name','presetId','expectedHead'].includes(k)),'preset.options');
    requireInput((settings.presetId===undefined)===(settings.expectedHead===undefined),'preset.options.expectedHead');
    if(reference!==null)validateSceneReference(reference);
    reference=clone(reference);
    if(settings.name!==undefined)validateName(settings.name);
    if(settings.presetId!==undefined){validateId(settings.presetId);validateId(settings.expectedHead,'expectedHead');}
    const options=clone(settings);
    const revision=await this.options.projects.getRevision(revisionId);
    const project=await this.options.projects.get(revision.projectId);
    const map=revision.mapId?await this.options.projects.getMap(revision.mapId):undefined;
    const snapshot:LightingSnapshotDTO={schemaVersion:revision.schemaVersion,lights:revision.lights,...(map?{mapId:map.mapId,mapAssetRefs:{worldMapAssetId:map.worldMapAssetId,...(map.mapPreviewAssetId?{mapPreviewAssetId:map.mapPreviewAssetId}:{})}}:{})};
    const converted=this.options.translation.extract(snapshot,reference);
    if(converted.status!=='resolved')return converted;
    this.validateIntents(1,converted.value);
    const intents=clone(converted.value);
    const saved=await this.options.db.transaction(async c=>{
      // Recheck source visibility and target head after all external conversion work.
      const current=await c.get('SELECT 1 FROM lighting_revisions r JOIN projects p ON p.project_id=r.project_id WHERE r.revision_id=? AND p.workspace_id=? AND p.deleted_at IS NULL',[revisionId,this.options.workspaceId]);
      if(!current)throw new BusinessError('NOT_FOUND','Source version is no longer available.');
      const name=options.name??(options.presetId?(await this.preset(c,options.presetId)).name:project.name+' · 布光模板').slice(0,120);
      return this.insert(c,name,1,intents,options.presetId?{presetId:options.presetId,expectedHead:options.expectedHead}:undefined);
    });this.options.events.emit();return {status:'resolved',value:saved};
  }
  async rename(id:string,name:string){
    validateName(name);const result=await this.options.db.transaction(async c=>{
      await this.preset(c,id);await c.run('UPDATE presets SET name=?,updated_at=? WHERE preset_id=? AND workspace_id=?',[name,this.time(),id,this.options.workspaceId]);
      return presetDTO(await this.preset(c,id));
    });this.options.events.emit();return result;
  }
  async remove(id:string){
    await this.options.db.transaction(async c=>{await this.preset(c,id);const time=this.time();
      await c.run('UPDATE presets SET deleted_at=?,updated_at=? WHERE preset_id=? AND workspace_id=?',[time,time,id,this.options.workspaceId]);});
    this.options.events.emit();
  }
}
