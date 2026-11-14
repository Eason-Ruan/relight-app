/** ALL fixtures are synthetic. Hashes/paths/native captures do not describe real files or devices. */
import type { LightingSnapshotDTO } from '../../core/models/lighting';
import type { PreparedAssetDTO } from '../../features/assets/models/contracts';
import type { PresetRevisionDTO } from '../../features/preset/models/contracts';
import type { WorkspaceDTO } from '../../features/workspace/models/contracts';
import type { CapturedSnapshot } from '../../../modules/spatial-relight/src/types';
import type { PreparedNativeMapDTO } from '../../infrastructure/native/NativeSnapshotAdapter';

export const FIXTURE_TIME = '2026-11-04T12:00:00.000Z';
export function workspaceFixture(): WorkspaceDTO {
  return { workspaceId: 'workspace-example', label: 'Offline example', createdAt: FIXTURE_TIME };
}
export function imageAssetFixture(): PreparedAssetDTO {
  return {
    metadata: { assetId: 'asset-image-example', workspaceId: workspaceFixture().workspaceId, kind: 'image',
      contentType: 'image/jpeg', byteSize: 1024, sha256: 'a'.repeat(64), widthPx: 1200, heightPx: 1600 },
    locator: { kind: 'relativePath', relativePath: 'media/example.jpg' },
  };
}
export function imageSnapshotFixture(intensity = 0.6): LightingSnapshotDTO {
  return { schemaVersion: 1, lights: [{
    lightId: 'light-key', space: 'imageUV', pose: { u: 0.3, v: 0.4, zPreview: 1, orientationQuat: [0, 0, 0, 1] },
    colorMode: 'rgb', colorInputRGB: [1, 0.8, 0.5], colorLinearRGB: [1, 0.8, 0.5],
    colorTransformVersion: 'linear-srgb-v1', intensityScale: intensity,
  }] };
}
export function presetFixture(): PresetRevisionDTO {
  return { presetId: 'external-preset', presetRevisionId: 'external-preset-revision', schemaVersion: 1, createdAt: FIXTURE_TIME,
    lightIntents: [{ lightId: 'key', role: 'key', directionRelative: { x: 0, y: 0, z: -1 }, distanceScale: 1,
      orientationQuat: [0, 0, 0, 1], color: { colorMode: 'rgb', colorInputRGB: [1, 0.8, 0.5] }, intensityScale: 0.6 }] };
}
export function nativeCaptureFixture(projectId: string): { capture: CapturedSnapshot & {mapId: string}; prepared: PreparedNativeMapDTO } {
  const mapId = '11111111-1111-4111-8111-111111111111';
  const capture: CapturedSnapshot & {mapId: string} = {
    schemaVersion: 1, mapId, appliedDraftSeq: 3, stateRevision: 7, createdAt: FIXTURE_TIME,
    referenceImageUri: 'file:///sample-only/reference.jpg',
    mapAssetRefs: { worldMapAssetId: 'relight-map://' + mapId + '/world-map', mapPreviewAssetId: 'relight-map://' + mapId + '/reference' },
    lights: [{
      lightId: 'light-ar', space: 'arWorld', pose: { positionM: { x: 1, y: 0.6, z: 2 }, orientationQuat: [0, 0, 0, 1] },
      colorMode: 'rgb', colorInputRGB: [1, 0.8, 0.5], colorLinearRGB: [1, 0.8, 0.5],
      colorTransformVersion: 'linear-srgb-v1', intensityScale: 0.6, basePositionM: { x: 1, y: 0, z: 2 }, heightM: 0.6,
    }],
  };
  const prepared: PreparedNativeMapDTO = {
    map: { mapId, projectId, worldMapAssetId: 'asset-map-example', mapPreviewAssetId: 'asset-map-preview',
      format: 'arkit-world-map-v1', createdAt: FIXTURE_TIME },
    worldMap: { metadata: { assetId: 'asset-map-example', workspaceId: workspaceFixture().workspaceId,
      kind: 'worldMap', contentType: 'application/octet-stream', byteSize: 2048, sha256: 'b'.repeat(64) },
      locator: { kind: 'nativeArchive', mapId, part: 'worldMap' } },
    preview: { metadata: { assetId: 'asset-map-preview', workspaceId: workspaceFixture().workspaceId,
      kind: 'mapPreview', contentType: 'image/jpeg', byteSize: 512, sha256: 'c'.repeat(64) },
      locator: { kind: 'nativeArchive', mapId, part: 'reference' } },
  };
  return { capture, prepared };
}
