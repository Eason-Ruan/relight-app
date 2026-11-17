import type {ColorInputDTO, LightKind, Quaternion, Vector3DTO} from './lighting';

/** Photos use upright image-short-edge units, +Y up. AR uses world metres.
 * Both use +Z for the subject's front at yaw zero, yaw in radians. */
export interface CylinderReference {
  space: 'arWorld' | 'imageUV';
  center: Vector3DTO;
  diameter: number;
  height: number;
  yaw: number;
}

export interface CylinderTemplateLight {
  lightId: string;
  kind: LightKind;
  enabled: boolean;
  offset: Vector3DTO;
  orientationQuat: Quaternion;
  aimOffset?: Vector3DTO;
  color: ColorInputDTO;
  intensityScale: number;
  sourceFalloff: number;
  areaWidth?: number;
  areaHeight?: number;
  softness?: number;
  coneAngleDeg?: number;
}

export interface CylinderTemplatePayload {
  version: 2;
  compensationVersion: 1;
  sourceSpace: CylinderReference['space'];
  diameter: number;
  height: number;
  ambientExposure: number;
  lights: readonly CylinderTemplateLight[];
}

export interface TemplatePlacement {
  presetRevisionId: string;
  cylinder: CylinderReference;
  lightIds: readonly string[];
  sourceLightIds?: readonly string[];
}
