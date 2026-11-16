// @ts-nocheck -- adapted upstream TypeGPU operator syntax; compiled by unplugin-typegpu.
import { d, std, tgpu } from 'typegpu';

export const DEPTH_WORKGROUP_SIZE = 64;
export const SURFACE_WORKGROUP_SIZE = 8;

const RING_OFFSETS = [-1, 0, 1] as const;

export const RelightMode = {
  RELIT: 0,
  CAMERA: 1,
  DEPTH: 2,
  NORMALS: 3,
} as const;

const RANGE_BLEND = 0.12;
const TEMPORAL_ALPHA = 0.32;
const MOTION_ALPHA = 0.8;
const MOTION_LOW = 0.02;
const MOTION_HIGH = 0.09;

const GRADIENT_RADIUS = 7;
const GRADIENT_BACK = -GRADIENT_RADIUS;
const GRADIENT_LIMIT = 0.009;
const GRADIENT_NOISE = 0.0003;
const GRADIENT_NOISE_ENERGY = GRADIENT_NOISE ** 2;
const OCCLUSION_RADII = [3, 9] as const;
const OCCLUSION_TAPS = OCCLUSION_RADII.length * (RING_OFFSETS.length ** 2 - 1);
const OCCLUSION_SCALE = 0.07;
const OCCLUSION_RANGE = 0.25;
const OCCLUSION_FLOOR = 0.012;

const NEAR_Z = 0;
/** Depth of the furthest surface the relit scene can hold */
export const SURFACE_FAR_Z = -0.7;
const LIGHT_RADIUS = 0.85;
const LIGHT_WRAP = 0.25;
const RELIEF_SCALE = 200;
const SLOPE_COMPRESSION = 0.55;
const SPECULAR_POWER = 36;
const SPECULAR_F0 = 0.06;
const GAMMA = 2.2;
const WHITE_POINT = 2.6;
const LUMINANCE_WEIGHTS = d.vec3f(0.2126, 0.7152, 0.0722);
const HIGHLIGHT_BLEACH = 2;
const AMBIENT_FILL = d.vec3f(0.78, 0.86, 1);
const DITHER_STEP = 1 / 255;

const BULB_WORLD_RADIUS = 0.05;
const BULB_CAMERA_Z = 2;
const BULB_REFERENCE_Z = 0.42;
const BULB_CORE = 8;
const BULB_LIMB = 0.28;
const BULB_EDGE = 0.75;
const BULB_EDGE_FLOOR = 0.004;
const BULB_EDGE_LIMIT = 0.3;
const BULB_HALO = 1.6;
const BULB_HALO_SPAN = 1.2;
const BULB_VEIL = 0.12;
const BULB_VEIL_SPAN = 4;
const BULB_ONSET = 0.6;
const BULB_OCCLUSION_SOFTNESS = 0.02;
const BULB_SOURCE_SOFTNESS = 0.08;
const BULB_SAMPLE_SPREAD = 0.6;
const BULB_SAMPLES = RING_OFFSETS.length ** 2;

const SHADOW_FAR_Z = -1.25;
const SHADOW_STEPS = 32;
const SHADOW_SPAN = 0.3;
const SHADOW_BASELINE = 0.005;
const SHADOW_BIAS = 0.014;
const SHADOW_SLOPE_BIAS = 0.02;
const SHADOW_THICKNESS = 0.7;
const SHADOW_THICKNESS_GROWTH = 2.6;
const SHADOW_SOFTNESS = 0.089;
const SHADOW_GAIN = 2.5;
/** How far above the light plane an occluder may rise before it stops casting */
const SHADOW_FRONT_FADE = 0.2;

export const DepthParams = d.struct({
  outputSize: d.vec2u,
  reset: d.u32,
  contentRect: d.vec4f,
  aspectScale: d.vec2f,
});

export const LightParams = d.struct({
  position: d.vec4f, direction: d.vec4f, right: d.vec4f, up: d.vec4f,
  color: d.vec4f, samples: d.arrayOf(d.vec4f, 9),
  intensity: d.f32, softness: d.f32, coneAngleDeg: d.f32, kind: d.u32,
});

