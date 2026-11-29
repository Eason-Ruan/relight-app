import {describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {LightDraft} from '../../modules/spatial-relight/src/types';
import {LocalStore} from '../infrastructure/storage/LocalStore';
import {nodeDatabase,NodeFiles,nodeId} from '../infrastructure/storage/testing';
import {validateLibrarySnapshot} from '../features/cloud/library';
import {LivePlanService,instantiateLivePlan,livePlanIntents} from './LivePlanService';

describe('portable live plans',()=>{
  it('keeps full lamp parameters and moves the arrangement with the new camera',()=>{
    const light:LightDraft={lightId:'light-1',space:'arWorld',pose:{positionM:{x:2,y:1,z:-3},orientationQuat:[0,0,0,1]},
      kind:'area',enabled:true,areaWidth:.7,areaHeight:.4,softness:.6,colorMode:'rgb',colorInputRGB:[1,.6,.3],intensityScale:1.4};
    const source={positionM:{x:1,y:0,z:0},orientationQuat:[0,0,0,1] as const};
    const intents=livePlanIntents([light],source,.65);
    const revision={presetId:'p',presetRevisionId:'v',schemaVersion:2,lightIntents:intents,createdAt:'2026-11-18T00:00:00.000Z'};
    const target={positionM:{x:10,y:2,z:5},orientationQuat:[0,0,0,1] as const};
    const applied=instantiateLivePlan(revision,target,()=> 'new-light');
    expect(applied).toMatchObject({ambientExposure:.65,lights:[{lightId:'new-light',kind:'area',areaWidth:.7,areaHeight:.4,softness:.6,
      pose:{positionM:{x:11,y:3,z:2}},colorInputRGB:[1,.6,.3],intensityScale:1.4}]});
  });
  it('rejects an empty live plan',()=>{
    expect(()=>livePlanIntents([],{positionM:{x:0,y:0,z:0},orientationQuat:[0,0,0,1]},.5)).toThrow('至少一盏灯');
  });
  it('rotates the arrangement with the camera in the new scene',()=>{
    const half=Math.SQRT1_2;
    const light:LightDraft={lightId:'lamp',space:'arWorld',pose:{positionM:{x:0,y:0,z:-1},orientationQuat:[0,0,0,1]},
      kind:'point',enabled:true,colorMode:'rgb',colorInputRGB:[1,1,1],intensityScale:1};
    const origin={positionM:{x:0,y:0,z:0},orientationQuat:[0,0,0,1] as const};
    const revision={presetId:'p',presetRevisionId:'v',schemaVersion:2,lightIntents:livePlanIntents([light],origin,.5),createdAt:'2026-11-18T00:00:00.000Z'};
    const turned={positionM:{x:5,y:0,z:4},orientationQuat:[0,half,0,half] as const};
    const restored=instantiateLivePlan(revision,turned,()=> 'new');
    expect(restored.lights[0].space).toBe('arWorld');
    if(restored.lights[0].space!=='arWorld')throw new Error('Expected spatial light');
    expect(restored.lights[0].pose.positionM.x).toBeCloseTo(4);
    expect(restored.lights[0].pose.positionM.z).toBeCloseTo(4);
    expect(restored.lights[0].pose.orientationQuat[1]).toBeCloseTo(half);
  });
  it('persists a portable plan without creating a project and includes it in a cloud backup',async()=>{
    const root=mkdtempSync(join(tmpdir(),'relight-live-plan-'));
    const connection=nodeDatabase(join(root,'local.sqlite'));
    try{
      const store=await LocalStore.open({db:connection.db,files:new NodeFiles(join(root,'files')),id:nodeId});
      const light:LightDraft={lightId:'light-1',space:'arWorld',pose:{positionM:{x:0,y:1,z:-1},orientationQuat:[0,0,0,1]},
        kind:'spot',enabled:true,coneAngleDeg:42,softness:.4,colorMode:'temperature',colorTemperatureK:5500,intensityScale:1.2};
      const pose={positionM:{x:0,y:0,z:0},orientationQuat:[0,0,0,1] as const};
      const saved=await new LivePlanService(store).save('跨场景主光',[light],pose,.7);
      expect(saved.schemaVersion).toBe(2);
      expect((await store.presets.getRevision(saved.presetRevisionId)).lightIntents[0]).toMatchObject({kind:'spot',coneAngleDeg:42});
      expect((await store.projects.list(store.workspace.workspaceId)).projects).toHaveLength(0);
      const backup=await store.library.snapshot();
      expect(()=>validateLibrarySnapshot(backup)).not.toThrow();
    }finally{await connection.db.close();rmSync(root,{recursive:true,force:true});}
  });
});
