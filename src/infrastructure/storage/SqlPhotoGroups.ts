import type {SqlDatabase} from './SqlDatabase';
import {validateId,validateName,validateUTC,requireInput} from '../../core/models/validation';
import {photoLightsToSnapshot,type PhotoLight} from '../../integration/PhotoLighting';
export interface PhotoLightGroup {id:string;name:string;createdAt:string;lights:PhotoLight[]}
export class SqlPhotoGroups {
  constructor(private db:SqlDatabase,private workspaceId:string,private id:()=>string,private now:()=>string,private changed:()=>void=()=>{}){}
  async list():Promise<PhotoLightGroup[]> {
    return this.db.read(async c=>(await c.all<{group_id:string;name:string;created_at:string;lights_json:string}>(
      'SELECT * FROM photo_light_groups WHERE workspace_id=? ORDER BY created_at DESC,group_id',[this.workspaceId]
    )).map(r=>({id:r.group_id,name:r.name,createdAt:r.created_at,lights:JSON.parse(r.lights_json)})));
  }
  async save(name:string,lights:readonly PhotoLight[],existing?:{id:string;createdAt:string}):Promise<PhotoLightGroup>{
    validateName(name);photoLightsToSnapshot(lights);
    const result:PhotoLightGroup={id:existing?.id??this.id(),name:name.trim(),createdAt:existing?.createdAt??this.now(),lights:JSON.parse(JSON.stringify(lights))};
    validateId(result.id);validateUTC(result.createdAt);
    await this.db.transaction(async c=>{
      const prior=await c.get<{workspace_id:string;name:string;lights_json:string}>('SELECT * FROM photo_light_groups WHERE group_id=?',[result.id]);
      if(prior){requireInput(prior.workspace_id===this.workspaceId&&prior.name===result.name&&prior.lights_json===JSON.stringify(result.lights),'group.immutable');return;}
      await c.run('INSERT INTO photo_light_groups VALUES(?,?,?,?,?)',[result.id,this.workspaceId,result.name,JSON.stringify(result.lights),result.createdAt]);
    });
    this.changed();return result;
  }
  async remove(id:string):Promise<void>{
    validateId(id);
    await this.db.transaction(async c=>{
      const result=await c.run('DELETE FROM photo_light_groups WHERE group_id=? AND workspace_id=?',[id,this.workspaceId]);
      requireInput(result.changes===1,'group.notFound');
    });
    this.changed();
  }
}
