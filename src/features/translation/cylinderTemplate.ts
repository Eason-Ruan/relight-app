import type {LightDraft} from '../../../modules/spatial-relight/src/types';
import type {
  CylinderReference,
  CylinderTemplateLight,
  CylinderTemplatePayload,
} from '../../core/models/cylinderTemplate';
import type {Quaternion, Vector3DTO as Vec} from '../../core/models/lighting';
import {PHOTO_DEPTH_MIN, PHOTO_DEPTH_MAX} from '../../core/models/photoDepth';

type ImageSize = {width: number; height: number};
const right = {x: 1, y: 0, z: 0};
const up = {x: 0, y: 1, z: 0};
const forward = {x: 0, y: 0, z: -1};

function add(a: Vec, b: Vec): Vec {
  return {x: a.x + b.x, y: a.y + b.y, z: a.z + b.z};
}
function scale(a: Vec, s: number): Vec {
  return {x: a.x * s, y: a.y * s, z: a.z * s};
}
function minus(a: Vec, b: Vec): Vec {
  return add(a, scale(b, -1));
}
function dot(a: Vec, b: Vec) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}
function cross(a: Vec, b: Vec): Vec {
  return {x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x};
}
function yaw(angle: number): Quaternion {
  return [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)];
}
function mul(a: Quaternion, b: Quaternion): Quaternion {
  const [x, y, z, w] = a,
    [i, j, k, r] = b;
  return [
    w * i + x * r + y * k - z * j,
    w * j - x * k + y * r + z * i,
    w * k + x * j - y * i + z * r,
    w * r - x * i - y * j - z * k,
  ];
}
function rotate(q: Quaternion, v: Vec): Vec {
  const axis = {x: q[0], y: q[1], z: q[2]};
  const t = scale(cross(axis, v), 2);
  return add(v, add(scale(t, q[3]), cross(axis, t)));
}
function toLocal(p: Vec, c: CylinderReference): Vec {
  const v = rotate(yaw(-c.yaw), minus(p, c.center));
  return {x: v.x / c.diameter, y: v.y / c.height, z: v.z / c.diameter};
}
function fromLocal(v: Vec, c: CylinderReference): Vec {
  return add(c.center, rotate(yaw(c.yaw), {x: v.x * c.diameter, y: v.y * c.height, z: v.z * c.diameter}));
}
function imageAspect(size?: ImageSize) {
  if (!size || !(size.width > 0 && size.height > 0 && Number.isFinite(size.width + size.height)))
    throw new Error('无法读取正向原图尺寸。');
  const side = Math.min(size.width, size.height);
  return {x: size.width / side, y: size.height / side};
}
function emitter(light: LightDraft, size?: ImageSize): Vec {
  if (light.space === 'arWorld') return light.pose.positionM;
  const aspect = imageAspect(size);
  return {x: (light.pose.u - 0.5) * aspect.x, y: (0.5 - light.pose.v) * aspect.y, z: light.pose.zPreview};
}

// Minimal rotation toward the saved aim point preserves the rectangle's roll.
function aim(q: Quaternion, direction: Vec): Quaternion {
  const length = Math.hypot(direction.x, direction.y, direction.z);
  if (length < 1e-8) return q;
  const a = rotate(q, forward),
    b = scale(direction, 1 / length);
  const axis = cross(a, b),
    cosine = Math.min(1, Math.max(-1, dot(a, b)));
  if (cosine < -1 + 1e-8) {
    const r = rotate(q, right);
    return mul([r.x, r.y, r.z, 0], q);
  }
  const norm = Math.hypot(axis.x, axis.y, axis.z, 1 + cosine);
  return mul([axis.x / norm, axis.y / norm, axis.z / norm, (1 + cosine) / norm], q);
}
function attenuation(source: Vec, target: Vec, q: Quaternion, width?: number, height?: number): number {
  function probe(p: Vec) {
    const d = minus(p, target);
    return 1 / (1 + dot(d, d) / (0.85 * 0.85));
  }
  if (width === undefined || height === undefined) return probe(source);
  const dx = scale(rotate(q, right), width / 3),
    dy = scale(rotate(q, up), height / 3);
  let sum = 0;
  for (let j = -1; j <= 1; j++)
    for (let i = -1; i <= 1; i++) sum += probe(add(source, add(scale(dx, i), scale(dy, j))));
  return sum / 9;
}

function checkCylinder(c: CylinderReference) {
  if (
    !Number.isFinite(c.yaw) ||
    ![c.center.x, c.center.y, c.center.z].every(Number.isFinite) ||
    ![c.diameter, c.height].every((v) => Number.isFinite(v) && v > 0)
  )
    throw new Error('主体位置或尺寸无效。');
}