export const RelightParams = d.struct({
  displayToImage: d.mat3x3f, displayToModel: d.mat3x3f,
  aspectScale: d.vec2f, viewportSize: d.vec2f, contentRect: d.vec4f, lightCount: d.u32, showBulbs: d.u32,
  exposure: d.f32,
  relief: d.f32,
  specular: d.f32,
  shadow: d.f32,
  occlusion: d.f32,
  mode: d.u32,
});

export const rangeStabilityLayout = tgpu.bindGroupLayout({
  params: { uniform: DepthParams },
  frameRange: { storage: d.vec2f, access: 'readonly' },
  stableRange: { storage: d.vec2f, access: 'mutable' },
});

export const depthPrepareLayout = tgpu.bindGroupLayout({
  params: { uniform: DepthParams },
  disparity: { storage: d.arrayOf(d.vec4f), access: 'readonly' },
  stableRange: { storage: d.vec2f, access: 'readonly' },
  history: { storage: d.arrayOf(d.f32), access: 'mutable' },
});

export const surfaceLayout = tgpu.bindGroupLayout({
  params: { uniform: DepthParams },
  depth: { storage: d.arrayOf(d.f32), access: 'readonly' },
  surface: { storageTexture: d.textureStorage2d('rgba16float', 'write-only') },
});

export const relightLayout = tgpu.bindGroupLayout({
  params: { uniform: RelightParams },
  surface: { texture: d.texture2d() },
  sampler: { sampler: 'filtering' },
  lights: { storage: d.arrayOf(LightParams, 8), access: 'readonly' },
});

export const relightFrameLayout = tgpu.bindGroupLayout({
  frame: { externalTexture: d.textureExternal() },
});

export const stabilizeRangeKernel = tgpu.computeFn({ workgroupSize: [1] })(() => {
  'use gpu';
  const low = rangeStabilityLayout.$.frameRange.x;
  const high = std.max(rangeStabilityLayout.$.frameRange.y, low + 0.001);
  if (rangeStabilityLayout.$.params.reset !== 0) {
    rangeStabilityLayout.$.stableRange = d.vec2f(low, high);
    return;
  }

  const previousLow = rangeStabilityLayout.$.stableRange.x;
  const previousHigh = rangeStabilityLayout.$.stableRange.y;
  rangeStabilityLayout.$.stableRange = d.vec2f(
    std.mix(previousLow, low, RANGE_BLEND),
    std.mix(previousHigh, high, RANGE_BLEND),
  );
});

export const depthPrepareKernel = tgpu.computeFn({
  in: { gid: d.builtin.globalInvocationId },
  workgroupSize: [DEPTH_WORKGROUP_SIZE],
})(({ gid }) => {
  'use gpu';
  const width = depthPrepareLayout.$.params.outputSize.x;
  const index = gid.x;
  if (index >= width * depthPrepareLayout.$.params.outputSize.y) {
    return;
  }

  const uv = (d.vec2f(index % width, d.u32(index / width)) + 0.5) / d.vec2f(depthPrepareLayout.$.params.outputSize);
  const rect = depthPrepareLayout.$.params.contentRect;
  if (uv.x < rect.x || uv.y < rect.y || uv.x >= rect.z || uv.y >= rect.w) {
    depthPrepareLayout.$.history[index] = -1;
    return;
  }
  const low = depthPrepareLayout.$.stableRange.x;
  const span = std.max(depthPrepareLayout.$.stableRange.y - low, 0.001);
  const disparity = depthPrepareLayout.$.disparity[index].x;
  if (!(std.abs(disparity) < 3.402823466e38)) {
    depthPrepareLayout.$.history[index] = -1;
    return;
  }
  let normalized = d.f32(0);
  if (disparity === disparity) {
    normalized = std.saturate((disparity - low) / span);
  }

  let filtered = d.f32(normalized);
  if (depthPrepareLayout.$.params.reset === 0) {
    const previous = depthPrepareLayout.$.history[index];
    if (previous >= 0) {
      const motion = std.smoothstep(MOTION_LOW, MOTION_HIGH, std.abs(normalized - previous));
      filtered = std.mix(previous, normalized, std.mix(TEMPORAL_ALPHA, MOTION_ALPHA, motion));
    }
  }

  depthPrepareLayout.$.history[index] = filtered;
});

function texelIndex(coord: d.v2i, size: d.v2i): number {
  'use gpu';
  const clamped = std.clamp(coord, d.vec2i(0), size - 1);
  return d.u32(clamped.y) * d.u32(size.x) + d.u32(clamped.x);
}

