import type {SqlConnection} from './SqlDatabase';
import type {CloudDocument} from '../../features/cloud/models/contracts';
import {validateCloudDocument} from '../../features/cloud/validation';
import {assetDTO,mapDTO,projectDTO,revisionDTO,type ProjectRow,type AssetRow,type MapRow,type RevisionRow} from './rows';
import type {PresetRevisionDTO} from '../../features/preset/models/contracts';
export async function cloudDocument(c:SqlConnection,p:ProjectRow,kind:'upsert'|'delete',time:string):Promise<CloudDocument>{
  const revisions=(await c.all<RevisionRow>('SELECT * FROM lighting_revisions WHERE project_id=? ORDER BY rowid',[p.project_id])).map(revisionDTO);
  const maps=(await c.all<MapRow>('SELECT * FROM ar_maps WHERE project_id=?',[p.project_id])).map(mapDTO);
  const presets:PresetRevisionDTO[]=[];
  for(const id of new Set(revisions.flatMap(r=>[r.sourcePresetRevisionId,...(r.templatePlacements??[]).map(p=>p.presetRevisionId)]).filter((v):v is string=>!!v))){
    const row=await c.get<{preset_revision_id:string;preset_id:string;schema_version:number;light_intents_json:string;cylinder_template_json:string|null;created_at:string}>('SELECT * FROM preset_revisions WHERE preset_revision_id=? AND workspace_id=?',[id,p.workspace_id]);
    if(row)presets.push({presetRevisionId:row.preset_revision_id,presetId:row.preset_id,schemaVersion:row.schema_version,createdAt:row.created_at,lightIntents:JSON.parse(row.light_intents_json),...(row.cylinder_template_json?{cylinderTemplate:JSON.parse(row.cylinder_template_json)}:{})});
  }
  const ids=new Set([p.source_asset_id,...maps.flatMap(m=>[m.worldMapAssetId,m.mapPreviewAssetId])].filter((v):v is string=>!!v));
  const assets=[];
  for(const id of ids){const row=await c.get<AssetRow>('SELECT * FROM assets WHERE asset_id=? AND workspace_id=?',[id,p.workspace_id]);if(row)assets.push(assetDTO(row));}
  const document={project:projectDTO(p),revisions,maps,presets,assets,...(kind==='delete'?{deletedAt:p.deleted_at??time}:{})};
  validateCloudDocument(document);return document;
}
export async function enqueueCloud(c:SqlConnection,p:ProjectRow,kind:'upsert'|'delete',id:()=>string,time:string):Promise<string|undefined>{
  if(p.sync_mode!=='cloud')return;
  const doc=await cloudDocument(c,p,kind,time);
  const seq=(await c.get<{n:number}>('SELECT COALESCE(MAX(outbox_seq),0)+1 n FROM sync_operations WHERE workspace_id=?',[p.workspace_id]))!.n;
  const opId=id();
  await c.run('INSERT INTO sync_operations(op_id,workspace_id,project_id,target_revision_id,depends_on_asset_ids_json,kind,state,created_at,updated_at,outbox_seq,payload_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    [opId,p.workspace_id,p.project_id,p.head_revision_id,JSON.stringify(doc.assets.map(a=>a.assetId)),kind,'pending',time,time,seq,JSON.stringify(doc)]);
  return opId;
}
