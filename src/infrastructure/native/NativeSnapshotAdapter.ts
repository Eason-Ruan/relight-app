import {migrateLightingSnapshot} from '../../core/models/migration';
import type { CapturedSnapshot } from '../../../modules/spatial-relight/src/types';
import { BusinessError } from '../../core/models/errors';
import type { LightingSnapshotDTO } from '../../core/models/lighting';
import { requireInput, validateId, validateLightingSnapshot, validateMap, validatePreparedAsset,
  validateSchemaVersion, validateUTC } from '../../core/models/validation';
import type { PreparedAssetDTO } from '../../features/assets/models/contracts';
import type { ARMapDTO } from '../../features/project/models/contracts';

export interface NativeCaptureContext {
  workspaceId: string;
  projectId: string;
  sourceAssetId?: string;
  expectedDraftSeq: number;
  expectedStateRevision: number;
}
export interface PreparedNativeMapDTO {
  map: ARMapDTO;
  worldMap: PreparedAssetDTO;
  preview?: PreparedAssetDTO;
}
/** II integration point: real native archive access/hash/availability is not implemented here. */
export interface NativeArchiveAssetPreparer {
  prepare(capture: CapturedSnapshot, context: NativeCaptureContext): Promise<PreparedNativeMapDTO>;
}
/** Pure boundary adapter. No native invocation, file reads, database writes or false file checks. */
export function adaptNativeSnapshot(capture: CapturedSnapshot, prepared: PreparedNativeMapDTO | undefined,
  context: NativeCaptureContext): LightingSnapshotDTO {
  requireInput(capture !== null && typeof capture === 'object' && context !== null && typeof context === 'object', 'nativeCapture');
  validateId(context.workspaceId, 'workspaceId'); validateId(context.projectId, 'projectId');
  for (const value of [context.expectedDraftSeq, context.expectedStateRevision, capture.appliedDraftSeq, capture.stateRevision]) {
    requireInput(Number.isSafeInteger(value) && value >= 0, 'nativeVersion');
  }
  if (capture.appliedDraftSeq !== context.expectedDraftSeq || capture.stateRevision !== context.expectedStateRevision) {
    throw new BusinessError('STALE_SNAPSHOT', 'Capture does not match the acknowledged draft/state.');
  }
  validateSchemaVersion(capture.schemaVersion); validateUTC(capture.createdAt);
  requireInput(Array.isArray(capture.lights), 'nativeLights');
  if (capture.sourceAssetId !== undefined) {
    validateId(capture.sourceAssetId,'sourceAssetId');
    requireInput(capture.sourceAssetId===context.sourceAssetId && capture.mapId===undefined && capture.mapAssetRefs===undefined && prepared===undefined,'imageCapture');
    requireInput(capture.lights.every(light=>light && light.space==='imageUV'),'nativeLight.space');
    return businessSnapshot(capture);
  }
  requireInput(prepared !== undefined && prepared !== null && typeof prepared === 'object','nativeMap');
  requireInput(typeof capture.mapId === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(capture.mapId), 'nativeMapId');
  validateMap(prepared.map);
  requireInput(prepared.map.projectId === context.projectId && prepared.map.mapId === capture.mapId, 'map.project');
  for (const light of capture.lights) {
    requireInput(light !== null && typeof light === 'object' && light.space === 'arWorld', 'nativeLight');
    requireInput(light.pose !== null && typeof light.pose === 'object' &&
      Array.isArray(light.pose.orientationQuat) && Array.isArray(light.colorLinearRGB), 'nativeLight.pose');
    requireInput(light.colorMode === 'rgb' ? Array.isArray(light.colorInputRGB) && light.colorTemperatureK === undefined :
      light.colorMode === 'temperature' && light.colorInputRGB === undefined, 'nativeLight.color');
  }
  function asset(input: PreparedAssetDTO, part: 'worldMap' | 'reference', id: string): void {
    validatePreparedAsset(input);
    requireInput(input.metadata.workspaceId === context.workspaceId && input.metadata.assetId === id, 'asset.ownership');
    requireInput(input.locator.kind === 'nativeArchive' && input.locator.mapId === capture.mapId && input.locator.part === part, 'asset.locator');
  }
  asset(prepared.worldMap, 'worldMap', prepared.map.worldMapAssetId);
  requireInput(capture.mapAssetRefs?.worldMapAssetId === 'relight-map://' + capture.mapId + '/world-map', 'nativeWorldMapRef');
  if (capture.mapAssetRefs?.mapPreviewAssetId !== undefined) {
    requireInput(capture.mapAssetRefs.mapPreviewAssetId === 'relight-map://' + capture.mapId + '/reference' &&
      prepared.preview !== undefined && prepared.map.mapPreviewAssetId !== undefined, 'nativePreviewRef');
    asset(prepared.preview, 'reference', prepared.map.mapPreviewAssetId);
  } else requireInput(prepared.preview === undefined && prepared.map.mapPreviewAssetId === undefined, 'preview');
  return businessSnapshot(capture,{
    mapId:capture.mapId,
    mapAssetRefs:{worldMapAssetId:prepared.map.worldMapAssetId,...(prepared.map.mapPreviewAssetId?{mapPreviewAssetId:prepared.map.mapPreviewAssetId}:{})},
  });
}
/** Whitelist only wire-safe intent and appearance; native local/runtime data never crosses this boundary. */
function businessSnapshot(capture:CapturedSnapshot,map:Pick<LightingSnapshotDTO,'mapId'|'mapAssetRefs'>={}):LightingSnapshotDTO {
  const result:unknown={schemaVersion:capture.schemaVersion,...(capture.ambientExposure !== undefined ? {ambientExposure:capture.ambientExposure} : {}),...map,lights:capture.lights.map(light=>{
    requireInput(light !== null && typeof light==='object','nativeLight');
    requireInput(light.pose !== null && typeof light.pose==='object' && Array.isArray(light.pose.orientationQuat) && Array.isArray(light.colorLinearRGB),'nativeLight.pose');
    if(light.colorInputRGB!==undefined)requireInput(Array.isArray(light.colorInputRGB),'nativeLight.color');
    return {
      lightId:light.lightId,space:light.space,
      ...(light.aimTarget!==undefined?{aimTarget:{...light.aimTarget}}:{}),
      pose:light.space==='arWorld'?{positionM:{...light.pose.positionM},orientationQuat:light.pose.orientationQuat&&[...light.pose.orientationQuat]}:
        {u:light.pose.u,v:light.pose.v,zPreview:light.pose.zPreview,orientationQuat:light.pose.orientationQuat&&[...light.pose.orientationQuat]},
      ...(light.colorMode==='rgb'?{colorMode:'rgb',colorInputRGB:light.colorInputRGB&&[...light.colorInputRGB]}:{colorMode:light.colorMode,colorTemperatureK:light.colorTemperatureK}),
      ...(light.kind!==undefined?{kind:light.kind}:{}),...(light.enabled!==undefined?{enabled:light.enabled}:{}),
      ...(light.areaWidth!==undefined?{areaWidth:light.areaWidth}:{}),...(light.areaHeight!==undefined?{areaHeight:light.areaHeight}:{}),
      ...(light.softness!==undefined?{softness:light.softness}:{}),...(light.coneAngleDeg!==undefined?{coneAngleDeg:light.coneAngleDeg}:{}),
      colorLinearRGB:light.colorLinearRGB&&[...light.colorLinearRGB],colorTransformVersion:light.colorTransformVersion,intensityScale:light.intensityScale,
      // Preserve conflicting color fields so validation rejects malformed native envelopes.
      ...(light.colorMode==='rgb' && light.colorTemperatureK!==undefined?{colorTemperatureK:light.colorTemperatureK}:{}),
      ...(light.colorMode==='temperature' && light.colorInputRGB!==undefined?{colorInputRGB:light.colorInputRGB}:{}),
    };
  })};
  validateLightingSnapshot(result);return migrateLightingSnapshot(result);
}

