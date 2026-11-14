import {describe,expect,it,vi} from 'vitest';
import {ValidatedLightTranslation} from './ValidatedLightTranslation';
import type {LightTranslationService,LightSceneContextDTO} from './models/contracts';
import type {SceneReferenceDTO,LightDraftDTO} from '../../core/models/lighting';
import {imageSnapshotFixture,presetFixture} from '../../dev/business/fixtures';
const ref:SceneReferenceDTO={space:'imageUV',originUV:{u:0.5,v:0.5},orientationQuat:[0,0,0,1],uvPerUnit:0.1,zPreviewPerUnit:1};
const scene:LightSceneContextDTO={projectId:'scene-b',space:'imageUV',reference:ref,capabilities:{maxLights:1,supportedSpaces:['imageUV'],supportedColorModes:['rgb'],orientationSupported:false}};
// Scripted translator for boundary tests only. It does not compute spatial coordinates.
function provider():LightTranslationService{
  return {extract:()=>({status:'resolved',value:presetFixture().lightIntents}),
    resolve:()=>({status:'resolved',value:imageSnapshotFixture().lights.map(({colorLinearRGB:_,colorTransformVersion:__,...light})=>light)}),
    translateColor:()=>({status:'resolved',value:{input:{colorMode:'rgb',colorInputRGB:[1,0.8,0.5]},inputTransformVersion:'scripted-test'}})};
}
describe('translation owner boundary; no built-in spatial algorithm',()=>{
  it('returns missingReference without calling the owner or inventing a reference',()=>{
    const p=provider(),extract=vi.fn(p.extract),resolve=vi.fn(p.resolve),gate=new ValidatedLightTranslation({...p,extract,resolve});
    expect(gate.extract(imageSnapshotFixture(),null)).toEqual({status:'missingReference',missing:['subject','scale']});
    expect(gate.resolve(presetFixture(),{...scene,reference:null}).status).toBe('missingReference');
    expect(extract).not.toHaveBeenCalled();expect(resolve).not.toHaveBeenCalled();
  });
  it('refuses false success when the owner is not configured',()=>{
    const gate=new ValidatedLightTranslation();
    expect(gate.available).toBe(false);
    expect(()=>gate.extract(imageSnapshotFixture(),ref)).toThrow(expect.objectContaining({code:'NOT_IMPLEMENTED'}));
    expect(()=>gate.resolve(presetFixture(),scene)).toThrow(expect.objectContaining({code:'NOT_IMPLEMENTED'}));
  });
  it('rejects mismatching maps before resolving an AR template',()=>{
    const p=provider(),resolve=vi.fn(p.resolve),gate=new ValidatedLightTranslation({...p,resolve});
    const result=gate.resolve(presetFixture(),{...scene,space:'arWorld',mapId:'map-b',reference:{space:'arWorld',mapId:'map-a',originM:{x:0,y:0,z:0},orientationQuat:[0,0,0,1],metersPerUnit:1}});
    expect(result).toEqual({status:'missingReference',missing:['worldMap']});expect(resolve).not.toHaveBeenCalled();
  });
  it('validates references and protects source data from provider mutation',()=>{
    const input=imageSnapshotFixture(),reference=structuredClone(ref),p=provider();
    const gate=new ValidatedLightTranslation({...p,extract:(snapshot,r)=>{
      snapshot.lights[0].intensityScale=9;
      if(r?.space==='imageUV')r.originUV.u=0.1;
      return p.extract(snapshot,r);
    }});
    const result=gate.extract(input,reference);
    expect(input.lights[0].intensityScale).toBe(0.6);expect(reference).toEqual(ref);
    expect(result.status).toBe('resolved');
    expect(()=>gate.extract(input,{...ref,uvPerUnit:0} as SceneReferenceDTO)).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
  });
  it('rejects coordinate/private-field mistakes in owner output',()=>{
    const p=provider();
    const bad=new ValidatedLightTranslation({...p,extract:()=>({status:'resolved',value:[{...presetFixture().lightIntents[0],mapId:'private-map'}]})});
    expect(()=>bad.extract(imageSnapshotFixture(),ref)).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
    const mixed=new ValidatedLightTranslation({...p,resolve:()=>({status:'resolved',value:[{...imageSnapshotFixture().lights[0],pose:{positionM:{x:1,y:2,z:3},orientationQuat:[0,0,0,1]}} as unknown as LightDraftDTO]})});
    expect(()=>mixed.resolve(presetFixture(),scene)).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
  });
  it('checks current native limits instead of silently dropping unsupported lights',()=>{
    const p=provider(),resolve=vi.fn(p.resolve),gate=new ValidatedLightTranslation({...p,resolve});
    const template=presetFixture();template.lightIntents=[template.lightIntents[0],{...template.lightIntents[0],lightId:'fill'}];
    expect(gate.resolve(template,scene)).toEqual({status:'unsupportedCapability',unsupported:['maxLights']});
    expect(resolve).not.toHaveBeenCalled();
  });
  it('checks orientation on resolved world/image output, not just input intentions',()=>{
    const p=provider(),gate=new ValidatedLightTranslation({...p,resolve:()=>({status:'resolved',value:[{
      lightId:'key',space:'imageUV',pose:{u:0.5,v:0.5,zPreview:0,orientationQuat:[0,1,0,0]},
      colorMode:'rgb',colorInputRGB:[1,1,1],intensityScale:1}]})});
    expect(gate.resolve(presetFixture(),scene)).toEqual({status:'unsupportedCapability',unsupported:['orientation']});
  });
  it('rejects malformed result envelopes and unsupported schemas',()=>{
    const p=provider(),gate=new ValidatedLightTranslation({...p,extract:()=>({status:'missingReference',missing:[]})});
    expect(()=>gate.extract(imageSnapshotFixture(),ref)).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
    expect(()=>gate.resolve({...presetFixture(),schemaVersion:99},scene)).toThrow(expect.objectContaining({code:'UNSUPPORTED_SCHEMA_VERSION'}));
  });
});

describe('translation output completeness',()=>{
  it('rejects silent light removal and malformed extraction payloads',()=>{
    const p=provider();
    const drop=new ValidatedLightTranslation({...p,resolve:()=>({status:'resolved',value:[]})});
    expect(()=>drop.resolve(presetFixture(),scene)).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
    const extractDrop=new ValidatedLightTranslation({...p,extract:()=>({status:'resolved',value:[]})});
    expect(()=>extractDrop.extract(imageSnapshotFixture(),ref)).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
    const malformed=new ValidatedLightTranslation({...p,extract:()=>({status:'resolved',value:undefined as never})});
    expect(()=>malformed.extract(imageSnapshotFixture(),ref)).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
  });
  it('rejects non-contract fields on a failure envelope',()=>{
    const p=provider(),gate=new ValidatedLightTranslation({...p,resolve:()=>({status:'missingReference',missing:['subject'],privatePath:'file:///private'})});
    expect(()=>gate.resolve(presetFixture(),scene)).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
  });
});
