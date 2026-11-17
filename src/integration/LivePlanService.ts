import type {LightDraft, Quaternion, Vec3} from '../../modules/spatial-relight/src/types';
import type {LightIntentDTO} from '../core/models/lighting';
import {isLiveCameraPlan,type PresetRevisionInputDTO,type PresetRevisionDTO} from '../features/preset/models/contracts';
import type {LocalStore} from '../infrastructure/storage/LocalStore';

export interface LiveCameraPose {positionM:Vec3;orientationQuat:Quaternion}
const sub=(a:Vec3,b:Vec3):Vec3=>({x:a.x-b.x,y:a.y-b.y,z:a.z-b.z});
const add=(a:Vec3,b:Vec3):Vec3=>({x:a.x+b.x,y:a.y+b.y,z:a.z+b.z});
const inverse=(q:Quaternion):Quaternion=>[-q[0],-q[1],-q[2],q[3]];
function multiply(a:Quaternion,b:Quaternion):Quaternion{
  const [x,y,z,w]=a,[u,v,t,s]=b;
  return [w*u+x*s+y*t-z*v,w*v-x*t+y*s+z*u,w*t+x*v-y*u+z*s,w*s-x*u-y*v-z*t];
}
function rotate(q:Quaternion,p:Vec3):Vec3{
  const r=multiply(multiply(q,[p.x,p.y,p.z,0]),inverse(q));
  return {x:r[0],y:r[1],z:r[2]};
}
/** Camera-relative metres make a live setup reusable without a private ARWorldMap. */
export function livePlanIntents(lights:readonly LightDraft[],pose:LiveCameraPose,ambientExposure:number):LightIntentDTO[]{
  if(!lights.length)throw new Error('请先添加至少一盏灯。');
  return lights.map(light=>{
    if(light.space!=='arWorld')throw new Error('实时方案只能保存空间灯位。');
    const relative=rotate(inverse(pose.orientationQuat),sub(light.pose.positionM,pose.positionM));
    const distance=Math.hypot(relative.x,relative.y,relative.z);
    const direction=distance>0.0001?{x:relative.x/distance,y:relative.y/distance,z:relative.z/distance}:{x:0,y:0,z:-1};
    return {lightId:light.lightId,directionRelative:direction,distanceScale:Math.max(distance,0.001),
      orientationQuat:light.pose.orientationQuat,
      color:light.colorMode==='temperature'?{colorMode:'temperature',colorTemperatureK:light.colorTemperatureK!}:{colorMode:'rgb',colorInputRGB:light.colorInputRGB!},
      intensityScale:light.intensityScale,cameraPositionM:relative,
      cameraOrientationQuat:multiply(inverse(pose.orientationQuat),light.pose.orientationQuat),
      kind:light.kind??'point',enabled:light.enabled!==false,ambientExposure,
      ...(light.kind==='area'?{areaWidth:light.areaWidth,areaHeight:light.areaHeight,softness:light.softness}:{}),
      ...(light.kind==='spot'?{coneAngleDeg:light.coneAngleDeg,softness:light.softness}:{}),
    };
  });
}
export function instantiateLivePlan(revision:PresetRevisionInputDTO,pose:LiveCameraPose,id:()=>string):{lights:LightDraft[];ambientExposure:number}{
  if(!isLiveCameraPlan(revision))throw new Error('这个方案不能用于实时相机。');
  return {ambientExposure:revision.lightIntents[0].ambientExposure??.5,
    lights:revision.lightIntents.map(intent=>{
      if(!intent.cameraPositionM||!intent.cameraOrientationQuat)throw new Error('方案缺少空间灯位。');
      const color=intent.color.colorMode==='temperature'?{colorMode:'temperature' as const,colorTemperatureK:intent.color.colorTemperatureK!}:{colorMode:'rgb' as const,colorInputRGB:intent.color.colorInputRGB!};
      const shape=intent.kind==='area'?{kind:'area' as const,areaWidth:intent.areaWidth!,areaHeight:intent.areaHeight!,softness:intent.softness!}:
        intent.kind==='spot'?{kind:'spot' as const,coneAngleDeg:intent.coneAngleDeg!,softness:intent.softness!}:{kind:'point' as const};
      return {lightId:id(),space:'arWorld' as const,pose:{positionM:add(pose.positionM,rotate(pose.orientationQuat,intent.cameraPositionM)),orientationQuat:multiply(pose.orientationQuat,intent.cameraOrientationQuat)},
        enabled:intent.enabled,intensityScale:intent.intensityScale,...color,...shape};
    })};
}
export class LivePlanService{
  constructor(private readonly store:LocalStore){}
  async save(name:string,lights:readonly LightDraft[],pose:LiveCameraPose,ambientExposure:number):Promise<PresetRevisionDTO>{
    const intents=livePlanIntents(lights,pose,ambientExposure);
    return this.store.presets.importRevision({presetId:'live-plan-source',presetRevisionId:'live-plan-source-revision',schemaVersion:2,lightIntents:intents,createdAt:new Date().toISOString()},{name});
  }
}
