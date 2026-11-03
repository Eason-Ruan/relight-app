import type { RGB } from '../../modules/spatial-relight/src/types';

export function srgbToLinear(value: number): number {
  const channel = Math.min(1, Math.max(0, value));
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}
export function linearToSrgb(value: number): number {
  const channel = Math.min(1, Math.max(0, value));
  return channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055;
}
export function hexToLinearRGB(input: string): RGB | null {
  const match = /^#?([a-f\d]{6})$/i.exec(input.trim());
  if (!match) return null;
  const value = Number.parseInt(match[1], 16);
  return [srgbToLinear((value >> 16) / 255), srgbToLinear(((value >> 8) & 255) / 255), srgbToLinear((value & 255) / 255)];
}
export function linearRGBToHex(rgb: RGB): string {
  return `#${rgb.map((value) => Math.round(linearToSrgb(value) * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}
