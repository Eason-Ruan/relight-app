import type {CommunityRepository} from '../../features/community/models/contracts';
import type {PresetRepository} from '../../features/preset/models/contracts';
import type {CloudHttpClient} from './CloudHttpClient';
export class CloudCommunityRepository implements CommunityRepository{
  constructor(private readonly client:CloudHttpClient,private readonly personal:PresetRepository){}
  browse(query:string,cursor?:string){return this.client.browse(query,cursor);}
  fetchRevision(id:string){return this.client.fetchRevision(id);}
  async publish(id:string){
    const revision=await this.personal.getRevision(id),root=await this.personal.get(revision.presetId);
    return (await this.client.publish(root.name,revision)).publicationId;
  }
  async import(id:string,name?:string){
    const revision=await this.fetchRevision(id);return this.personal.importRevision(revision,{name});
  }
}
