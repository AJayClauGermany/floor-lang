// Whole-number division, rounding down, and the remainder that goes with it:
// `a = b * div(a, b) + a % b`, and the remainder has the sign of `b`. So `-7 % 3` is 2,
// and a day number modulo 7 is a weekday before the first day too. As in Python and Lua.
// JavaScript's own `%` has the sign of `a`. wasm/math.ts holds the same steps.

/** `a % b`. The remainder of the sizes is exact, so only adding `b` to it can round. */
export function mod(a: number, b: number): number {
  const r = a % b;
  return r === 0 ? 0 : r < 0 !== b < 0 ? r + b : r;
}

/** `div(a, b)`: the largest whole number of times `b` that is at most `a`. */
export function div(a: number, b: number): number {
  // `a` without the remainder is a whole number of times `b`, but for rounding (+ 0: never -0)
  return Math.round((a - mod(a, b)) / b) + 0;
}
