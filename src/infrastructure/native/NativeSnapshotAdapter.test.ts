import type { CapturedSnapshot } from '../../../modules/spatial-relight/src/types';
import { describe, expect, it } from 'vitest';
import { BusinessError } from '../../core/models/errors';
import { nativeCaptureFixture, workspaceFixture } from '../../dev/business/fixtures';
import {photoLightsToSnapshot} from '../../integration/PhotoLighting';
import { adaptNativeSnapshot, mapNativeCaptureError } from './NativeSnapshotAdapter';

const context = { workspaceId: workspaceFixture().workspaceId, projectId: 'project-example', expectedDraftSeq: 3, expectedStateRevision: 7 };
describe('native capture handoff (synthetic envelope only)', () => {
  it('whitelists business fields, remaps asset IDs and drops local/runtime-only data', () => {
    const { capture, prepared } = nativeCaptureFixture(context.projectId);
    const result = adaptNativeSnapshot(capture, prepared, context);
    expect(result.mapAssetRefs?.worldMapAssetId).toBe('asset-map-example');
    const serialized = JSON.stringify(result);
    for (const field of ['file:', 'relight-map:', 'referenceImageUri', 'basePositionM', 'heightM', 'appliedDraftSeq', 'stateRevision']) {
      expect(serialized).not.toContain(field);
    }
    if(capture.lights[0].space!=='arWorld')throw new Error('fixture');
    capture.lights[0].pose.positionM = { x: 999, y: 0.6, z: 2 };
    expect(result.lights[0].space === 'arWorld' && result.lights[0].pose.positionM.x).toBe(1);
  });
  it('returns structured errors for malformed bridge arrays and mixed color inputs', () => {
    for (const lights of [[null], [{ space: 'arWorld', pose: null }]]) {
      const { capture, prepared } = nativeCaptureFixture(context.projectId);
      const malformed = { ...capture, lights } as unknown as CapturedSnapshot;
      expect(() => adaptNativeSnapshot(malformed, prepared, context)).toThrow(BusinessError);
    }
    const { capture, prepared } = nativeCaptureFixture(context.projectId);
    capture.lights[0].colorTemperatureK = 5000;
    expect(() => adaptNativeSnapshot(capture, prepared, context)).toThrow(BusinessError);
  });
  it('rejects stale capture and incorrect workspace/project/map ownership', () => {
    const { capture, prepared } = nativeCaptureFixture(context.projectId);
    expect(() => adaptNativeSnapshot(capture, prepared, { ...context, expectedDraftSeq: 4 })).toThrow(expect.objectContaining({ code: 'STALE_SNAPSHOT' }));
    expect(() => adaptNativeSnapshot(capture, prepared, { ...context, projectId: 'other-project' })).toThrow(BusinessError);
    prepared.worldMap.metadata.workspaceId = 'other-workspace';
    expect(() => adaptNativeSnapshot(capture, prepared, context)).toThrow(BusinessError);
  });
  it('rejects a native reference masquerading as a business ID or an unprepared preview', () => {
    const { capture, prepared } = nativeCaptureFixture(context.projectId);
    capture.mapAssetRefs!.worldMapAssetId = 'https://temporary.invalid/map';
    expect(() => adaptNativeSnapshot(capture, prepared, context)).toThrow(BusinessError);
    const next = nativeCaptureFixture(context.projectId); delete next.prepared.preview;
    expect(() => adaptNativeSnapshot(next.capture, next.prepared, context)).toThrow(BusinessError);
  });
  it.each([
    ['STALE_CAPTURE', 'STALE_SNAPSHOT'], ['STALE_DRAFT', 'STALE_SNAPSHOT'],
    ['STALE_OPERATION', 'STALE_SNAPSHOT'], ['STALE_SESSION', 'STALE_SNAPSHOT'], ['MAP_NOT_READY', 'MAP_NOT_READY'],
    ['MAP_ANCHOR_MISSING', 'MAP_NOT_READY'], ['UNSUPPORTED_MODE', 'UNSUPPORTED_CAPABILITY'],
    ['UNSUPPORTED_LIGHT', 'UNSUPPORTED_CAPABILITY'], ['UNSUPPORTED_ORIENTATION', 'UNSUPPORTED_CAPABILITY'],
    ['SOME_UNKNOWN_ERROR', 'NATIVE_CAPTURE_FAILED'],
  ])('maps %s to %s without leaking raw diagnostics', (nativeCode, businessCode) => {
    const result = mapNativeCaptureError({ code: nativeCode, message: 'secret file:///private/path' });
    expect(result.code).toBe(businessCode);
    expect(JSON.stringify(result.toDTO())).not.toContain('secret');
  });
});

it('adapts image captures with source ownership, no map and safe v2 fields',()=>{
  const lights=photoLightsToSnapshot([{id:'area',kind:'area',u:.5,v:.5,zPreview:1,rgb:[1,1,1],intensity:2,enabled:true,areaWidth:.3,areaHeight:.2,softness:.5}]).lights;
  const capture={schemaVersion:2 as const,sourceAssetId:'image-source',lights,appliedDraftSeq:3,stateRevision:7,createdAt:'2026-11-04T12:00:00.000Z'};
  const result=adaptNativeSnapshot(capture,undefined,{...context,sourceAssetId:'image-source'});
  expect(result).toMatchObject({schemaVersion:2,lights:[{kind:'area',enabled:true,areaWidth:.3,areaHeight:.2}]});
  expect(result.mapId).toBeUndefined();
  expect(()=>adaptNativeSnapshot(capture,undefined,{...context,sourceAssetId:'other-image'})).toThrow();
  expect(()=>adaptNativeSnapshot({...capture,mapId:'wrong-map'},undefined,{...context,sourceAssetId:'image-source'})).toThrow();
});
it('accepts zero and multiple AR lights and rejects more than 8 enabled',()=>{
  const {capture,prepared}=nativeCaptureFixture(context.projectId);
  expect(adaptNativeSnapshot({...capture,lights:[]},prepared,context).lights).toEqual([]);
  const {kind,areaWidth,areaHeight,softness,coneAngleDeg,...base}=capture.lights[0];
  const point={...base,kind:'point' as const,enabled:true};
  const lights=Array.from({length:8},(_,i)=>({...point,lightId:'p-'+i}));
  expect(adaptNativeSnapshot({...capture,schemaVersion:2,lights},prepared,context).lights).toHaveLength(8);
  expect(()=>adaptNativeSnapshot({...capture,schemaVersion:2,lights:[...lights,{...point,lightId:'extra'}]},prepared,context)).toThrow();
});
