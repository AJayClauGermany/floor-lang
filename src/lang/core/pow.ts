// x to the power y, the same to the last bit wherever Floor runs.
//
// ECMAScript leaves the last bits of `Math.pow` to the engine, and other hosts' `pow`
// differ too, so a tick that uses one could give two hosts two results. This is the
// algorithm of `e_pow.c` in Sun's fdlibm: log2(x) in two parts, times y, then 2 to that
// power. The error is below 0.82 of the last place, and whole powers of whole numbers
// are exact while they fit. The WebAssembly module holds the same steps (wasm/math.ts), so
// change both or neither: tests/pow.test.ts compares them bit for bit.
//
// Copyright (C) 2004 by Sun Microsystems, Inc. All rights reserved.
// Permission to use, copy, modify, and distribute this software is freely granted,
// provided that this notice is preserved.

/** The constants of the algorithm, for both versions of it. */
export const POW = {
  // the bounds between its cases, where fdlibm compares high words
  hugeY: 2 ** 31 * (1 + 2 ** -20), vastY: 2 ** 64 * (1 + 2 ** -20), belowOne: 1 - 2 ** -21, aboveOne: 1 + 2 ** -20,
  // where x's mantissa is nearer to 1, to 1.5 or to 2
  to1: 1.2247457504272461, to15: 1.7320499420166016,
  third: 0.3333333333333333333333,
  // log2(x) = its series in s = (x - b) / (x + b), for b = 1 or 1.5
  L: [5.99999999999994648725e-01, 4.28571428578550184252e-01, 3.33333329818377432918e-01, 2.72728123808534006489e-01, 2.30660745775561754067e-01, 2.06975017800338417784e-01],
  cp: 9.61796693925975554329e-01, cpH: 9.61796700954437255859e-01, cpL: -7.02846165095275826516e-09, // 2 / (3 ln 2)
  dpH: 5.84962487220764160156e-01, dpL: 1.35003920212974897128e-08, // log2(1.5)
  ivln2: 1.44269504088896338700e+00, ivln2H: 1.44269502162933349609e+00, ivln2L: 1.92596299112661746887e-08, // 1 / ln 2
  // 2 to a power between -0.5 and 0.5
  P: [1.66666666666666019037e-01, -2.77777777770155933842e-03, 6.61375632143793436117e-05, -1.65339022054652515390e-06, 4.13813679705723846039e-08],
  ln2: 6.93147180559945286227e-01, ln2H: 6.93147182464599609375e-01, ln2L: -1.90465429995776804525e-09,
  over: 8.0085662595372944372e-17, // -(1024 - log2(the largest number + half its last place))
};

const f64 = new Float64Array(1);
const bits = new BigInt64Array(f64.buffer);
const words = new Int32Array(f64.buffer);
const HIGH = new Uint8Array(new Uint16Array([1]).buffer)[0] ? 1 : 0; // which word is high, on this machine
/** The high 32 bits of x. */
const high = (x: number) => { f64[0] = x; return words[HIGH]; };
/** x without its low 32 bits, so that the product of two such numbers is exact. */
const head = (x: number) => { f64[0] = x; words[1 - HIGH] = 0; return f64[0]; };
/** The number with these high 32 bits, and the low ones of `x`. */
const withHigh = (hi: number, x: number) => { f64[0] = x; words[HIGH] = hi; return f64[0]; };
/** 2 to a whole power in the range of normal numbers. */
const two = (n: number) => { bits[0] = BigInt(n + 1023) << 52n; return f64[0]; };

