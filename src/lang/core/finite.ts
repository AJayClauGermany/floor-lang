// Every number in Floor is a finite one. A calculation that is too large for a 64-bit float,
// or that has no answer, is an error, as dividing by zero is: an infinity would go on as if
// it were a number, and NaN isn't even equal to itself.

import { FloorError, type Loc } from "./errors.ts";

/** `x`, the result of a calculation. */
export function finite(x: number, loc?: Loc): number {
  if (Number.isFinite(x)) return x;
  throw new FloorError(Number.isNaN(x) ? "This calculation has no answer" : "This number is too large: the largest is about 1.8e308", loc);
}
