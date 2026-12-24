// The natural logarithm and e to a power, the same to the last bit wherever Floor runs.
//
// As with `pow` (pow.ts), ECMAScript leaves the last bits of `Math.log` and `Math.exp` to
// the engine. These are the algorithms of `e_log.c` and `e_exp.c` in Sun's fdlibm, with an
// error below one in the last place.
//
// Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
// Developed at SunSoft, a Sun Microsystems, Inc. business.
// Permission to use, copy, modify, and distribute this software is freely granted,
// provided that this notice is preserved.

const f64 = new Float64Array(1);
const words = new Int32Array(f64.buffer);
const HIGH = new Uint8Array(new Uint16Array([1]).buffer)[0] ? 1 : 0; // which word is high, on this machine
/** The high 32 bits of x. */
const high = (x: number) => { f64[0] = x; return words[HIGH]; };
/** The number with these high 32 bits, and the low ones of `x`. */
const withHigh = (hi: number, x: number) => { f64[0] = x; words[HIGH] = hi; return f64[0]; };

const LN2_HI = 6.93147180369123816490e-01, LN2_LO = 1.90821492927058770002e-10;
const L = [6.666666666666735130e-01, 3.999999999940941908e-01, 2.857142874366239149e-01, 2.222219843214978396e-01, 1.818357216161805012e-01, 1.531383769920937332e-01, 1.479819860511658591e-01];
const P = [1.66666666666666019037e-01, -2.77777777770155933842e-03, 6.61375632143793436117e-05, -1.65339022054652515390e-06, 4.13813679705723846039e-08];
const INV_LN2 = 1.44269504088896338700e+00;

/** The logarithm of x to base ten. Of a power of ten it is exact: 1000 gives 3, where ln(1000) / ln(10) is a little less. */
export function log10(x: number): number {
  const y = log(x) / 2.302585092994045684, n = Math.round(y);
  return Number(`1e${n}`) === x ? n : y;
}

/** The natural logarithm of x. */
export function log(x: number): number {
  if (x === 0) return -Infinity;
  if (x < 0 || x !== x) return NaN;
  if (x === Infinity) return x;
  let k = 0;
  if (x < 2 ** -1022) { k -= 54; x *= 2 ** 54; }
  // x = 2^k * (1 + f), with 1 + f between sqrt(2)/2 and sqrt(2)
  let hx = high(x);
  k += (hx >> 20) - 1023;
  hx &= 0xfffff;
  const up = (hx + 0x95f64) & 0x100000;
  x = withHigh(hx | (up ^ 0x3ff00000), x);
  k += up >> 20;
  const f = x - 1;
  if ((0xfffff & (2 + hx)) < 3) { // |f| < 2^-20
    if (f === 0) return k === 0 ? 0 : k * LN2_HI + k * LN2_LO;
    const r = f * f * (0.5 - 0.33333333333333333 * f);
    return k === 0 ? f - r : k * LN2_HI - ((r - k * LN2_LO) - f);
  }
  const s = f / (2 + f), z = s * s, w = z * z;
  const t1 = w * (L[1] + w * (L[3] + w * L[5]));
  const t2 = z * (L[0] + w * (L[2] + w * (L[4] + w * L[6])));
  const r = t2 + t1;
  if (((hx - 0x6147a) | (0x6b851 - hx)) > 0) {
    const h = 0.5 * f * f;
    return k === 0 ? f - (h - s * (h + r)) : k * LN2_HI - ((h - (s * (h + r) + k * LN2_LO)) - f);
  }
  return k === 0 ? f - s * (f - r) : k * LN2_HI - ((s * (f - r) - k * LN2_LO) - f);
}

/** e to the power x. */
export function exp(x: number): number {
  if (x !== x) return x;
  if (x > 7.09782712893383973096e+02) return Infinity;
  if (x < -7.45133219101941108420e+02) return 0;
  const hx = high(x) & 0x7fffffff;
  let hi = 0, lo = 0, k = 0;
  if (hx > 0x3fd62e42) { // |x| > ln(2) / 2: x = k ln(2) + (hi - lo)
    if (hx < 0x3ff0a2b2) { // |x| < 1.5 ln(2)
      if (x === 1) return Math.E;
      k = x < 0 ? -1 : 1;
      hi = x - k * LN2_HI; lo = k * LN2_LO;
    } else {
      k = Math.trunc(INV_LN2 * x + (x < 0 ? -0.5 : 0.5));
      hi = x - k * LN2_HI; lo = k * LN2_LO;
    }
    x = hi - lo;
  } else if (hx < 0x3e300000) return 1 + x; // |x| < 2^-28
  const t = x * x;
  const c = x - t * (P[0] + t * (P[1] + t * (P[2] + t * (P[3] + t * P[4]))));
  if (k === 0) return 1 - ((x * c) / (c - 2) - x);
  const y = 1 - ((lo - (x * c) / (2 - c)) - hi);
  if (k === 1024) return y * 2 * 2 ** 1023;
  return k >= -1021 ? y * 2 ** k : y * 2 ** (k + 1000) * 2 ** -1000;
}