function depthTexelAt(coord: d.v2i, size: d.v2i): number {
  'use gpu';
  const rect = surfaceLayout.$.params.contentRect;
  const low = d.vec2i(std.ceil(rect.xy * d.vec2f(size) - 0.5));
  const high = d.vec2i(std.ceil(rect.zw * d.vec2f(size) - 0.5)) - 1;
  return surfaceLayout.$.depth[texelIndex(std.clamp(coord, low, high), size)];
}

function depthNeighborAt(coord: d.v2i, size: d.v2i, center: number): number {
  'use gpu';
  const value = depthTexelAt(coord, size);
  return std.select(center, value, value >= 0);
}

function gentlerDelta(backward: number, forward: number): number {
  'use gpu';
  const back = std.abs(backward);
  const front = std.abs(forward);
  return (backward * front + forward * back) / std.max(back + front, 0.000000001);
}

function surfaceSlope(gradient: d.v2f): d.v2f {
  'use gpu';
  const steepness = std.max(std.length(gradient), 0.000000001);
  const shrunk = std.sqrt(std.max(steepness * steepness - GRADIENT_NOISE_ENERGY, 0));
  const ceiling = GRADIENT_LIMIT * std.tanh(shrunk / GRADIENT_LIMIT);
  return gradient * (ceiling / steepness);
}

/** Derives the surface slope and a height-field occlusion term from the depth field */
export const surfaceKernel = tgpu.computeFn({
  in: { gid: d.builtin.globalInvocationId },
  workgroupSize: [SURFACE_WORKGROUP_SIZE, SURFACE_WORKGROUP_SIZE],
})(({ gid }) => {
  'use gpu';
  const size = d.vec2i(surfaceLayout.$.params.outputSize);
  const coord = d.vec2i(gid.xy);
  if (coord.x >= size.x || coord.y >= size.y) {
    return;
  }

  const uv = (d.vec2f(coord) + 0.5) / d.vec2f(size);
  const rect = surfaceLayout.$.params.contentRect;
  if (uv.x < rect.x || uv.y < rect.y || uv.x >= rect.z || uv.y >= rect.w) {
    std.textureStore(surfaceLayout.$.surface, d.vec2u(gid.xy), d.vec4f(0, 0, 1, -1));
    return;
  }
  const center = depthTexelAt(coord, size);
  if (center < 0) {
    std.textureStore(surfaceLayout.$.surface, d.vec2u(gid.xy), d.vec4f(0, 0, 1, -1));
    return;
  }
  const left = depthNeighborAt(coord + d.vec2i(GRADIENT_BACK, 0), size, center);
  const right = depthNeighborAt(coord + d.vec2i(GRADIENT_RADIUS, 0), size, center);
  const up = depthNeighborAt(coord + d.vec2i(0, GRADIENT_BACK), size, center);
  const down = depthNeighborAt(coord + d.vec2i(0, GRADIENT_RADIUS), size, center);
  const gradient = surfaceSlope(
    d.vec2f(gentlerDelta(center - left, right - center), gentlerDelta(center - up, down - center)) /
      d.f32(GRADIENT_RADIUS),
  );

  let occlusion = d.f32(0);
  for (const radius of tgpu.unroll(OCCLUSION_RADII)) {
    for (const stepY of tgpu.unroll(RING_OFFSETS)) {
      for (const stepX of tgpu.unroll(RING_OFFSETS)) {
        if (stepX !== 0 || stepY !== 0) {
          const neighbor = depthNeighborAt(coord + d.vec2i(stepX * radius, stepY * radius), size, center);
          const difference = neighbor - center;
          const contact = 1 - std.saturate(std.abs(difference) / OCCLUSION_RANGE);
          const cleared = std.max(difference - OCCLUSION_FLOOR, 0);
          occlusion += std.saturate(cleared / OCCLUSION_SCALE) * contact;
        }
      }
    }
  }

  std.textureStore(
    surfaceLayout.$.surface,
    d.vec2u(gid.xy),
    d.vec4f(gradient, 1 - std.saturate(occlusion / d.f32(OCCLUSION_TAPS)), center),
  );
});

function surfaceZ(depth: number): number {
  'use gpu';
  return std.mix(d.f32(SURFACE_FAR_Z), d.f32(NEAR_Z), depth);
}

