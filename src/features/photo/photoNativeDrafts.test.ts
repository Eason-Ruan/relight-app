import {describe, expect, it} from 'vitest';
import {createPhotoLight, photoAreaDimensions, photoLightColorHex, photoNativeDrafts} from './photoNativeDrafts';
import type {PhotoLight} from '../../integration/PhotoLighting';
const original: PhotoLight = {id: 'area-1', kind: 'area', u: 0.2, v: 0.7, zPreview: 0.8, rgb: [0.5, 0.8, 1], intensity: 3.5};

describe('photo native draft boundary', () => {
  it('adds every kind at image centre with photo dimensions and a 45 degree spot', () => {
    const lights = (['area', 'point', 'spot'] as const).map(createPhotoLight);
    expect(new Set(lights.map(light => light.id)).size).toBe(3);
    for (const light of lights) expect(light).toMatchObject({u: 0.5, v: 0.5, zPreview: 1, enabled: true});
    expect(photoNativeDrafts(lights)[0]).toMatchObject({areaWidth: 0.3, areaHeight: 0.2});
    expect(photoNativeDrafts(lights)[2]).toMatchObject({coneAngleDeg: 45});
  });
  it('keeps UV geometry separate from metres and converts display RGB once', () => {
    const [light] = photoNativeDrafts([original]);
    expect(light).toMatchObject({space: 'imageUV', kind: 'area', enabled: true, areaWidth: 0.3, areaHeight: 0.2, pose: {u: 0.2, v: 0.7, zPreview: 0.8}, intensityScale: 3.5, colorMode: 'rgb'});
    expect(light.colorInputRGB?.[0]).toBeCloseTo(0.21404114);
    expect(light.pose).not.toHaveProperty('positionM');
    expect(light).not.toHaveProperty('coneAngleDeg');
    expect(original.rgb).toEqual([0.5, 0.8, 1]);
  });
  it('preserves inactive lamps and temperature mode with kind-specific fields', () => {
    const [spot, point] = photoNativeDrafts([{...original, id: 'spot', kind: 'spot', enabled: false, colorTemperatureK: 8000, coneAngleDeg: 50, softness: 0.2}, {...original, id: 'point', kind: 'point'}]);
    expect(spot).toMatchObject({kind: 'spot', enabled: false, colorMode: 'temperature', colorTemperatureK: 8000, coneAngleDeg: 50, softness: 0.2});
    expect(spot).not.toHaveProperty('colorInputRGB');
    expect(spot).not.toHaveProperty('areaWidth');
    expect(point).not.toHaveProperty('areaHeight');
    expect(point).not.toHaveProperty('softness');
  });
  it('uses identical migrated legacy dimensions in sliders and native drafts', () => {
    for (const areaSize of [0, 0.7]) {
      const source = {...original, areaSize}, expected = Math.max(0.02, areaSize);
      expect(photoAreaDimensions(source)).toEqual({width: expected, height: expected});
      expect(photoNativeDrafts([source])[0]).toMatchObject({areaWidth: expected, areaHeight: expected});
    }
  });
  it('draws temperature swatches from Kelvin instead of the stored RGB fallback', () => {
    const source = {...original, rgb: [0, 1, 0] as const, colorTemperatureK: 2700};
    expect(photoLightColorHex(source)).toMatch(/^#ff/);
    expect(photoLightColorHex(source)).not.toBe('#00ff00');
    expect(photoLightColorHex({...source, colorTemperatureK: 8000})).toMatch(/ff$/);
  });
});
