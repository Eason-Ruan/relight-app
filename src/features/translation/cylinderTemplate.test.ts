import {describe, expect, it} from 'vitest';
import type {LightDraft} from '../../../modules/spatial-relight/src/types';
import type {CylinderReference} from '../../core/models/cylinderTemplate';
import {captureCylinderTemplate, resolveCylinderTemplate} from './cylinderTemplate';
import {validateCylinderTemplate} from '../../core/models/validation';

const cylinder: CylinderReference = {
  space: 'arWorld',
  center: {x: 1, y: 2, z: 3},
  diameter: 1,
  height: 2,
  yaw: Math.PI / 2,
};
const original = {
  space: 'arWorld' as const,
  pose: {positionM: {x: 1, y: 2, z: 4}, orientationQuat: [0, 0, 0, 1] as const},
  colorMode: 'temperature' as const,
  colorTemperatureK: 4200,
  enabled: true,
  intensityScale: 1,
};
const lights: LightDraft[] = [
  {...original, lightId: 'spot', kind: 'spot', coneAngleDeg: 33, softness: 0.3, aimTarget: cylinder.center},
  {...original, lightId: 'area', kind: 'area', areaWidth: 0.35, areaHeight: 0.6, softness: 0.7},
  {...original, lightId: 'point', kind: 'point', enabled: false},
];
const source = captureCylinderTemplate(lights, cylinder, 0.75);
const same = (a: number, b: number) => expect(a).toBeCloseTo(b, 7);

describe('subject-relative template conversion', () => {
  it('round-trips emitter, aim, signed orientation, sizes, switches and intensity', () => {
    validateCylinderTemplate(source);
    const result = resolveCylinderTemplate(source, cylinder);
    expect(result.intensityLimited || result.geometryLimited).toBe(false);
    result.lights.forEach((l, i) => {
      if (l.space !== 'arWorld') throw new Error('Expected AR output');
      same(l.pose.positionM.x, 1);
      same(l.pose.positionM.y, 2);
      same(l.pose.positionM.z, 4);
      l.pose.orientationQuat.forEach((v, j) => same(v, lights[i].pose.orientationQuat[j]));
      same(l.intensityScale, 1);
      expect(l.enabled).toBe(i !== 2);
    });
    expect(result.lights[0].aimTarget).toEqual(cylinder.center);
    same(result.lights[1].areaWidth!, 0.35);
    same(result.lights[1].areaHeight!, 0.6);
  });
  it('scales width and height independently, recomputes from original nine-probe energy', () => {
    const changed = resolveCylinderTemplate(source, {...cylinder, height: 3, diameter: 2});
    const area = changed.lights[1];
    same(area.areaWidth!, 0.7);
    same(area.areaHeight!, 0.9);
    let falloff = 0;
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        falloff += 1 / (1 + (4 + ((i * 0.7) / 3) ** 2 + ((j * 0.9) / 3) ** 2) / 0.85 ** 2) / 9;
    same(area.intensityScale * falloff, source.lights[1].sourceFalloff);
    same(resolveCylinderTemplate(source, cylinder).lights[1].intensityScale, 1);
  });
  it('rotates explicit aim along with the emitter, globally limits only enabled trial lights', () => {
    const changed = resolveCylinderTemplate(
      source,
      {...cylinder, yaw: 0, diameter: 10},
      {lightIds: ['a', 'b', 'c']},
    );
    expect(changed.intensityLimited).toBe(true);
    expect(Math.max(...changed.lights.filter((l) => l.enabled).map((l) => l.intensityScale))).toBeCloseTo(4);
    const spot = changed.lights[0];
    if (spot.space !== 'arWorld') throw new Error('Expected AR output');
    same(spot.pose.positionM.x, -9);
    same(spot.pose.positionM.z, 3);
    expect(spot.aimTarget).toEqual(cylinder.center);
    expect(changed.lights.map((l) => l.lightId)).toEqual(['a', 'b', 'c']);
  });
  it('round-trips AR to portrait photo with an off-canvas emitter and back to AR', () => {
    const imageSize = {width: 1000, height: 2000};
    const photo: CylinderReference = {
      space: 'imageUV',
      center: {x: 0, y: 0, z: 0},
      diameter: 0.8,
      height: 1.6,
      yaw: 0,
    };
    const image = resolveCylinderTemplate(source, photo, {imageSize});
    expect(image.lights[0].space === 'imageUV' && image.lights[0].pose.u < 0).toBe(true);
    const captured = captureCylinderTemplate(image.lights, photo, 0.75, imageSize);
    const back = resolveCylinderTemplate(captured, cylinder);
    for (const l of back.lights) {
      if (l.space !== 'arWorld') throw new Error('Expected AR output');
      same(l.pose.positionM.z, 4);
      same(l.intensityScale, 1);
    }
  });
});
