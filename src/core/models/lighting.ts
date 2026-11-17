import type { BusinessId } from './common';
import type { TemplatePlacement } from './cylinderTemplate';
/** Business IDs are opaque strings; all document timestamps are UTC ISO 8601. */
export type RGB = readonly [number, number, number];
export type Quaternion = readonly [number, number, number, number];
export interface Vector3DTO { x: number; y: number; z: number }
export type ColorInputDTO =
  | { colorMode: 'rgb'; colorInputRGB: RGB; colorTemperatureK?: never }
  | { colorMode: 'temperature'; colorTemperatureK: number; colorInputRGB?: never };
export type LightPlacementDTO =
  | { space: 'arWorld'; pose: { positionM: Vector3DTO; orientationQuat: Quaternion } }
  | { space: 'imageUV'; pose: { u: number; v: number; zPreview: number; orientationQuat: Quaternion } };
/** imageUV/zPreview are never interpreted as metres. RGB is always linear sRGB. */
export type LightKind = 'point' | 'area' | 'spot';
/** v1 readers may omit these fields; every v2 snapshot writes explicit kind and enabled. */
export type LightShapeDTO =
  | {kind?:'point';areaWidth?:never;areaHeight?:never;softness?:never;coneAngleDeg?:never}
  | {kind:'area';areaWidth:number;areaHeight:number;softness:number;coneAngleDeg?:never}
  | {kind:'spot';coneAngleDeg:number;softness:number;areaWidth?:never;areaHeight?:never};
export type LightParametersDTO = LightShapeDTO & {enabled?:boolean};
export type LightDraftDTO = LightPlacementDTO & ColorInputDTO & LightParametersDTO & { lightId: BusinessId; intensityScale: number; aimTarget?: Vector3DTO };
export interface PhotoAppearanceDTO { kind: 'area' | 'point' | 'spot'; areaSize?: number; softness?: number }
/** Photo editor parameters are preserved as planning metadata; native rendering support is capability-gated. */
export type LightSnapshotDTO = LightDraftDTO & { colorLinearRGB: RGB; colorTransformVersion: string; photoAppearance?: PhotoAppearanceDTO };

export interface MapAssetRefsDTO { worldMapAssetId: BusinessId; mapPreviewAssetId?: BusinessId }
/** Syncable snapshot contains stable asset IDs, never local URIs or signed URLs. */
export interface LightingSnapshotDTO {
  schemaVersion: number;
  ambientExposure?: number;
  templatePlacements?: readonly TemplatePlacement[];
  lights: readonly LightSnapshotDTO[];
  mapId?: BusinessId;
  mapAssetRefs?: MapAssetRefsDTO;
}
export type SceneReferenceDTO =
  | { space: 'arWorld'; mapId: BusinessId; originM: Vector3DTO; orientationQuat: Quaternion; metersPerUnit: number }
  | { space: 'imageUV'; originUV: { u: number; v: number }; orientationQuat: Quaternion; uvPerUnit: number; zPreviewPerUnit: number };
/** Portable intent has no private world map or absolute scene position. */
export interface LightIntentDTO {
  lightId: BusinessId;
  role?: string;
  directionRelative: Vector3DTO;
  distanceScale: number;
  orientationQuat: Quaternion;
  color: ColorInputDTO;
  intensityScale: number;
  /** V2 live plan: full light geometry in the saving camera's coordinate frame. */
  cameraPositionM?: Vector3DTO;
  cameraOrientationQuat?: Quaternion;
  kind?: LightKind;
  enabled?: boolean;
  areaWidth?: number;
  areaHeight?: number;
  softness?: number;
  coneAngleDeg?: number;
  ambientExposure?: number;
}
export type ReferenceKind = 'subject' | 'scale' | 'imageReference' | 'worldMap';
export type TranslationResultDTO<T> =
  | { status: 'resolved'; value: T }
  | { status: 'missingReference'; missing: readonly ReferenceKind[] }
  | { status: 'unsupportedCapability'; unsupported: readonly string[] };
