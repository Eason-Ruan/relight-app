import type {LightDraft} from '../../../modules/spatial-relight/src/types';
import type {PhotoLight} from '../../integration/PhotoLighting';
import {linearToSrgb,srgbToLinear} from '../../shared/color';

/** UI swatches use the same encoded black-body approximation as the native engine. */
export function photoLightDisplayRGB(light: PhotoLight): readonly [number, number, number] {
  if (light.colorTemperatureK === undefined) return light.rgb;
  const t = Math.max(2700, Math.min(8000, light.colorTemperatureK)) / 100;
  const clamp = (value: number) => Math.max(0, Math.min(255, value)) / 255;
  return [t <= 66 ? 1 : clamp(329.698727446 * Math.pow(t - 60, -0.1332047592)),
    clamp(t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492)),
    t >= 66 ? 1 : clamp(138.5177312231 * Math.log(t - 10) - 305.0447927307)];
}
export function photoLightColorHex(light: PhotoLight): string {
  return '#' + photoLightDisplayRGB(light).map(value => Math.round(value * 255).toString(16).padStart(2, '0')).join('');
}

export function photoAreaDimensions(light: PhotoLight) {
  const clamp = (value: number) => Math.max(0.02, Math.min(1, value));
  return {width: clamp(light.areaWidth ?? light.areaSize ?? 0.3), height: clamp(light.areaHeight ?? light.areaSize ?? 0.2)};
}

/** Photo sizes are fractions of the oriented source image's short edge. */
export function photoNativeDrafts(lights: readonly PhotoLight[]): LightDraft[] {
  return lights.map(light => ({lightId: light.id, space: 'imageUV',
    ...(light.kind === 'area' ? {kind: 'area' as const, areaWidth: photoAreaDimensions(light).width, areaHeight: photoAreaDimensions(light).height, softness: light.softness ?? 0.65} : light.kind === 'spot' ? {kind: 'spot' as const, coneAngleDeg: light.coneAngleDeg ?? 45, softness: light.softness ?? 0.65} : {kind: 'point' as const}),
    enabled: light.enabled !== false, ...(light.aimTarget ? {aimTarget:light.aimTarget} : {}),
    pose: {u: light.u, v: light.v, zPreview: light.zPreview, orientationQuat: light.orientationQuat ?? [0, 0, 0, 1]},
    ...(light.colorTemperatureK === undefined
      ? {colorMode: 'rgb' as const, colorInputRGB: light.rgb.map(srgbToLinear) as [number, number, number]}
      : {colorMode: 'temperature' as const, colorTemperatureK: light.colorTemperatureK}),
    intensityScale: light.intensity,
  }));
}

export function createPhotoLight(kind: PhotoLight['kind'], index: number): PhotoLight {
  return {id: `photo-${kind}-${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 8)}`, kind,
    u: 0.5, v: 0.5, zPreview: 1,
    enabled: true, intensity: 0.65, rgb: [1, 0.85, 0.67], colorTemperatureK: 4500,
    areaWidth: 0.3, areaHeight: 0.2, softness: 0.65, coneAngleDeg: 45, orientationQuat: [0, 0, 0, 1]};
}

/** Restore the editor's display RGB while retaining Kelvin as the editable input. */
export function photoLightsFromDrafts(drafts: readonly LightDraft[]): PhotoLight[] {
  return drafts.map(draft=>{
    if (draft.space!=='imageUV') throw new Error('照片需要图片坐标的灯光。');
    const rgb = draft.colorInputRGB;
    return {id:draft.lightId,kind:draft.kind??'point',u:draft.pose.u,v:draft.pose.v,zPreview:draft.pose.zPreview,
      orientationQuat:draft.pose.orientationQuat,enabled:draft.enabled??true,intensity:draft.intensityScale,
      rgb:rgb ? [linearToSrgb(rgb[0]),linearToSrgb(rgb[1]),linearToSrgb(rgb[2])] : [1,1,1],
      ...(draft.colorMode==='temperature' ? {colorTemperatureK:draft.colorTemperatureK} : {}),
      ...(draft.aimTarget ? {aimTarget:draft.aimTarget} : {}),
      ...(draft.kind==='area' ? {areaWidth:draft.areaWidth,areaHeight:draft.areaHeight,softness:draft.softness} : {}),
      ...(draft.kind==='spot' ? {coneAngleDeg:draft.coneAngleDeg,softness:draft.softness} : {})};
  });
}
