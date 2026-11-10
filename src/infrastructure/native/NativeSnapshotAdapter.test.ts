import type { CapturedSnapshot } from '../../../modules/spatial-relight/src/types';
import { describe, expect, it } from 'vitest';
import { BusinessError } from '../../core/models/errors';
import { nativeCaptureFixture, workspaceFixture } from '../../dev/business/fixtures';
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
    capture.mapAssetRefs.worldMapAssetId = 'https://temporary.invalid/map';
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