/** Preserve only a safe native code, not arbitrary native messages, paths or stack traces. */
export function mapNativeCaptureError(error: unknown): BusinessError {
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code : 'UNKNOWN';
  if (['STALE_CAPTURE', 'STALE_DRAFT', 'STALE_OPERATION', 'STALE_CONTEXT', 'STALE_SESSION'].includes(code)) {
    return new BusinessError('STALE_SNAPSHOT', 'Read the latest scene state and capture again.', { nativeCode: code });
  }
  if (['MAP_NOT_READY', 'MAP_NOT_FOUND', 'MAP_ANCHOR_MISSING', 'LIGHT_NOT_PLACED'].includes(code)) {
    return new BusinessError('MAP_NOT_READY', 'Prepare the scene and its map before saving.', { nativeCode: code });
  }
  if (['UNSUPPORTED_MODE', 'UNSUPPORTED_CAPABILITY', 'UNSUPPORTED_LIGHT', 'UNSUPPORTED_ORIENTATION', 'AR_UNSUPPORTED'].includes(code)) {
    return new BusinessError('UNSUPPORTED_CAPABILITY', 'The native engine does not support this operation.', { nativeCode: code });
  }
  return new BusinessError('NATIVE_CAPTURE_FAILED', 'Native capture failed.');
}
