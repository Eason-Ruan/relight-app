import React from 'react';
import {Pressable, Text, View} from 'react-native';
import Slider from '@react-native-community/slider';
import type {PhotoLight} from '../../integration/PhotoLighting';
import {lightAngles, lightQuaternion} from '../../shared/lightOrientation';
import {photoLightColorHex, photoLightDisplayRGB, photoAreaDimensions} from './photoNativeDrafts';
import {PHOTO_DEPTH_MIN, PHOTO_DEPTH_MAX} from '../../core/models/photoDepth';

export function photoLightAngles(light: PhotoLight) {
  const {yaw, pitch, roll} = lightAngles(light.orientationQuat ?? [0, 0, 0, 1]);
  return {horizontal: yaw, vertical: pitch, roll};
}
export function photoLightOrientation(horizontal: number, vertical: number, roll = 0): readonly [number, number, number, number] {
  return lightQuaternion({yaw: horizontal, pitch: vertical, roll});
}

export {createPhotoLight} from './photoNativeDrafts';
export function PhotoLightControls({light, onChange}: {light: PhotoLight; onChange(patch: Partial<PhotoLight>): void}) {
  const angles = photoLightAngles(light);
  return <View style={{gap: 8}}>
    <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}><View style={{width: 23, height: 23, borderRadius: 12, backgroundColor: photoLightColorHex(light), borderWidth: 1, borderColor: '#ADB8A3'}} /><Text style={{color: '#202A24'}}>{light.colorTemperatureK === undefined ? 'RGB' : `${light.colorTemperatureK} K`} · 当前灯色</Text></View>
    <PhotoControl label="强度" value={light.intensity} min={0} max={4} onChange={intensity => onChange({intensity})} />
    <PhotoControl label="水平位置" value={light.u} min={0} max={1} onChange={u => onChange({u})} />
    <PhotoControl label="垂直位置" value={light.v} min={0} max={1} onChange={v => onChange({v})} />
    <PhotoControl label="前后位置 / 原图短边" value={light.zPreview} min={PHOTO_DEPTH_MIN} max={PHOTO_DEPTH_MAX} onChange={zPreview => onChange({zPreview})} />
    <View style={{flexDirection: 'row', gap: 8}}>{(['temperature', 'rgb'] as const).map(mode => <Pressable key={mode} accessibilityRole="button" accessibilityState={{selected: (light.colorTemperatureK !== undefined) === (mode === 'temperature')}} onPress={() => onChange(mode === 'temperature' ? {colorTemperatureK: light.colorTemperatureK ?? 4500} : {rgb: photoLightDisplayRGB(light), colorTemperatureK: undefined})} style={{padding: 9, borderRadius: 10, backgroundColor: (light.colorTemperatureK !== undefined) === (mode === 'temperature') ? '#DDFB73' : '#E6EAE3'}}><Text>{mode === 'temperature' ? '色温' : 'RGB'}</Text></Pressable>)}</View>
    {light.colorTemperatureK !== undefined ? <PhotoControl label="色温 K" value={light.colorTemperatureK} min={2700} max={8000} onChange={colorTemperatureK => onChange({colorTemperatureK: Math.round(colorTemperatureK)})} /> : (['R', 'G', 'B'] as const).map((channel, index) => <PhotoControl key={channel} label={channel} value={light.rgb[index]} min={0} max={1} onChange={value => {const rgb = [...light.rgb] as [number, number, number]; rgb[index] = value; onChange({rgb, colorTemperatureK: undefined});}} />)}
    {light.kind !== 'point' ? <>
      <PhotoControl label="水平角度 °" value={angles.horizontal} min={-180} max={180} onChange={value => onChange({orientationQuat: photoLightOrientation(value, angles.vertical, angles.roll)})} />
      <PhotoControl label="俯仰角度 °" value={angles.vertical} min={-89} max={89} onChange={value => onChange({orientationQuat: photoLightOrientation(angles.horizontal, value, angles.roll)})} />
    </> : null}
    {light.kind === 'area' ? <>
      <PhotoControl label="旋转角度 °" value={angles.roll} min={-180} max={180} onChange={roll => onChange({orientationQuat: photoLightOrientation(angles.horizontal, angles.vertical, roll)})} />
      <PhotoControl label="矩形宽 / 原图短边" value={photoAreaDimensions(light).width} min={0.02} max={1} onChange={areaWidth => onChange({areaWidth})} />
      <PhotoControl label="矩形高 / 原图短边" value={photoAreaDimensions(light).height} min={0.02} max={1} onChange={areaHeight => onChange({areaHeight})} />
    </> : null}
    {light.kind === 'spot' ? <PhotoControl label="聚光全角 °" value={light.coneAngleDeg ?? 45} min={5} max={120} onChange={coneAngleDeg => onChange({coneAngleDeg})} /> : null}
    {light.kind !== 'point' ? <PhotoControl label="柔和度" value={light.softness ?? 0.65} min={0} max={1} display={`${Math.round((light.softness ?? 0.65) * 100)}%`} onChange={softness => onChange({softness})} /> : null}
  </View>;
}
function PhotoControl({label, value, min, max, display, onChange}: {label: string; value: number; min: number; max: number; display?: string; onChange(value: number): void}) {
  return <View><Text style={{color: '#202A24', fontSize: 12}}>{label} · {display ?? value.toFixed(max > 100 ? 0 : 2)}</Text><Slider accessible accessibilityRole="adjustable" accessibilityValue={{min, max, now: value, text: display ?? value.toFixed(max > 100 ? 0 : 2)}} accessibilityLabel={label} minimumValue={min} maximumValue={max} value={value} onValueChange={onChange} onSlidingComplete={onChange} minimumTrackTintColor="#819B32" maximumTrackTintColor="#D8DED4" thumbTintColor="#202A24" /></View>;
}
