import {expect, it} from 'vitest';
import {lightAngles, lightQuaternion} from './lightOrientation';

it.each([-90, 90])('keeps the area-light roll slider stable at pitch %i°', pitch => {
  for (const roll of [15, 55, 90, 135]) {
    const q = lightQuaternion({yaw: 25, pitch, roll});
    const display = lightAngles(q, roll);
    expect(display.yaw).toBeCloseTo(25);
    expect(display.roll).toBe(roll);
    const roundTrip = lightQuaternion(display);
    expect(Math.abs(q.reduce((dot, value, i) => dot + value * roundTrip[i], 0))).toBeCloseTo(1);
  }
});
