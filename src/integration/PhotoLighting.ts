import type {LightSnapshotDTO,Quaternion,Vector3DTO} from '../core/models/lighting';
import {validateLightingSnapshot,requireInput} from '../core/models/validation';
import {legacyPhotoKind} from '../core/models/migration';
export interface PhotoLight {
  id:string;kind:'area'|'point'|'spot';u:number;v:number;zPreview:number;intensity:number;
  rgb:readonly[number,number,number];areaSize?:number;enabled?:boolean;areaWidth?:number;areaHeight?:number;
  softness?:number;coneAngleDeg?:number;orientationQuat?:Quaternion;colorTemperatureK?:number;aimTarget?:Vector3DTO;
}
function linear(value:number){return value<=0.04045?value/12.92:Math.pow((value+0.055)/1.055,2.4);}
function display(value:number){return value<=0.0031308?value*12.92:1.055*Math.pow(value,1/2.4)-0.055;}
/** Shared deterministic black-body display approximation, converted to linear sRGB. */
function temperatureRGB(k:number):readonly[number,number,number]{
  const t=k/100,clamp=(v:number)=>Math.max(0,Math.min(255,v))/255;
  return [t<=66?1:clamp(329.698727446*Math.pow(t-60,-.1332047592)),clamp(t<=66?99.4708025861*Math.log(t)-161.1195681661:288.1221695283*Math.pow(t-60,-.0755148492)),t>=66?1:t<=19?0:clamp(138.5177312231*Math.log(t-10)-305.0447927307)].map(linear) as unknown as readonly[number,number,number];
}
export function photoLightsToSnapshot(lights:readonly PhotoLight[]) {
  requireInput(Array.isArray(lights)&&lights.length<=128,'photoLights');
  for(const light of lights)requireInput(light&&Array.isArray(light.rgb)&&light.rgb.length===3&&light.rgb.every((v:unknown)=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1),'photo.rgb');
  const snapshot={schemaVersion:2,lights:lights.map(light=>({
    lightId:light.id,space:'imageUV' as const,kind:light.kind,enabled:light.enabled??true,
    ...(light.kind==='area'?{areaWidth:light.areaWidth??(light.areaSize === undefined ? .3 : Math.max(.02,light.areaSize)),areaHeight:light.areaHeight??(light.areaSize === undefined ? .2 : Math.max(.02,light.areaSize)),softness:light.softness??.5}:{}),
    ...(light.kind==='spot'?{coneAngleDeg:light.coneAngleDeg??45,softness:light.softness??.5}:{}),
    ...(light.aimTarget?{aimTarget:{...light.aimTarget}}:{}),
    pose:{u:light.u,v:light.v,zPreview:light.zPreview,orientationQuat:light.orientationQuat??[0,0,0,1] as const},
    ...(light.colorTemperatureK===undefined?{colorMode:'rgb' as const,colorInputRGB:light.rgb.map(linear) as unknown as readonly[number,number,number]}:{colorMode:'temperature' as const,colorTemperatureK:light.colorTemperatureK}),
    colorLinearRGB:light.colorTemperatureK===undefined?light.rgb.map(linear) as unknown as readonly[number,number,number]:temperatureRGB(light.colorTemperatureK),
    colorTransformVersion:'srgb-ui-to-linear-v1',intensityScale:light.intensity,
    // Retain old group metadata so areaSize and historical appearance remain reversible.
    photoAppearance:{kind:light.kind,...(light.areaSize!==undefined?{areaSize:light.areaSize}:{}),...(light.softness!==undefined?{softness:light.softness}:{})},
  }))};
  validateLightingSnapshot(snapshot);return snapshot;
}
export function photoLightsFromSnapshot(lights:readonly LightSnapshotDTO[]):PhotoLight[]{
  return lights.filter(light=>light.space==='imageUV').map(light=>{
    if(light.space!=='imageUV')throw new Error('Expected imageUV');
    const rgb=(light.kind!==undefined || light.colorTransformVersion==='srgb-ui-to-linear-v1')
      ?light.colorLinearRGB.map(display) as unknown as PhotoLight['rgb']:light.colorLinearRGB;
    return {id:light.lightId,
      ...(light.aimTarget?{aimTarget:{...light.aimTarget}}:{}),
      u:light.pose.u,v:light.pose.v,zPreview:light.pose.zPreview,intensity:light.intensityScale,rgb,
      ...(light.photoAppearance??{}),kind:light.kind??legacyPhotoKind(light),enabled:light.enabled??true,orientationQuat:light.pose.orientationQuat,
      ...(light.areaWidth===undefined?{}:{areaWidth:light.areaWidth}),...(light.areaHeight===undefined?{}:{areaHeight:light.areaHeight}),
      ...(light.softness===undefined?{}:{softness:light.softness}),...(light.coneAngleDeg===undefined?{}:{coneAngleDeg:light.coneAngleDeg}),
      ...(light.colorMode==='temperature'?{colorTemperatureK:light.colorTemperatureK}:{}),
    };
  });
}
/** Never truncate legacy groups: selection is explicit before preview/save. */
export function photoLightsForEditing(lights:readonly PhotoLight[]){
  return {lights:lights.map(light=>({...light,enabled:light.enabled??true})),requiresEnabledSelection:lights.filter(light=>light.enabled!==false).length>8};
}
/** Read validation for old groups must allow >8 enabled lights without silently disabling any. */
export function validatePhotoLightGroup(lights:readonly PhotoLight[]):void {
  requireInput(Array.isArray(lights)&&lights.length<=128,'photoLights');
  if(lights.some(light=>light.enabled!==undefined||light.areaWidth!==undefined||light.areaHeight!==undefined||light.coneAngleDeg!==undefined||light.colorTemperatureK!==undefined||light.orientationQuat!==undefined||light.aimTarget!==undefined)) {
    for(const light of lights)requireInput(light.enabled===undefined||typeof light.enabled==='boolean','enabled');
    photoLightsToSnapshot(lights.map(light=>({...light,enabled:false})));return;
  }
  // Validate legacy appearance/ranges using the previous snapshot rules.
  const snapshot={schemaVersion:1,lights:lights.map(light=>({lightId:light.id,space:'imageUV',pose:{u:light.u,v:light.v,zPreview:light.zPreview,orientationQuat:[0,0,0,1]},colorMode:'rgb',colorInputRGB:light.rgb,colorLinearRGB:light.rgb,colorTransformVersion:'linear-srgb-v1',intensityScale:light.intensity,photoAppearance:{kind:light.kind,...(light.areaSize===undefined?{}:{areaSize:light.areaSize}),...(light.softness===undefined?{}:{softness:light.softness})}}))};
  validateLightingSnapshot(snapshot);
}
