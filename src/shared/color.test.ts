import { describe, expect, it } from 'vitest';
import { hexToLinearRGB, linearRGBToHex, srgbToLinear } from './color';

describe('document linear sRGB', () => {
  it('decodes UI bytes before sending RGB to native', () => {
    const rgb = hexToLinearRGB('#808080');
    expect(rgb?.[0]).toBeCloseTo(0.2158605, 6);
    expect(srgbToLinear(0.04)).toBeCloseTo(0.04 / 12.92);
    expect(rgb && linearRGBToHex(rgb)).toBe('#808080');
  });
  it('round trips arbitrary colors and rejects partial/invalid input', () => {
    for (const hex of ['#000000', '#FFFFFF', '#123ABC', '#F70198']) expect(linearRGBToHex(hexToLinearRGB(hex)!)).toBe(hex);
    for (const value of ['#ABC', '#GGGGGG', '1234567', '']) expect(hexToLinearRGB(value)).toBeNull();
  });
});
