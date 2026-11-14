import {describe,it,expect} from 'vitest';
import {imageSnapshotFixture,nativeCaptureFixture} from '../../dev/business/fixtures';
import {migrateLightingSnapshot} from './migration';
import {validateLightingSnapshot} from './validation';
import {photoLightsForEditing,photoLightsFromSnapshot,photoLightsToSnapshot,validatePhotoLightGroup} from '../../integration/PhotoLighting';
const arSnapshotFixture=()=>{const {capture,prepared}=nativeCaptureFixture('p');return {schemaVersion:1,lights:capture.lights.map(({basePositionM,heightM,...light})=>light) as import('./lighting').LightSnapshotDTO[],mapId:prepared.map.mapId,mapAssetRefs:{worldMapAssetId:prepared.map.worldMapAssetId}};};
const area=()=>({id:'area-a',kind:'area' as const,u:.5,v:.5,zPreview:1,intensity:1,rgb:[.5,.6,.7] as const,enabled:true,areaWidth:.3,areaHeight:.2,softness:.5});
describe('lighting v2 and immutable legacy migration',()=>{
  it('migrates v1 AR to an enabled point and leaves its source unchanged',()=>{
    const old=arSnapshotFixture(),before=JSON.stringify(old),next=migrateLightingSnapshot(old);
    expect(next.schemaVersion).toBe(2);expect(next.lights[0]).toMatchObject({kind:'point',enabled:true});
    expect(JSON.stringify(old)).toBe(before);
  });
  it('migrates old photo appearance and ID inference without changing its color encoding',()=>{
    const old=imageSnapshotFixture();old.lights[0].photoAppearance={kind:'spot',softness:.7};
    const next=migrateLightingSnapshot(old);expect(next.lights[0]).toMatchObject({kind:'spot',enabled:true,coneAngleDeg:45,softness:.7});
    expect(photoLightsFromSnapshot(next.lights)[0].rgb[1]).toBeCloseTo(photoLightsFromSnapshot(old.lights)[0].rgb[1]);
    expect(old.lights[0].colorTransformVersion).toBe('linear-srgb-v1');
  });
  it('accepts zero lights and more than 8 total when at most 8 are enabled',()=>{
    expect(photoLightsToSnapshot([])).toEqual({schemaVersion:2,lights:[]});
    const lights=Array.from({length:12},(_,i)=>({...area(),id:'area-'+i,enabled:i<8}));
    expect(()=>photoLightsToSnapshot(lights)).not.toThrow();
    lights[8].enabled=true;expect(()=>photoLightsToSnapshot(lights)).toThrow();
  });
  it('preserves all over-limit legacy group lights and requires explicit selection',()=>{
    const legacy=Array.from({length:12},(_,i)=>{const {enabled,areaWidth,areaHeight,...light}=area();return {...light,id:'area-'+i};});
    expect(()=>validatePhotoLightGroup(legacy)).not.toThrow();
    const state=photoLightsForEditing(legacy);expect(state.lights).toHaveLength(12);expect(state.requiresEnabledSelection).toBe(true);
    expect(state.lights.every(l=>l.enabled)).toBe(true);expect(()=>photoLightsToSnapshot(state.lights)).toThrow();
  });
  it('round trips each shape, enabled, orientation and temperature',()=>{
    const lights=[area(),{...area(),id:'spot',kind:'spot' as const,coneAngleDeg:45,enabled:false,colorTemperatureK:3200,orientationQuat:[0,1,0,0] as const},{...area(),id:'point',kind:'point' as const}];
    const snapshot=photoLightsToSnapshot(lights),restored=photoLightsFromSnapshot(snapshot.lights);
    expect(snapshot.schemaVersion).toBe(2);expect(restored[1]).toMatchObject({kind:'spot',enabled:false,colorTemperatureK:3200,orientationQuat:[0,1,0,0]});
    expect(snapshot.lights[2].areaWidth).toBeUndefined();expect(snapshot.lights[2].softness).toBeUndefined();
  });
  it.each([{areaWidth:.019},{areaHeight:1.01},{intensity:4.01},{colorTemperatureK:2699},{colorTemperatureK:8001}])('enforces photo v2 ranges (%j)',change=>{
    expect(()=>photoLightsToSnapshot([{...area(),...change}])).toThrow();
  });
  it('enforces AR meter dimensions and rejects parameters on point lights',()=>{
    const ar=migrateLightingSnapshot(arSnapshotFixture());
    const light={...ar.lights[0],kind:'area',areaWidth:.05,areaHeight:2,softness:0};
    expect(()=>validateLightingSnapshot({...ar,lights:[light]})).not.toThrow();
    expect(()=>validateLightingSnapshot({...ar,lights:[{...light,areaWidth:.049}]})).toThrow();
    expect(()=>validateLightingSnapshot({...ar,lights:[{...light,kind:'point'}]})).toThrow();
  });
});

it('clamps only legacy zero-sized area parameters and retains historical metadata and zero intensity',()=>{
  const old=imageSnapshotFixture(0);old.lights[0].photoAppearance={kind:'area',areaSize:0,softness:0};
  const next=migrateLightingSnapshot(old);
  expect(next.lights[0]).toMatchObject({kind:'area',areaWidth:.02,areaHeight:.02,softness:0,intensityScale:0,photoAppearance:{areaSize:0}});
  const edited=photoLightsToSnapshot(photoLightsFromSnapshot(old.lights));
  expect(edited.lights[0]).toMatchObject({areaWidth:.02,areaHeight:.02,intensityScale:0,photoAppearance:{areaSize:0}});
  expect(old.lights[0].photoAppearance.areaSize).toBe(0);
});
