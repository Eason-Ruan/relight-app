import type {LightSnapshotDTO} from '../core/models/lighting';
import {validateLightingSnapshot,requireInput} from '../core/models/validation';
export interface PhotoLight {
  id:string;kind:'area'|'point'|'spot';u:number;v:number;zPreview:number;intensity:number;
  rgb:readonly[number,number,number];areaSize?:number;softness?:number;
}
function linear(value:number){return value<=0.04045?value/12.92:Math.pow((value+0.055)/1.055,2.4);}
function display(value:number){return value<=0.0031308?value*12.92:1.055*Math.pow(value,1/2.4)-0.055;}
export function photoLightsToSnapshot(lights:readonly PhotoLight[]) {
  requireInput(Array.isArray(lights)&&lights.length<=128,'photoLights');
  for(const light of lights)requireInput(light&&Array.isArray(light.rgb)&&light.rgb.length===3&&light.rgb.every((v:unknown)=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1),'photo.rgb');
  const snapshot={schemaVersion:1,lights:lights.map(light=>({
    lightId:light.id,space:'imageUV' as const,
    pose:{u:light.u,v:light.v,zPreview:light.zPreview,orientationQuat:[0,0,0,1] as const},
    colorMode:'rgb' as const,colorInputRGB:light.rgb.map(linear) as unknown as readonly[number,number,number],
    colorLinearRGB:light.rgb.map(linear) as unknown as readonly[number,number,number],
    colorTransformVersion:'srgb-ui-to-linear-v1',intensityScale:light.intensity,
    photoAppearance:{kind:light.kind,...(light.areaSize!==undefined?{areaSize:light.areaSize}:{}),...(light.softness!==undefined?{softness:light.softness}:{})},
  }))};
  validateLightingSnapshot(snapshot);return snapshot;
}
export function photoLightsFromSnapshot(lights:readonly LightSnapshotDTO[]):PhotoLight[]{
  return lights.filter(light=>light.space==='imageUV').map(light=>{
    if(light.space!=='imageUV')throw new Error('Expected imageUV');
    // The older frontend stored display RGB under linear-srgb-v1. Preserve its visible colors.
    const rgb=light.colorTransformVersion==='srgb-ui-to-linear-v1'
      ?light.colorLinearRGB.map(display) as unknown as PhotoLight['rgb']:light.colorLinearRGB;
    return {id:light.lightId,kind:light.photoAppearance?.kind??(/(?:^|-)point(?:-|$)/.test(light.lightId)?'point':/(?:^|-)spot(?:-|$)/.test(light.lightId)?'spot':'area'),
      u:light.pose.u,v:light.pose.v,zPreview:light.pose.zPreview,intensity:light.intensityScale,rgb,
      ...(light.photoAppearance??{}),
    };
  });
}