function shadowZ(depth: number): number {
  'use gpu';
  return std.mix(d.f32(SHADOW_FAR_Z), d.f32(NEAR_Z), depth);
}

function depthAt(uv: d.v2f): number {
  'use gpu';
  return std.textureSampleLevel(relightLayout.$.surface, relightLayout.$.sampler, uv, 0).w;
}

function modelUvAt(uv: d.v2f): d.v2f {
  'use gpu';
  return (relightLayout.$.params.displayToModel * d.vec3f(uv, 1)).xy;
}
function cameraUvAt(uv: d.v2f): d.v2f {
  'use gpu';
  return (relightLayout.$.params.displayToImage * d.vec3f(uv, 1)).xy;
}
function displayDepthAt(uv: d.v2f): number {
  'use gpu';
  const modelUV = modelUvAt(uv);
  const rect = relightLayout.$.params.contentRect;
  if (modelUV.x < rect.x || modelUV.y < rect.y || modelUV.x >= rect.z || modelUV.y >= rect.w) return d.f32(-1);
  return depthAt(modelUV);
}
function worldDepthAt(xy: d.v2f): number {
  'use gpu';
  return displayDepthAt(xy / relightLayout.$.params.aspectScale + 0.5);
}

function dither(uv: d.v2f): number {
  'use gpu';
  const point = uv * 1024;
  return std.fract(52.9829189 * std.fract(0.06711056 * point.x + 0.00583715 * point.y));
}

function shadowFactor(origin: d.v3f, lightDirection: d.v3f, reach: number, jitter: number, lightZ: number, softness: number): number {
  'use gpu';
  const stride = reach / d.f32(SHADOW_STEPS);
  const baselineTravel = reach * (SHADOW_BASELINE / SHADOW_SPAN);
  const trailProbe = origin - lightDirection * baselineTravel;
  const trailDepth = worldDepthAt(trailProbe.xy);
  let receiverRise = d.f32(0);
  if (trailDepth >= 0) receiverRise = std.max(origin.z - shadowZ(trailDepth) - baselineTravel * lightDirection.z, d.f32(0));
  const risePerTravel = receiverRise / std.max(baselineTravel, 0.00001);

  let occlusion = d.f32(0);
  for (const step of std.range(SHADOW_STEPS)) {
    const travel = (d.f32(step) + jitter) * stride;
    const probe = origin + lightDirection * travel;
    const sampleDepth = worldDepthAt(probe.xy);
    if (sampleDepth < 0) continue;
    const sampleZ = shadowZ(sampleDepth);
    const difference = sampleZ - probe.z;
    const bias = SHADOW_BIAS + travel * (SHADOW_SLOPE_BIAS + risePerTravel);
    const thickness = SHADOW_THICKNESS * (1 + (travel / SHADOW_SPAN) * SHADOW_THICKNESS_GROWTH);
    if (difference > bias && difference < thickness) {
      const behindLight =
        1 - std.saturate((sampleZ - lightZ) / SHADOW_FRONT_FADE);
      occlusion += std.saturate((difference - bias) / (SHADOW_SOFTNESS * std.max(softness, 0.05))) * behindLight;
      // Remaining terms are nonnegative and the final shadow is already zero.
      if (occlusion >= SHADOW_STEPS / SHADOW_GAIN) break;
    }
  }
  return 1 - std.saturate((occlusion / d.f32(SHADOW_STEPS)) * SHADOW_GAIN);
}

function depthRamp(value: number): d.v3f {
  'use gpu';
  const cold = d.vec3f(0.03, 0.02, 0.12);
  const middle = d.vec3f(0.11, 0.45, 0.94);
  const warm = d.vec3f(0.85, 0.36, 0.96);
  const hot = d.vec3f(0.97, 0.97, 0.87);
  if (value < 0.4) {
    return std.mix(cold, middle, value / 0.4);
  }
  if (value < 0.75) {
    return std.mix(middle, warm, (value - 0.4) / 0.35);
  }
  return std.mix(warm, hot, (value - 0.75) / 0.25);
}

