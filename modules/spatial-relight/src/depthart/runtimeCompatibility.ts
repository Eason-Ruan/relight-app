/** Hermes v260318099 has TextDecoder, but no DataView float16 methods.
 * Install only in the explicitly injected technical runtime, before TypeGPU.
 * Convert directly from binary64, avoiding binary32 double-rounding errors. */
function roundTiesToEven(value: number): number {
  const low = Math.floor(value), fraction = value - low;
  return fraction > 0.5 || (fraction === 0.5 && low % 2 !== 0) ? low + 1 : low;
}
export function float16Bits(input: number): number {
  const value = +input;
  const sign = value < 0 || Object.is(value, -0) ? 0x8000 : 0;
  const absolute = Math.abs(value);
  if (Number.isNaN(absolute)) return 0x7e00;
  if (absolute >= 65520) return sign | 0x7c00;
  if (absolute < 2 ** -14) return sign | roundTiesToEven(absolute * 2 ** 24);
  let exponent = Math.floor(Math.log2(absolute));
  // log2 may round the predecessor of a power of two up to that power.
  if (2 ** exponent > absolute) exponent--;
  else if (2 ** (exponent + 1) <= absolute) exponent++;
  let significand = roundTiesToEven(absolute / 2 ** (exponent - 10));
  if (significand === 2048) { exponent++; significand = 1024; }
  return sign | ((exponent + 15) << 10) | (significand - 1024);
}
export function float16Value(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >>> 10) & 31, fraction = bits & 1023;
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  return exponent ? sign * (1 + fraction / 1024) * 2 ** (exponent - 15) : sign * fraction * 2 ** -24;
}
if (typeof DataView.prototype.setFloat16 !== 'function') {
  Object.defineProperty(DataView.prototype, 'setFloat16', {
    configurable: true, writable: true,
    value: function setFloat16(this: DataView, byteOffset: number, value: number, littleEndian = false): void {
      this.setUint16(byteOffset, float16Bits(value), littleEndian);
    },
  });
}
if (typeof DataView.prototype.getFloat16 !== 'function') {
  Object.defineProperty(DataView.prototype, 'getFloat16', {
    configurable: true, writable: true,
    value: function getFloat16(this: DataView, byteOffset: number, littleEndian = false): number {
      return float16Value(this.getUint16(byteOffset, littleEndian));
    },
  });
}
