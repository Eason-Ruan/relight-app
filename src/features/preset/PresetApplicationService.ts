import type {PresetRepository} from './models/contracts';
import type {ProjectRepository} from '../project/models/contracts';
import type {LightTranslationService,LightSceneContextDTO} from '../translation/models/contracts';
import type {LightDraftDTO,TranslationResultDTO} from '../../core/models/lighting';
import {requireInput,validateId} from '../../core/models/validation';
export interface PresetApplicationDTO{
  projectId:string;presetRevisionId:string;expectedHead:string|null;lights:readonly LightDraftDTO[];
}
/** Fetch/resolve only. It never applies native state, changes project head or saves a version. */
export class PresetApplicationService{
  constructor(private readonly projects:ProjectRepository,private readonly presets:PresetRepository,private readonly translation:LightTranslationService){}
  async prepare(presetRevisionId:string,scene:LightSceneContextDTO):Promise<TranslationResultDTO<PresetApplicationDTO>>{
    validateId(presetRevisionId);validateId(scene.projectId);
    const context=JSON.parse(JSON.stringify(scene)) as LightSceneContextDTO;
    const project=await this.projects.get(context.projectId);
    if(context.space==='arWorld'&&context.mapId){
      const map=await this.projects.getMap(context.mapId);requireInput(map.projectId===context.projectId,'scene.mapId');
    }
    const template=await this.presets.getRevision(presetRevisionId);
    const result=this.translation.resolve(template,context);
    if(result.status!=='resolved')return result;
    return {status:'resolved',value:{projectId:context.projectId,presetRevisionId,expectedHead:project.headRevisionId??null,lights:result.value}};
  }
}