function bulbRadius(lightZ: number): number {
  'use gpu';
  return BULB_WORLD_RADIUS * ((BULB_CAMERA_Z - BULB_REFERENCE_Z) / std.max(BULB_CAMERA_Z - lightZ, 0.1));
}
function bulbExposure(position: d.v3f, radius: number): number {
  'use gpu';
  let open = d.f32(0);
  for (const stepY of tgpu.unroll(RING_OFFSETS)) {
    for (const stepX of tgpu.unroll(RING_OFFSETS)) {
      const probe = position.xy + d.vec2f(stepX, stepY) * (radius * BULB_SAMPLE_SPREAD);
      const depth = worldDepthAt(probe);
      if (depth < 0) open += 1;
      else open += std.smoothstep(d.f32(0), BULB_SOURCE_SOFTNESS, position.z - surfaceZ(depth));
    }
  }
  return open / d.f32(BULB_SAMPLES);
}
function bulbSurface(xy: d.v2f, position: d.v3f, tint: d.v3f, depth: number): d.v4f {
  'use gpu';
  const radius = bulbRadius(position.z);
  const spread = std.length(xy - position.xy) / radius;
  const limb = std.saturate(spread);
  const dome = std.sqrt(std.max(1 - limb * limb, d.f32(0)));
  const facing = dome * dome;
  const front = position.z + BULB_WORLD_RADIUS * dome;
  const solid = std.smoothstep(d.f32(0), BULB_OCCLUSION_SOFTNESS, front - surfaceZ(depth));
  const delta = xy - position.xy;
  const radial = std.abs(delta) / std.max(std.length(delta), 0.00001);
  const pixelSpan = relightLayout.$.params.aspectScale / relightLayout.$.params.viewportSize;
  const derivative = std.dot(radial, pixelSpan) / radius;
  const edge = std.clamp(derivative * BULB_EDGE, BULB_EDGE_FLOOR, BULB_EDGE_LIMIT);
  const coverage = (1 - std.smoothstep(1 - edge, 1 + edge, spread)) * solid;
  const hue = std.mix(tint, d.vec3f(1), facing * facing);
  return d.vec4f(hue * (BULB_CORE * std.mix(d.f32(BULB_LIMB), d.f32(1), facing)), coverage);
}
function compress(value: number): number {
  'use gpu';
  return (value * (value / (WHITE_POINT * WHITE_POINT) + 1)) / (value + 1);
}

function tonemap(color: d.v3f): d.v3f {
  'use gpu';
  const luminance = std.max(std.dot(color, LUMINANCE_WEIGHTS), d.f32(0.0001));
  const mapped = compress(luminance);
  const shoulder = color / d.vec3f(WHITE_POINT * WHITE_POINT) + d.vec3f(1);
  const perChannel = (color * shoulder) / (color + d.vec3f(1));
  const bleach = std.pow(std.saturate(mapped), d.f32(HIGHLIGHT_BLEACH));
  return std.saturate(std.mix(color * (mapped / luminance), perChannel, bleach));
}

