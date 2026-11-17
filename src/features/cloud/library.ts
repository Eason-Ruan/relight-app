import type {PresetRevisionDTO} from '../preset/models/contracts';
import type {PhotoLightGroup} from '../../infrastructure/storage/SqlPhotoGroups';
import {validatePhotoLightGroup} from '../../integration/PhotoLighting';
import {requireInput,validateId,validateName,validateUTC,validatePresetRevision} from '../../core/models/validation';
import {object} from './validation';
export interface LibrarySnapshot{
 schemaVersion:1;workspaceId:string;favorites:string[];photoGroups:PhotoLightGroup[];
 presets:{presetId:string;name:string;headPresetRevisionId:string;revisions:PresetRevisionDTO[]}[];
}
export interface LibraryBackupSummary{backupId:string;createdAt:string}
export function validateLibrarySnapshot(input:unknown):asserts input is LibrarySnapshot{
 const d=object(input,['schemaVersion','workspaceId','favorites','photoGroups','presets'],'library');
 requireInput(d.schemaVersion===1,'library.schemaVersion');validateId(d.workspaceId);
 for(const k of ['favorites','photoGroups','presets'])requireInput(Array.isArray(d[k])&&(d[k] as unknown[]).length<=1000,k);
 const s=input as LibrarySnapshot;const ids=new Set<string>();
 for(const id of s.favorites)validateId(id);
 for(const g of s.photoGroups){
   object(g,['id','name','createdAt','lights'],'photoGroup');validateId(g.id);validateName(g.name);validateUTC(g.createdAt);
   requireInput(!ids.has(g.id),'photoGroup.duplicate');ids.add(g.id);
   requireInput(Array.isArray(g.lights)&&g.lights.length>=0,'photoGroup.lights');
   for(const l of g.lights)object(l,['id','kind','u','v','zPreview','intensity','rgb','areaSize','softness','enabled','areaWidth','areaHeight','coneAngleDeg','orientationQuat','colorTemperatureK','aimTarget'],'photoLight');
   validatePhotoLightGroup(g.lights);
 }
 const versions=new Set<string>();
 for(const p of s.presets){
   object(p,['presetId','name','headPresetRevisionId','revisions'],'library.preset');validateId(p.presetId);validateName(p.name);
   requireInput(!ids.has(p.presetId),'preset.duplicate');ids.add(p.presetId);
   requireInput(Array.isArray(p.revisions)&&p.revisions.length>0&&p.revisions.length<=1000,'preset.revisions');
   for(const r of p.revisions){validatePresetRevision(r);requireInput(r.presetId===p.presetId&&!versions.has(r.presetRevisionId),'preset.revision');versions.add(r.presetRevisionId);}
   requireInput(p.revisions.some(r=>r.presetRevisionId===p.headPresetRevisionId),'preset.head');
 }
}