export function pow(x: number, y: number): number {
  const { L, P } = POW;
  if (y === 0) return 1;
  if (x !== x || y !== y) return NaN;
  const ax = Math.abs(x), ay = Math.abs(y), negative = Math.sign(x) < 0 || Object.is(x, -0);
  if (ay === Infinity) return ax === 1 ? NaN : ax > 1 === y > 0 ? Infinity : 0;
  if (y === 1) return x;
  if (y === -1) return 1 / x;
  if (y === 2) return x * x;
  if (y === 0.5 && !negative) return Math.sqrt(x);
  // the sign: a negative number has a power only for a whole y, and it is negative if y is odd
  let sign = 1;
  if (negative) {
    if (Math.trunc(y) === y) sign = Math.trunc(y * 0.5) === y * 0.5 ? 1 : -1;
    else if (ax !== 0 && ax !== Infinity) return NaN;
  }
  if (ax === 0 || ax === Infinity || ax === 1) return sign * (y < 0 ? 1 / ax : ax);

  // t1 + t2 = log2(ax), t1 with its low bits clear
  let t1: number, t2: number;
  if (ay >= POW.hugeY) {
    if (ay >= POW.vastY) return ax < 1 === y < 0 ? Infinity : 0;
    if (ax < POW.belowOne) return sign * (y < 0 ? Infinity : 0);
    if (ax >= POW.aboveOne) return sign * (y > 0 ? Infinity : 0);
    // ax is so near 1 that a few terms of the series do
    const t = ax - 1, w = t * t * (0.5 - t * (POW.third - t * 0.25));
    const u = POW.ivln2H * t, v = t * POW.ivln2L - w * POW.ivln2;
    t1 = head(u + v);
    t2 = v - (t1 - u);
  } else {
    // ax = m * 2^n, with m near 1 or 1.5
    let n = 0, m = ax;
    if (m < 2 ** -1022) { m *= 2 ** 53; n = -53; }
    n += (high(m) >> 20) - 1023;
    m = withHigh((high(m) & 0xfffff) | 0x3ff00000, m);
    const near15 = m >= POW.to1 && m < POW.to15;
    if (m >= POW.to15) { m *= 0.5; n += 1; }
    const b = near15 ? 1.5 : 1;
    // s = sH + sL = (m - b) / (m + b)
    const u = m - b, v = 1 / (m + b), s = u * v, sH = head(s);
    const tH = withHigh(((high(m) >> 1) | 0x20000000) + 0x80000 + (near15 ? 0x40000 : 0), 0), tL = m - (tH - b);
    const sL = v * ((u - sH * tH) - sH * tL);
    const s2 = s * s, h2 = sH * sH;
    const r = s2 * s2 * (L[0] + s2 * (L[1] + s2 * (L[2] + s2 * (L[3] + s2 * (L[4] + s2 * L[5]))))) + sL * (sH + s);
    const wH = head(3 + h2 + r), wL = r - ((wH - 3) - h2);
    const p = sH * wH, q = sL * wH + wL * s;
    const pH = head(p + q), pL = q - (pH - p);
    const zH = POW.cpH * pH, zL = POW.cpL * pH + pL * POW.cp + (near15 ? POW.dpL : 0), dH = near15 ? POW.dpH : 0;
    t1 = head(((zH + zL) + dH) + n);
    t2 = zL - (((t1 - n) - dH) - zH);
  }

  // z = pH + pL = y * log2(ax)
  const y1 = head(y), pL = (y - y1) * t1 + y * t2;
  let pH = y1 * t1;
  let z = pL + pH;
  if (z >= 1024 && (z > 1024 || pL + POW.over > z - pH)) return sign * Infinity;
  if (z <= -1075 && (z < -1075 || pL <= z - pH)) return sign * 0;
  // 2^z = 2^n * 2^(z - n)
  let n = 0;
  if (Math.abs(head(z)) > 0.5) { n = Math.trunc(head(z) + (z < 0 ? -0.5 : 0.5)); pH -= n; }
  const t = head(pL + pH), u = t * POW.ln2H, v = (pL - (t - pH)) * POW.ln2 + t * POW.ln2L;
  z = u + v;
  const w = v - (z - u), zz = z * z;
  const c = z - zz * (P[0] + zz * (P[1] + zz * (P[2] + zz * (P[3] + zz * P[4]))));
  z = 1 - ((z * c) / (c - 2) - (w + z * w) - z);
  // in two steps, as 2^n itself may not be a normal number; only the second can round
  const half = Math.floor(n / 2);
  return sign * z * two(half) * two(n - half);
}