export const relightFragment = tgpu.fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })(({ uv }) => {
  'use gpu';
  const p = relightLayout.$.params;
  const cameraUV = cameraUvAt(uv);
  if (cameraUV.x < 0 || cameraUV.y < 0 || cameraUV.x > 1 || cameraUV.y > 1) return d.vec4f(0, 0, 0, 1);
  const cameraColor = std.saturate(std.textureSampleBaseClampToEdge(relightFrameLayout.$.frame, relightLayout.$.sampler, cameraUV).rgb);
  if (p.mode === RelightMode.CAMERA || (p.mode === RelightMode.RELIT && p.lightCount === 0)) return d.vec4f(cameraColor, 1);
  const modelUV = modelUvAt(uv);
  const rect = p.contentRect;
  if (modelUV.x < rect.x || modelUV.y < rect.y || modelUV.x >= rect.z || modelUV.y >= rect.w) return d.vec4f(cameraColor, 1);
  const surface = std.textureSampleLevel(relightLayout.$.surface, relightLayout.$.sampler, modelUV, 0);
  if (surface.w < 0) return d.vec4f(cameraColor, 1);
  if (p.mode === RelightMode.DEPTH) return d.vec4f(depthRamp(std.saturate(surface.w)), 1);
  // Gradient stored in model UV axes. Transform the slope covector into
  // centered, short-side display units, including device rotation/mirroring.
  const m = p.displayToModel;
  const slopeModel = surface.xy * (p.relief * RELIEF_SCALE);
  const slope = d.vec2f(std.dot(slopeModel, m.columns[0].xy) / p.aspectScale.x, std.dot(slopeModel, m.columns[1].xy) / p.aspectScale.y);
  const tilt = d.vec2f(0) - slope / (1 + std.length(slope) * SLOPE_COMPRESSION);
  const normal = std.normalize(d.vec3f(tilt, 1));
  if (p.mode === RelightMode.NORMALS) return d.vec4f(normal * 0.5 + 0.5, 1);
  const centered = (uv - 0.5) * p.aspectScale;
  const position = d.vec3f(centered, surfaceZ(surface.w));
  const noise = dither(uv);
  const occlusion = std.mix(d.f32(1), surface.z, p.occlusion);
  const albedo = std.pow(cameraColor, d.vec3f(GAMMA));
  let lit = albedo * AMBIENT_FILL * (p.exposure * occlusion);
  for (let i = d.u32(0); i < p.lightCount; i++) {
    const light = relightLayout.$.lights[i];
    let contribution = d.vec3f(0);
    const sampleCount = std.select(d.u32(1), d.u32(9), light.kind === 2);
    for (let sample = d.u32(0); sample < sampleCount; sample++) {
      const source = light.samples[sample].xyz;
      const toLight = source - position;
      const distance = std.max(std.length(toLight), 0.0001);
      const direction = toLight / distance;
      const spread = distance / LIGHT_RADIUS;
      const falloff = 1 / (1 + spread * spread);
      const wrapped = std.saturate((std.dot(normal, direction) + LIGHT_WRAP) / (1 + LIGHT_WRAP));
      let emission = d.f32(1);
      if (light.kind === 1) {
        const outer = std.cos(light.coneAngleDeg * 0.5 * (3.141592653589793 / 180));
        const inner = std.mix(outer, d.f32(1), std.clamp(light.softness, 0.001, 1));
        emission = std.smoothstep(outer, inner, std.dot(light.direction.xyz, -direction));
      }
      if (light.kind === 2) emission = std.max(std.dot(light.direction.xyz, -direction), d.f32(0));
      // Strictly dark source samples cannot affect diffuse or specular terms.
      if (emission <= 0) continue;
      let shadow = d.f32(1);
      if (p.shadow > 0) {
        const origin = d.vec3f(centered, shadowZ(surface.w));
        const shadowToLight = source - origin;
        const shadowDistance = std.max(std.length(shadowToLight), 0.0001);
        const reach = shadowDistance * (SHADOW_SPAN / std.max(std.length(shadowToLight.xy), d.f32(SHADOW_SPAN)));
        shadow = std.mix(d.f32(1), shadowFactor(origin, shadowToLight / shadowDistance, reach, noise, source.z, std.max(light.softness * 2, 0.05)), p.shadow);
      }
      const halfDirection = std.normalize(direction + d.vec3f(0, 0, 1));
      const lobe = std.pow(std.saturate(std.dot(normal, halfDirection)), d.f32(SPECULAR_POWER));
      const grazing = std.pow(1 - std.saturate(normal.z), d.f32(5));
      const highlight = lobe * (SPECULAR_F0 + (1 - SPECULAR_F0) * grazing);
      contribution += (albedo * light.color.rgb * (wrapped * wrapped) + light.color.rgb * (highlight * occlusion * p.specular)) * (falloff * shadow * emission * light.intensity);
    }
    lit += contribution / d.f32(sampleCount);
  }
  if (p.showBulbs !== 0) {
    for (let i = d.u32(0); i < p.lightCount; i++) {
      const light = relightLayout.$.lights[i];
      const presence = std.saturate(light.intensity / BULB_ONSET);
      const bulb = bulbSurface(centered, light.position.xyz, light.color.rgb, surface.w);
      lit = std.mix(lit, bulb.xyz * presence, bulb.w * presence);
      const radii = std.length(centered - light.position.xy) / bulbRadius(light.position.z);
      const glow = std.exp(0 - radii / BULB_HALO_SPAN) * BULB_HALO + std.exp(0 - radii / BULB_VEIL_SPAN) * BULB_VEIL;
      lit += light.color.rgb * (glow * bulbExposure(light.position.xyz, bulbRadius(light.position.z)) * presence);
    }
  }
  const display = std.pow(tonemap(lit), d.vec3f(1 / GAMMA));
  return d.vec4f(display + (noise - 0.5) * DITHER_STEP, 1);
});
