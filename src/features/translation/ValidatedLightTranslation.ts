import type {LightTranslationService,LightSceneContextDTO,UIColourInputDTO} from './models/contracts';
import type {LightDraftDTO,LightIntentDTO,LightingSnapshotDTO,SceneReferenceDTO,TranslationResultDTO} from '../../core/models/lighting';
import type {PresetRevisionDTO} from '../preset/models/contracts';
import {BusinessError} from '../../core/models/errors';
import {requireInput,validateId,validateLightingSnapshot,validatePresetRevision,validateSceneReference,validateLightDrafts} from '../../core/models/validation';
const clone=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
function validateFailure<T>(result:TranslationResultDTO<T>):void{
  requireInput(result!==null&&typeof result==='object','translation.result');
  const allowed=result.status==='resolved'?['status','value']:result.status==='missingReference'?['status','missing']:['status','unsupported'];
  requireInput(Object.keys(result).every(k=>allowed.includes(k)),'translation.result');
  if(result.status==='resolved')return;
  if(result.status==='missingReference'){
    requireInput(Array.isArray(result.missing)&&result.missing.length>0&&result.missing.every(v=>['subject','scale','imageReference','worldMap'].includes(v)),'translation.missing');
  }else requireInput(result.status==='unsupportedCapability'&&Array.isArray(result.unsupported)&&result.unsupported.length>0&&result.unsupported.every(v=>typeof v==='string'&&v.length>0),'translation.unsupported');
}
function missing(reference:SceneReferenceDTO|null,space:'arWorld'|'imageUV',mapId?:string):TranslationResultDTO<never>|null{
  if(reference===null)return {status:'missingReference',missing:['subject','scale']};
  validateSceneReference(reference);
  requireInput(reference.space===space,'reference.space');
  if(reference.space==='arWorld'&&(!mapId||reference.mapId!==mapId))return {status:'missingReference',missing:['worldMap']};
  return null;
}
/** Boundary checks only. Geometry/color algorithms are injected by their assigned owner. */
export class ValidatedLightTranslation implements LightTranslationService{
  constructor(private readonly provider?:LightTranslationService){}
  get available():boolean{return !!this.provider;}
  private configured():LightTranslationService{
    if(!this.provider)throw new BusinessError('NOT_IMPLEMENTED','空间转换服务尚未接入，请先完成转换模块配置。');
    return this.provider;
  }
  extract(snapshot:LightingSnapshotDTO,reference:SceneReferenceDTO|null):TranslationResultDTO<readonly LightIntentDTO[]>{
    validateLightingSnapshot(snapshot);
    const space=snapshot.mapId?'arWorld':snapshot.lights[0]?.space??reference?.space??'imageUV';
    const failure=missing(reference,space,snapshot.mapId);if(failure)return failure;
    const result=this.configured().extract(clone(snapshot),clone(reference));
    validateFailure(result);

    if(result.status==='resolved')validatePresetRevision({presetId:'validation',presetRevisionId:'validation-revision',schemaVersion:1,createdAt:'2026-01-01T00:00:00.000Z',lightIntents:result.value});
    if(result.status==='resolved')requireInput(result.value.length===snapshot.lights.length,'translation.lightCount');
    return clone(result);
  }
  resolve(template:PresetRevisionDTO,context:LightSceneContextDTO):TranslationResultDTO<readonly LightDraftDTO[]>{
    validatePresetRevision(template);validateId(context.projectId,'projectId');
    requireInput(context.space==='arWorld'||context.space==='imageUV','scene.space');
    const caps=context.capabilities;
    requireInput(caps!==null&&typeof caps==='object'&&Number.isInteger(caps.maxLights)&&caps.maxLights>=0,'capabilities');
    requireInput(Array.isArray(caps.supportedSpaces)&&caps.supportedSpaces.every(s=>s==='arWorld'||s==='imageUV')&&
      Array.isArray(caps.supportedColorModes)&&caps.supportedColorModes.every(s=>s==='rgb'||s==='temperature')&&typeof caps.orientationSupported==='boolean','capabilities');
    const failure=missing(context.reference,context.space,context.mapId);if(failure)return failure;
    const unsupported:string[]=[];
    if(template.lightIntents.length>caps.maxLights)unsupported.push('maxLights');
    if(!caps.supportedSpaces.includes(context.space))unsupported.push('space');
    for(const intent of template.lightIntents)if(!caps.supportedColorModes.includes(intent.color.colorMode))unsupported.push('colorMode');
    if(unsupported.length)return {status:'unsupportedCapability',unsupported:[...new Set(unsupported)]};
    const result=this.configured().resolve(clone(template),clone(context));validateFailure(result);
    if(result.status!=='resolved')return clone(result);
    validateLightDrafts(result.value);
    requireInput(result.value.length===template.lightIntents.length,'translation.lightCount');
    requireInput(result.value.every(l=>l.space===context.space),'translation.output.space');
    const invalid:string[]=[];
    if(result.value.length>caps.maxLights)invalid.push('maxLights');
    for(const light of result.value){
      if(!caps.supportedColorModes.includes(light.colorMode))invalid.push('colorMode');
      if(!caps.orientationSupported&&light.pose.orientationQuat.some((v,i)=>Math.abs(v-(i===3?1:0))>1e-6))invalid.push('orientation');
      if(light.colorMode==='temperature'&&caps.temperatureRangeK){
        const [min,max]=caps.temperatureRangeK;
        requireInput(Number.isFinite(min)&&Number.isFinite(max)&&min>0&&max>=min,'temperatureRangeK');
        if(light.colorTemperatureK<min||light.colorTemperatureK>max)invalid.push('temperatureRangeK');
      }
    }
    return invalid.length?{status:'unsupportedCapability',unsupported:[...new Set(invalid)]}:clone(result);
  }
  translateColor(input:UIColourInputDTO,capabilities:LightSceneContextDTO['capabilities']){
    const result=this.configured().translateColor(clone(input),clone(capabilities));validateFailure(result);
    if(result.status==='resolved'){
      const color=result.value.input;
      const light={lightId:'color-validation',space:'imageUV',pose:{u:0.5,v:0.5,zPreview:0,orientationQuat:[0,0,0,1]},intensityScale:1,...color};
      validateLightDrafts([light]);
      requireInput(typeof result.value.inputTransformVersion==='string'&&result.value.inputTransformVersion.length>0,'inputTransformVersion');
      if(!capabilities.supportedColorModes.includes(color.colorMode))return {status:'unsupportedCapability' as const,unsupported:['colorMode']};
    }
    return clone(result);
  }
}
