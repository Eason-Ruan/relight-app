import type {SqlDatabase} from './SqlDatabase';
import {validateLibrarySnapshot,type LibrarySnapshot} from '../../features/cloud/library';
import {canonical} from '../../features/cloud/validation';
import {validateId,requireInput} from '../../core/models/validation';
export class SqlLibrary{
 constructor(private db:SqlDatabase,private workspaceId:string,private id:()=>string,private now:()=>string,private changed:()=>void){}
 async favorites():Promise<string[]>{return this.db.read(async c=>JSON.parse((await c.get<{favorites_json:string}>('SELECT favorites_json FROM workspace_preferences WHERE workspace_id=?',[this.workspaceId]))?.favorites_json??'[]'));}
 async setFavorites(ids:readonly string[],onlyIfMissing=false){
   requireInput(Array.isArray(ids)&&ids.length<=1000,'favorites');ids.forEach(id=>validateId(id));
   await this.db.transaction(c=>c.run('INSERT INTO workspace_preferences VALUES(?,?) ON CONFLICT(workspace_id) DO '+(onlyIfMissing?'NOTHING':'UPDATE SET favorites_json=excluded.favorites_json'),[this.workspaceId,JSON.stringify([...new Set(ids)])]));
   this.changed();
 }
 async snapshot():Promise<LibrarySnapshot>{
   const s=await this.db.read(async c=>{
     const photoGroups=(await c.all<{group_id:string;name:string;lights_json:string;created_at:string}>('SELECT * FROM photo_light_groups WHERE workspace_id=? ORDER BY group_id',[this.workspaceId])).map(g=>({id:g.group_id,name:g.name,createdAt:g.created_at,lights:JSON.parse(g.lights_json)}));
     const roots=await c.all<{preset_id:string;name:string;head_preset_revision_id:string}>('SELECT * FROM presets WHERE workspace_id=? AND deleted_at IS NULL AND head_preset_revision_id IS NOT NULL ORDER BY preset_id',[this.workspaceId]);
     const presets=[];
     for(const p of roots){
       const rows=await c.all<{preset_revision_id:string;schema_version:number;light_intents_json:string;cylinder_template_json:string|null;created_at:string}>('SELECT * FROM preset_revisions WHERE preset_id=? AND workspace_id=? ORDER BY created_at,preset_revision_id',[p.preset_id,this.workspaceId]);
       presets.push({presetId:p.preset_id,name:p.name,headPresetRevisionId:p.head_preset_revision_id,revisions:rows.map(r=>({presetId:p.preset_id,presetRevisionId:r.preset_revision_id,schemaVersion:r.schema_version,lightIntents:JSON.parse(r.light_intents_json),...(r.cylinder_template_json?{cylinderTemplate:JSON.parse(r.cylinder_template_json)}:{}),createdAt:r.created_at}))});
     }
     const favorites=JSON.parse((await c.get<{favorites_json:string}>('SELECT favorites_json FROM workspace_preferences WHERE workspace_id=?',[this.workspaceId]))?.favorites_json??'[]');
     return {schemaVersion:1 as const,workspaceId:this.workspaceId,favorites,photoGroups,presets};
   });validateLibrarySnapshot(s);return s;
 }
 /** Import a backup as new personal items, retain existing items/history, dedupe retries by backup ID. */
 async restore(backupId:string,input:LibrarySnapshot){
   validateId(backupId);validateLibrarySnapshot(input);requireInput(input.workspaceId===this.workspaceId,'library.workspace');
   const s=JSON.parse(JSON.stringify(input)) as LibrarySnapshot;
   const result=await this.db.transaction(async c=>{
     if(await c.get('SELECT 1 FROM library_restores WHERE workspace_id=? AND backup_id=?',[this.workspaceId,backupId]))return {imported:0,alreadyImported:true};
     const ids=new Map<string,string>(),time=this.now();
     for(const g of s.photoGroups){const id=this.id();ids.set(g.id,id);await c.run('INSERT INTO photo_light_groups VALUES(?,?,?,?,?)',[id,this.workspaceId,g.name,JSON.stringify(g.lights),g.createdAt]);}
     for(const p of s.presets){
       const id=this.id();ids.set(p.presetId,id);let head='';
       await c.run('INSERT INTO presets(preset_id,workspace_id,name,created_at,updated_at) VALUES(?,?,?,?,?)',[id,this.workspaceId,p.name,time,time]);
       for(const r of p.revisions){const rid=this.id();if(r.presetRevisionId===p.headPresetRevisionId)head=rid;
         await c.run('INSERT INTO preset_revisions(preset_revision_id,workspace_id,preset_id,schema_version,light_intents_json,cylinder_template_json,created_at) VALUES(?,?,?,?,?,?,?)',[rid,this.workspaceId,id,r.schemaVersion,JSON.stringify(r.lightIntents),r.cylinderTemplate?JSON.stringify(r.cylinderTemplate):null,r.createdAt]);
       }
       await c.run('UPDATE presets SET head_preset_revision_id=? WHERE preset_id=?',[head,id]);
     }
     const old=JSON.parse((await c.get<{favorites_json:string}>('SELECT favorites_json FROM workspace_preferences WHERE workspace_id=?',[this.workspaceId]))?.favorites_json??'[]') as string[];
     const favorites=[...new Set([...old,...s.favorites.map(id=>ids.get(id)??id)])];
     requireInput(favorites.length<=1000,'favorites.limit');
     await c.run('INSERT INTO workspace_preferences VALUES(?,?) ON CONFLICT(workspace_id) DO UPDATE SET favorites_json=excluded.favorites_json',[this.workspaceId,JSON.stringify(favorites)]);
     await c.run('INSERT INTO library_restores VALUES(?,?,?)',[this.workspaceId,backupId,time]);
     return {imported:s.photoGroups.length+s.presets.length,alreadyImported:false};
   });this.changed();return result;
 }
 /** Pull a cloud backup by its original IDs. Existing local edits keep precedence. */
 async mergeCloudBackup(backupId:string,input:LibrarySnapshot,replaceFavorites:boolean){
   validateId(backupId);validateLibrarySnapshot(input);requireInput(input.workspaceId===this.workspaceId,'library.workspace');
   const s=JSON.parse(JSON.stringify(input)) as LibrarySnapshot;
   const result=await this.db.transaction(async c=>{
     const alreadyImported=!!await c.get('SELECT 1 FROM library_restores WHERE workspace_id=? AND backup_id=?',[this.workspaceId,backupId]);
     const mayReplace=replaceFavorites&&!alreadyImported;
     const favoritesWrite=await c.run(
       'INSERT INTO workspace_preferences VALUES(?,?) ON CONFLICT(workspace_id) DO '+
         (mayReplace?'UPDATE SET favorites_json=excluded.favorites_json':'NOTHING'),
       [this.workspaceId,JSON.stringify(s.favorites)],
     );
     if(alreadyImported)return {imported:0,alreadyImported:true,favoritesRestored:favoritesWrite.changes>0};
     let imported=0;
     for(const g of s.photoGroups){
       const prior=await c.get<{workspace_id:string}>('SELECT workspace_id FROM photo_light_groups WHERE group_id=?',[g.id]);
       if(prior){requireInput(prior.workspace_id===this.workspaceId,'group.workspace');continue;}
       await c.run('INSERT INTO photo_light_groups VALUES(?,?,?,?,?)',[g.id,this.workspaceId,g.name,JSON.stringify(g.lights),g.createdAt]);imported++;
     }
     for(const p of s.presets){
       const prior=await c.get<{workspace_id:string;head_preset_revision_id:string|null;deleted_at:string|null}>('SELECT workspace_id,head_preset_revision_id,deleted_at FROM presets WHERE preset_id=?',[p.presetId]);
       if(prior)requireInput(prior.workspace_id===this.workspaceId,'preset.workspace');
       if(prior?.deleted_at)continue;
       const createdAt=p.revisions[0].createdAt;
       if(!prior)await c.run('INSERT INTO presets(preset_id,workspace_id,name,created_at,updated_at) VALUES(?,?,?,?,?)',[p.presetId,this.workspaceId,p.name,createdAt,createdAt]);
       for(const r of p.revisions){
         const existing=await c.get<{preset_id:string;workspace_id:string;schema_version:number;light_intents_json:string;cylinder_template_json:string|null;created_at:string}>('SELECT * FROM preset_revisions WHERE preset_revision_id=?',[r.presetRevisionId]);
         if(existing){
           requireInput(existing.workspace_id===this.workspaceId && existing.preset_id===p.presetId &&
             existing.schema_version===r.schemaVersion && existing.created_at===r.createdAt &&
             canonical(JSON.parse(existing.light_intents_json))===canonical(r.lightIntents) &&
             canonical(JSON.parse(existing.cylinder_template_json??'null'))===canonical(r.cylinderTemplate??null),'preset.immutable');
           continue;
         }
         await c.run('INSERT INTO preset_revisions(preset_revision_id,workspace_id,preset_id,schema_version,light_intents_json,cylinder_template_json,created_at) VALUES(?,?,?,?,?,?,?)',[r.presetRevisionId,this.workspaceId,p.presetId,r.schemaVersion,JSON.stringify(r.lightIntents),r.cylinderTemplate?JSON.stringify(r.cylinderTemplate):null,r.createdAt]);
       }
       if(!prior?.head_preset_revision_id){
         await c.run('UPDATE presets SET name=?,head_preset_revision_id=?,updated_at=? WHERE preset_id=?',[p.name,p.headPresetRevisionId,this.now(),p.presetId]);
         imported++;
       }
     }
     await c.run('INSERT INTO library_restores VALUES(?,?,?)',[this.workspaceId,backupId,this.now()]);
     return {imported,alreadyImported:false,favoritesRestored:favoritesWrite.changes>0};
   });
   if(!result.alreadyImported||result.favoritesRestored)this.changed();
   return {imported:result.imported,alreadyImported:result.alreadyImported};
 }
}
