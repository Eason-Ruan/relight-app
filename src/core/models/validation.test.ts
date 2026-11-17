import { describe, expect, it } from 'vitest';
import { BusinessError } from './errors';
import { validateId, validateLightingSnapshot, validatePreparedAsset, validatePresetRevision, validateSceneReference, validateUTC } from './validation';
import { imageAssetFixture, imageSnapshotFixture, presetFixture } from '../../dev/business/fixtures';

describe('business boundary validation', () => {
  it('accepts current image snapshots and preserves input unchanged', () => {
    const input = imageSnapshotFixture();
    expect(() => validateLightingSnapshot(input)).not.toThrow();
    expect(input).toEqual(imageSnapshotFixture());
    expect(() => validateLightingSnapshot({ schemaVersion: 1, lights: [] })).not.toThrow();
  });
  it.each([
    null,
    { ...imageSnapshotFixture(), schemaVersion: 99 },
    { ...imageSnapshotFixture(), lights: [null] },
    { ...imageSnapshotFixture(), token: 'not-allowed' },
    { ...imageSnapshotFixture(), mapId: 'map-1' },
    { ...imageSnapshotFixture(), lights: [...imageSnapshotFixture().lights, ...imageSnapshotFixture().lights] },
    { ...imageSnapshotFixture(), lights: [{ ...imageSnapshotFixture().lights[0], intensityScale: NaN }] },
    { ...imageSnapshotFixture(), lights: [{ ...imageSnapshotFixture().lights[0], colorTemperatureK: 5000 }] },
    { ...imageSnapshotFixture(), lights: [{ ...imageSnapshotFixture().lights[0], colorLinearRGB: [-1, 1, 1] }] },
    { ...imageSnapshotFixture(), lights: [{ ...imageSnapshotFixture().lights[0], pose: { u: Infinity, v: 0, zPreview: 1, orientationQuat: [0, 0, 0, 1] } }] },
    { ...imageSnapshotFixture(), lights: [{ ...imageSnapshotFixture().lights[0], pose: { u: 0, v: 0, zPreview: 1, orientationQuat: [0, 0, 0, 2] } }] },
    { ...imageSnapshotFixture(), lights: [{ ...imageSnapshotFixture().lights[0], pose: { positionM: { x: 1, y: 2, z: 3 }, orientationQuat: [0, 0, 0, 1] } }] },
    { ...imageSnapshotFixture(), lights: [{ ...imageSnapshotFixture().lights[0], localUri: 'file:///private/file' }] },
  ])('rejects unsupported/invalid snapshots at the boundary (%#)', value => {
    expect(() => validateLightingSnapshot(value)).toThrow(BusinessError);
  });
  it('rejects sparse numeric arrays rather than silently accepting missing channels', () => {
    expect(() => validateLightingSnapshot({ ...imageSnapshotFixture(),
      lights: [{ ...imageSnapshotFixture().lights[0], colorLinearRGB: new Array(3) }] })).toThrow(BusinessError);
  });
  it('distinguishes unsupported schema from malformed input', () => {
    expect(() => validateLightingSnapshot({ ...imageSnapshotFixture(), schemaVersion: 99 })).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED_SCHEMA_VERSION' }));
  });
  it('rejects mixing AR and image coordinates or AR without map registration data', () => {
    const ar = { ...imageSnapshotFixture().lights[0], lightId: 'ar', space: 'arWorld',
      pose: { positionM: { x: 1, y: 2, z: 3 }, orientationQuat: [0, 0, 0, 1] } };
    expect(() => validateLightingSnapshot({ schemaVersion: 1, lights: [ar] })).toThrow(BusinessError);
    expect(() => validateLightingSnapshot({ schemaVersion: 1, mapId: 'map-1',
      mapAssetRefs: { worldMapAssetId: 'asset-1' }, lights: [ar, ...imageSnapshotFixture().lights] })).toThrow(BusinessError);
  });
  it('requires UTC calendar timestamps, not local time or normalized invalid dates', () => {
    expect(() => validateUTC('2026-11-04T12:00:00Z')).not.toThrow();
    expect(() => validateUTC('2026-11-04T12:00:00.000Z')).not.toThrow();
    for (const date of ['2026-02-30T12:00:00.000Z', '2026-11-04', '2026-11-04T20:00:00+08:00']) {
      expect(() => validateUTC(date)).toThrow(BusinessError);
    }
    for (const id of ['file:///private', 'a/b', ' a', '']) expect(() => validateId(id)).toThrow(BusinessError);
  });
  it.each(['../a', 'a/../../b', '/absolute', 'C:/absolute', 'a\\b', 'a//b', 'a/./b'])('rejects unsafe relative locators (%s)', relativePath => {
    expect(() => validatePreparedAsset({ ...imageAssetFixture(), locator: { kind: 'relativePath', relativePath } })).toThrow(BusinessError);
  });
  it('validates portable templates and explicit scene scale/orientation', () => {
    expect(() => validatePresetRevision(presetFixture())).not.toThrow();
    const bad = presetFixture(); bad.lightIntents[0].directionRelative = { x: 0, y: 0, z: 0 };
    expect(() => validatePresetRevision(bad)).toThrow(BusinessError);
    expect(() => validatePresetRevision({ ...presetFixture(), mapId: 'private-map' })).toThrow(BusinessError);
    expect(() => validateSceneReference({ space: 'imageUV', originUV: { u: 0.5, v: 0.5 },
      orientationQuat: [0, 0, 0, 1], uvPerUnit: 0, zPreviewPerUnit: 1 })).toThrow(BusinessError);
  });
});
