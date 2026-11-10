/** Real SQLite/files; scripted conversion + synthetic native captures only. No spatial algorithm. */
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {LocalStore} from '../../infrastructure/storage/LocalStore';
import {nodeDatabase,NodeFiles,nodeId} from '../../infrastructure/storage/testing';
import {ProjectEditorSession} from '../../infrastructure/native/ProjectEditorSession';
import {nativeCaptureFixture,presetFixture} from './fixtures';
import type {LightTranslationService} from '../../features/translation/models/contracts';
import type {SceneReferenceDTO} from '../../core/models/lighting';
export async function runPresetExample(){
  const root=mkdtempSync(join(process.env.TEMP??tmpdir(),'relight-presets-')),path=join(root,'db.sqlite');
  const files=new NodeFiles(join(root,'files'));let connection=nodeDatabase(path);
  // Fixed outputs exercise the integration boundary, not extraction or spatial conversion math.
  const scripted:LightTranslationService={
    extract:()=>({status:'resolved',value:presetFixture().lightIntents}),
    resolve:()=>({status:'resolved',value:[{lightId:'light-ar',space:'arWorld',
      pose:{positionM:{x:5,y:0.8,z:-2},orientationQuat:[0,0,0,1]},
      colorMode:'rgb',colorInputRGB:[1,0.8,0.5],intensityScale:0.6}]}),
    translateColor:()=>({status:'unsupportedCapability',unsupported:['scripted-example-no-color-conversion']}),
  };
  const reader=async(mapId:string)=>({mapId,
    worldMap:await files.inspect({kind:'nativeArchive',mapId,part:'worldMap'}),
    preview:await files.inspect({kind:'nativeArchive',mapId,part:'reference'})});
  const ref=(mapId:string):SceneReferenceDTO=>({space:'arWorld',mapId,originM:{x:0,y:0,z:0},orientationQuat:[0,0,0,1],metersPerUnit:1});
  function capture(projectId:string,mapId:string){
    const c=nativeCaptureFixture(projectId).capture;c.mapId=mapId;
    c.mapAssetRefs={worldMapAssetId:'relight-map://'+mapId+'/world-map',mapPreviewAssetId:'relight-map://'+mapId+'/reference'};
    for(const part of ['worldMap','reference'] as const){const p=files.path({kind:'nativeArchive',mapId,part});mkdirSync(dirname(p),{recursive:true});writeFileSync(p,'synthetic '+part+' '+mapId);}
    return c;
  }
  try{
    const store=await LocalStore.open({db:connection.db,files,id:nodeId,translation:scripted});
    const workspaceId=store.workspace.workspaceId;
    const a=await store.projects.create({workspaceId,name:'现场 A（测试）',syncMode:'localOnly'});
    const b=await store.projects.create({workspaceId,name:'现场 B（测试）',syncMode:'localOnly'});
    const sa=new ProjectEditorSession(store,a.projectId,reader),sb=new ProjectEditorSession(store,b.projectId,reader);
    await sa.open();await sb.open();
    const ca=capture(a.projectId,'11111111-1111-4111-8111-111111111111');
    const aRevision=await sa.save(ca,3,7);
    const missing=await sa.saveAsPreset(null);
    const extracted=await sa.saveAsPreset(ref(ca.mapId),{name:'个人主光模板'});
    if(extracted.status!=='resolved')throw new Error('Scripted extraction failed');
    const template=extracted.value;
    const cb=capture(b.projectId,'22222222-2222-4222-8222-222222222222');
    const bBefore=await sb.save(cb,3,7);
    const prepared=await sb.preparePreset(template.presetRevisionId,ref(cb.mapId),{
      maxLights:1,supportedSpaces:['arWorld'],supportedColorModes:['rgb'],orientationSupported:false});
    if(prepared.status!=='resolved')throw new Error('Scripted resolution failed');
    const bHeadAfterPrepare=(await store.projects.get(b.projectId)).headRevisionId;
    const finalCapture=capture(b.projectId,'33333333-3333-4333-8333-333333333333');
    finalCapture.lights=prepared.value.map(l=>({...l,colorLinearRGB:l.colorInputRGB!,colorTransformVersion:'scripted-test',
      basePositionM:{x:5,y:0,z:-2},heightM:0.8}));
    const bSaved=await sb.save(finalCapture,3,7,template.presetRevisionId);
    const next=await store.presets.commitRevision(template.presetId,template.presetRevisionId,{
      schemaVersion:1,lightIntents:template.lightIntents.map(l=>({...l,intensityScale:0.9}))});
    // A foreign project's map cannot act as B's current map.
    let foreignMapError='';
    try{await store.presetApplications.prepare(template.presetRevisionId,{projectId:b.projectId,space:'arWorld',mapId:ca.mapId,
      reference:ref(ca.mapId),capabilities:{maxLights:1,supportedSpaces:['arWorld'],supportedColorModes:['rgb'],orientationSupported:false}});}
    catch(error){foreignMapError=(error as {code?:string}).code??'unknown';}
    await connection.db.close();connection=nodeDatabase(path);
    // Production default: reopened without a conversion provider.
    const reopened=await LocalStore.open({db:connection.db,files,id:nodeId});
    const opened=await new ProjectEditorSession(reopened,b.projectId,reader).open();
    const saved=await reopened.projects.getRevision(bSaved);
    const oldTemplate=await reopened.presets.getRevision(template.presetRevisionId);
    const head=(await reopened.presets.get(template.presetId)).headPresetRevisionId;
    let unconfiguredError='';
    try{await reopened.presets.saveFromLightingRevision(aRevision,ref(ca.mapId));}
    catch(error){unconfiguredError=(error as {code?:string}).code??'unknown';}
    return {mode:'real SQLite; scripted conversion and synthetic captures; no iPhone/geometry verification',
      missing:missing.status,bBefore,bHeadAfterPrepare,bSaved,openedRevision:opened.revisionId,
      sourcePresetRevisionId:saved.sourcePresetRevisionId,reopenedSource:opened.sourcePresetRevisionId,
      templateVersion:template.presetRevisionId,templateNewHead:head,expectedNewHead:next.presetRevisionId,
      historicalIntensity:oldTemplate.lightIntents[0].intensityScale,
      savedPosition:saved.lights[0].space==='arWorld'?saved.lights[0].pose.positionM:null,
      foreignMapError,unconfiguredError};
  }finally{await connection.db.close();rmSync(root,{recursive:true,force:true});}
}
