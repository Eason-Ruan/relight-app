import type {CloudDocument,CloudMutation} from './models/contracts';
import {requireInput,validateId,validateName,validateUTC,validateLightingSnapshot,validateAsset,validateMap,validatePresetRevision} from '../../core/models/validation';
export const copy=<T>(v:T):T=>JSON.parse(JSON.stringify(v)) as T;
export function object(v:unknown,allowed:readonly string[],field:string):Record<string,unknown>{
  requireInput(v!==null&&typeof v==='object'&&!Array.isArray(v),field);
  requireInput(Object.keys(v).every(k=>allowed.includes(k)),field);return v as Record<string,unknown>;
}
/** Stable, credential/path-free wire content; used for immutable operation fingerprints. */
export function canonical(v:unknown):string{
  const visit=(x:unknown):unknown=>Array.isArray(x)?x.map(visit):x&&typeof x==='object'
    ?Object.fromEntries(Object.entries(x).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,visit(v)])):x;
  return JSON.stringify(visit(v));
}
export function validateCloudDocument(input:unknown):asserts input is CloudDocument{
  const d=object(input,['project','revisions','maps','presets','assets','deletedAt'],'document');
  const p=object(d.project,['projectId','workspaceId','name','headRevisionId','sourceAssetId','createdAt','updatedAt','syncMode'],'project');
  validateId(p.projectId);validateId(p.workspaceId);validateName(p.name);validateUTC(p.createdAt);validateUTC(p.updatedAt);
  requireInput(p.syncMode==='cloud','syncMode');
  if(d.deletedAt!==undefined)validateUTC(d.deletedAt);
  for(const k of ['revisions','maps','presets','assets'])requireInput(Array.isArray(d[k]),k);
  const doc=input as CloudDocument;
  requireInput(doc.revisions.length<=1000&&doc.maps.length<=1000&&doc.presets.length<=1000&&doc.assets.length<=3000,'document.limit');
  const unique=(values:readonly string[],field:string)=>requireInput(new Set(values).size===values.length,field);
  doc.assets.forEach(a=>{validateAsset(a);requireInput(a.workspaceId===p.workspaceId,'asset.workspaceId');requireInput(a.kind!=='modelWeights','asset.kind');});
  unique(doc.assets.map(a=>a.assetId),'assets.duplicate');
  const assets=new Map(doc.assets.map(a=>[a.assetId,a]));
  if(p.sourceAssetId!==undefined){validateId(p.sourceAssetId);requireInput(['image','video'].includes(assets.get(p.sourceAssetId)?.kind??''),'sourceAssetId');}
  doc.maps.forEach(m=>{
    validateMap(m);requireInput(m.projectId===p.projectId,'map.projectId');
    requireInput(assets.get(m.worldMapAssetId)?.kind==='worldMap','worldMapAssetId');
    if(m.mapPreviewAssetId)requireInput(assets.get(m.mapPreviewAssetId)?.kind==='mapPreview','mapPreviewAssetId');
  });
  unique(doc.maps.map(m=>m.mapId),'maps.duplicate');const maps=new Map(doc.maps.map(m=>[m.mapId,m]));
  doc.presets.forEach(validatePresetRevision);unique(doc.presets.map(r=>r.presetRevisionId),'presets.duplicate');
  const presets=new Set(doc.presets.map(r=>r.presetRevisionId));
  const revisions=new Map(doc.revisions.map(r=>[r.revisionId,r]));unique(doc.revisions.map(r=>r.revisionId),'revisions.duplicate');
  for(const r of doc.revisions){
    object(r,['revisionId','projectId','parentRevisionId','sourcePresetRevisionId','mapId','schemaVersion','createdAt','lights','ambientExposure','templatePlacements'],'revision');
    validateId(r.revisionId);validateUTC(r.createdAt);requireInput(r.projectId===p.projectId,'revision.projectId');
    if(r.parentRevisionId){validateId(r.parentRevisionId);requireInput(revisions.has(r.parentRevisionId),'parentRevisionId');}
    if(r.sourcePresetRevisionId)requireInput(presets.has(r.sourcePresetRevisionId),'sourcePresetRevisionId');
    const m=r.mapId?maps.get(r.mapId):undefined;if(r.mapId)requireInput(m,'revision.mapId');
    validateLightingSnapshot({schemaVersion:r.schemaVersion,lights:r.lights,ambientExposure:r.ambientExposure,templatePlacements:r.templatePlacements,...(m?{mapId:m.mapId,mapAssetRefs:{worldMapAssetId:m.worldMapAssetId,...(m.mapPreviewAssetId?{mapPreviewAssetId:m.mapPreviewAssetId}:{})}}:{})});
    for(const placement of r.templatePlacements??[])requireInput(presets.has(placement.presetRevisionId),'templatePlacement.presetRevisionId');
    if(r.lights.some(l=>l.space==='imageUV'))requireInput(assets.get(p.sourceAssetId as string)?.kind==='image','sourceAssetId');
    const seen=new Set<string>();let cursor:typeof r|undefined=r;
    while(cursor){requireInput(!seen.has(cursor.revisionId),'revision.cycle');seen.add(cursor.revisionId);cursor=cursor.parentRevisionId?revisions.get(cursor.parentRevisionId):undefined;}
  }
  if(p.headRevisionId!==undefined){validateId(p.headRevisionId);requireInput(revisions.has(p.headRevisionId),'headRevisionId');}
}
export function validateCloudMutation(input:unknown):asserts input is CloudMutation{
  const m=object(input,['opId','projectId','targetRevisionId','baseRemoteVersion','kind','document'],'mutation');
  validateId(m.opId);validateId(m.projectId);
  if(m.baseRemoteVersion!==null)validateId(m.baseRemoteVersion,'baseRemoteVersion');
  requireInput(m.kind==='upsert'||m.kind==='delete','kind');validateCloudDocument(m.document);
  const d=m.document as CloudDocument;requireInput(m.projectId===d.project.projectId,'projectId');
  requireInput(m.targetRevisionId===d.project.headRevisionId,'targetRevisionId');
  requireInput((m.kind==='delete')===(d.deletedAt!==undefined),'deletedAt');
}
