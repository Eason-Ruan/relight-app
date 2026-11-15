import {describe, expect, it} from 'vitest';
import {float16Bits, float16Value} from './runtimeCompatibility';

describe('Hermes float16 compatibility', () => {
  const view = new DataView(new ArrayBuffer(2));
  const reference = (value: number) => { view.setFloat16(0, value, true); return view.getUint16(0, true); };
  it('matches the native float16 encoding and decoding of every finite half value', () => {
    for (let bits = 0; bits < 65536; bits++) {
      view.setUint16(0, bits, true);
      const decoded = float16Value(bits), native = view.getFloat16(0, true);
      if (Number.isNaN(native)) { expect(Number.isNaN(decoded)).toBe(true); continue; }
      expect(Object.is(decoded, native)).toBe(true);
      expect(float16Bits(decoded)).toBe(reference(decoded));
    }
  });
  it('rounds halfway values to even, including subnormals, overflow and binary64 neighbors', () => {
    const epsilon = Number.EPSILON;
    const cases = [0,-0,Infinity,-Infinity,NaN,65504,65519,65520,2**-25,3*2**-25,
      2**-14 - 2**-25, 1+2**-11, 1+3*2**-11,
      1+2**-11-epsilon,1+2**-11+epsilon,1+3*2**-11-epsilon,1+3*2**-11+epsilon];
    for (const value of cases) {
      // IEEE-754 permits different NaN signs/payloads; finite encodings are exact.
      if (Number.isNaN(value)) { expect(Number.isNaN(float16Value(float16Bits(value)))).toBe(true); continue; }
      expect(float16Bits(value)).toBe(reference(value)); expect(float16Bits(-value)).toBe(reference(-value));
    }
    // Deterministic binary64 values probe precision that a float32 intermediate loses.
    let seed = 1234567;
    for (let i = 0; i < 100000; i++) {
      seed = (Math.imul(seed,1664525)+1013904223) >>> 0;
      const value = (seed / 2**32 - 0.5) * 2 ** ((i % 75) - 30);
      expect(float16Bits(value)).toBe(reference(value));
    }
  });
});