export function captureCylinderTemplate(
  lights: readonly LightDraft[],
  cylinder: CylinderReference,
  ambientExposure: number,
  imageSize?: ImageSize,
): CylinderTemplatePayload {
  checkCylinder(cylinder);
  return {
    version: 2,
    compensationVersion: 1,
    sourceSpace: cylinder.space,
    diameter: cylinder.diameter,
    height: cylinder.height,
    ambientExposure,
    lights: lights.map((light): CylinderTemplateLight => {
      if (light.space !== cylinder.space) throw new Error('灯和主体的空间不一致。');
      const p = emitter(light, imageSize),
        q = light.pose.orientationQuat;
      const target = light.aimTarget;
      const color =
        light.colorMode === 'temperature'
          ? {colorMode: 'temperature' as const, colorTemperatureK: light.colorTemperatureK!}
          : {colorMode: 'rgb' as const, colorInputRGB: light.colorInputRGB!};
      return {
        lightId: light.lightId,
        kind: light.kind ?? 'point',
        enabled: light.enabled !== false,
        color,
        offset: toLocal(p, cylinder),
        orientationQuat: mul(yaw(-cylinder.yaw), q),
        ...(target ? {aimOffset: toLocal(target, cylinder)} : {}),
        ...(light.kind === 'area'
          ? {areaWidth: light.areaWidth, areaHeight: light.areaHeight, softness: light.softness}
          : {}),
        ...(light.kind === 'spot' ? {coneAngleDeg: light.coneAngleDeg, softness: light.softness} : {}),
        intensityScale: light.intensityScale,
        sourceFalloff: attenuation(p, target ?? cylinder.center, q, light.areaWidth, light.areaHeight),
      };
    }),
  };
}

export function resolveCylinderTemplate(
  payload: CylinderTemplatePayload,
  cylinder: CylinderReference,
  options: {imageSize?: ImageSize; lightIds?: readonly string[]; enabled?: readonly boolean[]} = {},
) {
  checkCylinder(cylinder);
  const aspect = cylinder.space === 'imageUV' ? imageAspect(options.imageSize) : undefined;
  const horizontal = cylinder.diameter / payload.diameter,
    vertical = cylinder.height / payload.height;
  let geometryLimited = false;
  function bound(n: number, min: number, max: number) {
    const value = Math.min(max, Math.max(min, n));
    if (Math.abs(value - n) > 1e-6) geometryLimited = true;
    return value;
  }
  function extent(axis: Vec) {
    return Math.hypot(axis.x * horizontal, axis.y * vertical, axis.z * horizontal);
  }
  const lights = payload.lights.map((l, i): LightDraft => {
    const p = fromLocal(l.offset, cylinder);
    if (aspect) p.z = bound(p.z, PHOTO_DEPTH_MIN, PHOTO_DEPTH_MAX);
    const target = l.aimOffset ? fromLocal(l.aimOffset, cylinder) : undefined;
    const base = mul(yaw(cylinder.yaw), l.orientationQuat);
    const q = target ? aim(base, minus(target, p)) : base;
    const range = aspect ? [0.02, 1] : [0.05, 2];
    const shape =
      l.kind === 'area'
        ? {
            kind: 'area' as const,
            areaWidth: bound(l.areaWidth! * extent(rotate(l.orientationQuat, right)), range[0], range[1]),
            areaHeight: bound(l.areaHeight! * extent(rotate(l.orientationQuat, up)), range[0], range[1]),
            softness: l.softness!,
          }
        : l.kind === 'spot'
          ? {kind: 'spot' as const, coneAngleDeg: l.coneAngleDeg!, softness: l.softness!}
          : {kind: 'point' as const};
    const pose = aspect
      ? {
          space: 'imageUV' as const,
          pose: {u: p.x / aspect.x + 0.5, v: 0.5 - p.y / aspect.y, zPreview: p.z, orientationQuat: q},
        }
      : {space: 'arWorld' as const, pose: {positionM: p, orientationQuat: q}};
    const falloff = attenuation(p, target ?? cylinder.center, q, shape.areaWidth, shape.areaHeight);
    return {
      ...pose,
      ...shape,
      ...l.color,
      lightId: options.lightIds?.[i] ?? l.lightId,
      enabled: options.enabled?.[i] ?? l.enabled,
      ...(target ? {aimTarget: target} : {}),
      intensityScale: (l.intensityScale * l.sourceFalloff) / falloff,
    };
  });
  const peak = lights.reduce((max, l) => (l.enabled ? Math.max(max, l.intensityScale) : max), 0);
  const factor = peak > 4 ? 4 / peak : 1;
  for (const l of lights) l.intensityScale = Math.min(4, l.intensityScale * (l.enabled ? factor : 1));
  return {lights, intensityLimited: peak > 4 + 1e-6, geometryLimited};
}

export type {
  CylinderReference,
  CylinderTemplatePayload,
  TemplatePlacement,
} from '../../core/models/cylinderTemplate';
