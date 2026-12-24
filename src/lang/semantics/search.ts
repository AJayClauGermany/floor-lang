// Narrowing a search over integers, before trying values.
//
//   x in range(0, 200), y in range(0, 200), x + y = 10, x - y = 2
//
// Tried in turn, that is 40,000 pairs. But the first equation alone says that neither can
// be over 10, the second that x is at least 2, and with x = 6 only y = 4 is left. So each
// condition narrows the bounds of its variables, each narrower bound can narrow another
// condition's variables, and a value is tried only if every condition could still hold.
//
// This never decides that something is an answer. It leaves out values that some condition
// certainly rejects, and the query's own steps check the rest (interp.ts). To be certain it
// keeps to what whole numbers do exactly: + - * %, abs, and comparisons, where no operand or
// result can pass 2^53. A condition with anything else in it narrows nothing.
//
// It must not hide a failure either. A failing step counts only if the other conditions
// hold (`Interp.failed`), and what is left out here is rejected by a condition that can't
// itself fail. Where a list can't be worked out ahead, nothing is known about its variable.

import type { Expr } from "../core/model.ts";
import { FloorError } from "../core/errors.ts";
import { isPattern, patVars, refs, type Ctx, type Interp, type Step } from "./interp.ts";
import type { Tuple } from "./tuples.ts";
import { Builtin, type Env, type Value } from "./values.ts";

const MAX = Number.MAX_SAFE_INTEGER;
/** The most elements `range` makes (builtins.ts). */
export const RANGE = 100000;

/** An expression over whole numbers. `lo` and `hi` are scratch space: its bounds, while one condition is looked at. */
export interface Num { op: "num" | "var" | "+" | "-" | "*" | "%" | "abs" | "square"; v: number; l?: Num; r?: Num; lo: number; hi: number }

/** `within`: it is part of `x in range(from, to)`, so it says nothing where the range is too large, and fails. */
interface Cond { op: "=" | "!=" | "<" | "<="; l: Num; r: Num; vars: number[]; within?: [from: Num, to: Num] }

/** Where a step gets a variable's values from, if that can be known before the search starts. */
type Source =
  | { k: "range"; x: number; from: Num; to: Num }
  | { k: "list"; x: number }
  | { k: "rows"; cols: [x: number, col: number][] };

/** Bounds for each variable, if it is certainly a whole number. */
export interface Box { known: boolean[]; lo: number[]; hi: number[] }

/** What is known at one point of a search. */
export interface Bounds extends Box {
  /** Lists worked out when the search started, by step. */
  lists: Map<number, Value[]>;
}

/** An expression over whole numbers, or null if it is something else. `variable`: a variable's index, `builtin`: is this name that built-in function? */
export function numeric(e: Expr, variable: (name: string) => number | undefined, builtin: (e: Expr, name: string) => boolean): Num | null {
  const num = (e: Expr) => numeric(e, variable, builtin);
  const make = (op: Num["op"], l?: Num | null, r?: Num | null, v = 0): Num | null => (l === null || r === null ? null : { op, v, l, r, lo: v, hi: v });
  switch (e.k) {
    case "num": return Number.isSafeInteger(e.v) ? make("num", undefined, undefined, e.v) : null;
    case "var": { const x = variable(e.name); return x === undefined ? null : make("var", undefined, undefined, x); }
    case "unary": return e.op === "-" ? make("-", make("num"), num(e.e)) : null;
    case "binary":
      if (e.op === "*" && e.l.k === "var" && e.r.k === "var" && e.l.name === e.r.name) return make("square", num(e.l));
      return e.op === "+" || e.op === "-" || e.op === "*" || e.op === "%" ? make(e.op, num(e.l), num(e.r)) : null;
    case "call": return e.args.length === 1 && builtin(e.fn, "abs") ? make("abs", num(e.args[0])) : null;
    default: return null;
  }
}

export class Search {
  private names: string[] = [];
  private conds: Cond[] = [];
  private sources: (Source | undefined)[] = [];
  /** By step: the variables it gives a value. */
  private gives: number[][] = [];
  /** By step: the conditions on its variables that a later step's variable is also in. */
  private next: Cond[][] = [];
  /** By variable: the conditions it is in. */
  private uses: Cond[][] = [];
  private constructor(readonly start: number) {}

  /** The narrowing a planned query can use, if any; `bound` are the names it starts with. */
  static of(steps: Step[], bound: ReadonlySet<string>, interp: Interp): Search | undefined {
    if (!steps.some((s) => s.k === "in" || s.k === "atom")) return undefined;
    const names: string[] = [];
    const index = (n: string) => { let i = names.indexOf(n); if (i < 0) { i = names.length; names.push(n); } return i; };
    const local = new Set(bound);
    const given = steps.map((s) => {
      const out = new Set<string>();
      if (s.k === "atom") s.args.forEach((a) => isPattern(a) && patVars(a, out));
      else if (s.k === "in" || (s.k === "bind" && !s.solve)) patVars(s.pat, out);
      else if (s.k === "bind") refs(s.pat, out);
      const fresh = [...out].filter((n) => !local.has(n));
      fresh.forEach((n) => local.add(n));
      return fresh;
    });
    const builtin = (e: Expr, name: string) => {
      if (e.k !== "var" || local.has(e.name)) return false;
      const f = interp.globals.get(e.name);
      return f instanceof Builtin && f.name === name;
    };
    const num = (e: Expr) => numeric(e, (n) => (local.has(n) ? index(n) : undefined), builtin);
    const vars = (n: Num, out = new Set<number>()): Set<number> => {
      if (n.op === "var") out.add(n.v);
      if (n.l) vars(n.l, out);
      if (n.r) vars(n.r, out);
      return out;
    };
    const cond = (op: Cond["op"], l: Num | null, r: Num | null): Cond | undefined => (l && r ? { op, l, r, vars: [...vars(r, vars(l))] } : undefined);
    const read = (e: Expr, yes = true): Cond | undefined => {
      if (e.k === "unary" && e.op === "not") return read(e.e, !yes);
      if (e.k !== "binary") return undefined;
      const [l, r] = e.op === ">" ? [e.r, e.l] : [e.l, e.r];
      if (e.op === "==") return cond(yes ? "=" : "!=", num(l), num(r));
      if (e.op !== "<" && e.op !== ">") return undefined;
      return yes ? cond("<", num(l), num(r)) : cond("<=", num(r), num(l)); // not l < r
    };
    const at: { c: Cond; step: number }[] = [];
    steps.forEach((s, i) => {
      const c = s.k === "guard" ? read(s.e) : s.k === "bind" ? cond("=", num(s.pat), num(s.e)) : undefined;
      if (c?.vars.length) at.push({ c, step: i });
    });
    // the ends of a range are conditions too: on its own, if the variable has a value by then,
    // or else as far as they pass on what another condition says of that variable
    const links: typeof at = [];
    steps.forEach((s, i) => {
      if (s.k !== "in" || s.pat.k !== "var" || s.e.k !== "call" || s.e.args.length !== 2 || !builtin(s.e.fn, "range")) return;
      const x = num(s.pat), from = num(s.e.args[0]), to = num(s.e.args[1]);
      if (!from || !to) return;
      for (const c of [cond("<=", from, x), cond("<", x, to)]) (given[i].length ? links : at).push({ c: { ...c!, within: [from, to] }, step: i });
    });
    if (!at.length) return undefined;
    for (let more = true; more;) {
      more = false;
      for (const l of links) if (l.c.vars.length > 1 && !at.includes(l) && at.some(({ c }) => c.vars.some((x) => given[l.step].includes(names[x])))) { at.push(l); more = true; }
    }
    // what bounds are of use for: variables in a condition, or in the ends of a range
    const used = new Set(at.flatMap(({ c }) => c.vars));
    for (const s of steps) if (s.k === "in" && s.e.k === "call" && builtin(s.e.fn, "range")) for (const a of s.e.args) { const n = num(a); if (n) vars(n, used); }

    // the step that gives each variable its value; -1 if it has one from the start
    const by = (x: number) => given.findIndex((g) => g.includes(names[x]));
    const source = (s: Step, i: number, start: number): Source | undefined => {
      /** Can this be worked out before the search starts? */
      const ahead = (e: Expr) => [...refs(e)].every((n) => !local.has(n) || by(index(n)) < start);
      if (s.k === "in" && s.pat.k === "var") {
        const x = index(s.pat.name);
        if (s.e.k === "call" && s.e.args.length === 2 && builtin(s.e.fn, "range")) {
          const from = num(s.e.args[0]), to = num(s.e.args[1]);
          if (from && to) return { k: "range", x, from, to };
        }
        return used.has(x) && ahead(s.e) ? { k: "list", x } : undefined;
      }
      if (s.k !== "atom") return undefined;
      // only if no column is looked up by a value the search finds: it would list the relation every time
      if (!s.args.every((a) => a.k === "wild" || ahead(a) || (a.k === "var" && by(index(a.name)) === i))) return undefined;
      const cols = s.args.flatMap((a, col): [number, number][] => (a.k === "var" && by(index(a.name)) === i && used.has(index(a.name)) ? [[index(a.name), col]] : []));
      return cols.length ? { k: "rows", cols } : undefined;
    };
    const srcVars = (s?: Source) => (!s ? [] : s.k === "rows" ? s.cols.map(([x]) => x) : [s.x]);
    // start at the first step that has something to gain: a range is cut short by any condition on
    // its variable, anything else by a condition with a variable that a later step looks for
    const start = steps.findIndex((s, i) => {
      const src = source(s, i, i);
      return srcVars(src).some((x) => at.some(({ c, step }) => step > i && c.vars.includes(x) && (src!.k === "range"
        || c.vars.some((y) => { const j = by(y); return j > i && srcVars(source(steps[j], j, i)).includes(y); }))));
    });
    if (start < 0) return undefined;

    const out = new Search(start);
    out.names = names;
    out.sources = steps.map((s, i) => (i < start ? undefined : source(s, i, start)));
    out.conds = at.filter((a) => a.step >= start).map((a) => a.c);
    out.uses = names.map((_, x) => out.conds.filter((c) => c.vars.includes(x)));
    out.gives = given.map((g) => g.filter((n) => names.includes(n)).map(index));
    out.next = out.gives.map((g, i) => out.conds.filter((c) => c.vars.some((x) => g.includes(x)) && c.vars.some((x) => by(x) > i)));
    return out;
  }

  /** What is known when the search starts, or null if there certainly is no answer. */
  begin(steps: Step[], env: Env, ctx: Ctx, interp: Interp): Bounds | null {
    const b: Bounds = { known: [], lo: [], hi: [], lists: new Map() };
    this.names.forEach((n, x) => this.set(b, x, env.get(n)));
    const within = (x: number, lo: number, hi: number) => {
      b.lo[x] = b.known[x] ? Math.max(b.lo[x], lo) : lo;
      b.hi[x] = b.known[x] ? Math.min(b.hi[x], hi) : hi;
      b.known[x] = true;
      return b.lo[x] <= b.hi[x];
    };
    for (let i = this.start; i < steps.length; i++) {
      const src = this.sources[i], s = steps[i];
      if (src?.k === "range") {
        if (!forward(src.from, b) || !forward(src.to, b) || src.to.hi - src.from.lo > RANGE) continue;
        if (!within(src.x, src.from.lo, src.to.hi - 1)) return null;
      } else if (src?.k === "list" && s.k === "in") {
        const xs = attempt(() => interp.eval(s.e, env, ctx));
        if (!Array.isArray(xs)) continue;
        b.lists.set(i, xs);
        const box = bounds(xs, (v) => v);
        if (box && !within(src.x, box[0], box[1])) return null;
      } else if (src?.k === "rows" && s.k === "atom") {
        const rows = attempt(() => interp.rows(s, env, ctx));
        if (!rows) continue;
        for (const [x, col] of src.cols) {
          const box = bounds(rows, (t) => t[col]);
          if (box && !within(x, box[0], box[1])) return null;
        }
      } else if (s.k === "bind" && !s.solve && s.pat.k === "var" && this.gives[i].length) {
        // z = x + y has the bounds of x + y
        const x = this.gives[i][0], c = this.conds.find((c) => c.op === "=" && c.l.op === "var" && c.l.v === x);
        if (c && forward(c.r, b)) within(x, c.r.lo, c.r.hi);
      }
    }
    return this.narrow(b, this.conds) ? b : null;
  }

  /** What is known once step `i` has given its variables these values, or null if no answer can follow. */
  after(b: Bounds, i: number, env: Env): Bounds | null {
    const conds = this.next[i];
    if (!conds.length) return b;
    const out: Bounds = { known: b.known.slice(), lo: b.lo.slice(), hi: b.hi.slice(), lists: b.lists };
    for (const x of this.gives[i]) this.set(out, x, env.get(this.names[x]));
    return this.narrow(out, conds) ? out : null;
  }

  /** The values step `i` should try, if its variable has bounds: `[from, to]` for `range`, whose elements start at `first`. */
  range(b: Bounds, i: number): { first: number; from: number; to: number } | undefined {
    const s = this.sources[i];
    if (s?.k !== "range" || !b.known[s.x] || !forward(s.from, b) || !forward(s.to, b)) return undefined;
    if (s.from.lo !== s.from.hi || s.to.lo !== s.to.hi || s.to.lo - s.from.lo > RANGE) return undefined;
    return { first: s.from.lo, from: Math.max(s.from.lo, b.lo[s.x]), to: Math.min(s.to.lo - 1, b.hi[s.x]) };
  }

  /** Could step `i` take this element? */
  element(b: Bounds, i: number, v: Value): boolean {
    const s = this.sources[i];
    return s?.k !== "list" || fits(b, s.x, v);
  }

  /** Could step `i` take this row? */
  row(b: Bounds, i: number, t: Tuple): boolean {
    const s = this.sources[i];
    return s?.k !== "rows" || s.cols.every(([x, col]) => fits(b, x, t[col]));
  }

  private set(b: Bounds, x: number, v: Value | undefined) {
    const ok = b.known[x] = Number.isSafeInteger(v);
    b.lo[x] = ok ? v as number : -MAX;
    b.hi[x] = ok ? v as number : MAX;
  }

  /** Narrow until nothing changes, or it has gone on for long enough: bounds that are too wide are still right. */
  private narrow(b: Bounds, conds: Cond[]): boolean {
    const queue = [...conds], waiting = new Set(conds);
    let left = 40 + 20 * this.conds.length;
    for (let c = queue.shift(); c && left-- > 0; c = queue.shift()) {
      waiting.delete(c);
      const changed: number[] = [];
      if (!revise(c, b, changed)) return false;
      for (const x of changed) for (const d of this.uses[x]) if (!waiting.has(d)) { waiting.add(d); queue.push(d); }
    }
    return true;
  }
}

function fits(b: Bounds, x: number, v: Value): boolean {
  return !b.known[x] || (typeof v === "number" && v >= b.lo[x] && v <= b.hi[x]);
}

/** A value worked out ahead of time, or undefined if that fails: it is reported if and when its step runs. */
function attempt<T>(f: () => T): T | undefined {
  try { return f(); } catch (err) {
    if (err instanceof FloorError && !err.fatal) return undefined;
    throw err;
  }
}

/** The least and greatest of some values, if all are whole numbers; an impossible pair if there are none. */
function bounds<T>(xs: readonly T[], get: (x: T) => Value): [number, number] | undefined {
  let lo = Infinity, hi = -Infinity;
  for (const x of xs) {
    const v = get(x);
    if (!Number.isSafeInteger(v)) return undefined;
    if ((v as number) < lo) lo = v as number;
    if ((v as number) > hi) hi = v as number;
  }
  return [lo, hi];
}

/** Work out an expression's bounds from its variables'. False if one isn't known, or a result might not be exact. */
export function forward(n: Num, b: Box): boolean {
  if (n.op === "num") return true;
  if (n.op === "var") {
    n.lo = b.lo[n.v]; n.hi = b.hi[n.v];
    return b.known[n.v];
  }
  const l = n.l!, r = n.r;
  if (!forward(l, b) || (r && !forward(r, b))) return false;
  switch (n.op) {
    case "+": n.lo = l.lo + r!.lo; n.hi = l.hi + r!.hi; break;
    case "-": n.lo = l.lo - r!.hi; n.hi = l.hi - r!.lo; break;
    case "*": {
      const a = l.lo * r!.lo, c = l.lo * r!.hi, d = l.hi * r!.lo, e = l.hi * r!.hi;
      n.lo = Math.min(a, c, d, e); n.hi = Math.max(a, c, d, e);
      break;
    }
    case "%": {
      if (r!.lo <= 0 && r!.hi >= 0) return false; // might divide by zero, and fail
      // between 0 and the divisor, on its side of 0 (core/divide.ts), and no further than what is divided if that is on it too
      if (r!.lo > 0) { n.lo = 0; n.hi = l.lo >= 0 ? Math.min(l.hi, r!.hi - 1) : r!.hi - 1; }
      else { n.hi = 0; n.lo = l.hi <= 0 ? Math.max(l.lo, r!.lo + 1) : r!.lo + 1; }
      break;
    }
    case "abs": case "square": {
      const [x, y] = [Math.abs(l.lo), Math.abs(l.hi)];
      n.lo = l.lo <= 0 && l.hi >= 0 ? 0 : Math.min(x, y); n.hi = Math.max(x, y);
      if (n.op === "square") { n.lo *= n.lo; n.hi *= n.hi; }
      break;
    }
  }
  return n.lo >= -MAX && n.hi <= MAX;
}

/** An expression's value is within these bounds: narrow its variables. False if that is impossible. */
function backward(n: Num, lo: number, hi: number, b: Bounds, changed: number[]): boolean {
  lo = Math.max(lo, n.lo); hi = Math.min(hi, n.hi);
  if (lo > hi) return false;
  if (n.op === "num" || (lo === n.lo && hi === n.hi)) return true;
  if (n.op === "var") {
    const x = n.v;
    if (lo > b.lo[x] || hi < b.hi[x]) {
      b.lo[x] = Math.max(b.lo[x], lo); b.hi[x] = Math.min(b.hi[x], hi);
      changed.push(x);
    }
    return b.lo[x] <= b.hi[x];
  }
  const l = n.l!, r = n.r;
  switch (n.op) {
    case "+": return backward(l, lo - r!.hi, hi - r!.lo, b, changed) && backward(r!, lo - l.hi, hi - l.lo, b, changed);
    case "-": return backward(l, lo + r!.lo, hi + r!.hi, b, changed) && backward(r!, l.lo - hi, l.hi - lo, b, changed);
    case "*": return quotient(l, r!, lo, hi, b, changed) && quotient(r!, l, lo, hi, b, changed);
    case "%": return true;
    case "abs": case "square": {
      if (n.op === "square") { lo = root(lo) + (root(lo) ** 2 < lo ? 1 : 0); hi = root(hi); }
      // the value or its negative is within lo..hi
      return backward(l, l.lo > -lo ? lo : -hi, l.hi < lo ? -lo : hi, b, changed);
    }
  }
  return true;
}

/** `n * by` is within lo..hi: narrow n. Rounding a quotient can only make the bounds wider. */
function quotient(n: Num, by: Num, lo: number, hi: number, b: Bounds, changed: number[]): boolean {
  let [x, y] = [by.lo, by.hi];
  if (lo > 0 || hi < 0) { // the product isn't 0, so neither is `by`
    if (x === 0) x = 1;
    if (y === 0) y = -1;
    if (x > y) return false;
  }
  if (x <= 0 && y >= 0) return true;
  const q = [lo / x, lo / y, hi / x, hi / y];
  return backward(n, Math.ceil(Math.min(...q)), Math.floor(Math.max(...q)), b, changed);
}

/** The whole part of a square root. */
function root(n: number): number {
  let r = Math.floor(Math.sqrt(n));
  while (r * r > n) r--;
  while ((r + 1) * (r + 1) <= n) r++;
  return r;
}

/** Narrow the variables of one condition. False if it can't hold. */
function revise(c: Cond, b: Bounds, changed: number[]): boolean {
  const { l, r } = c;
  if (c.within && !(forward(c.within[0], b) && forward(c.within[1], b) && c.within[1].hi - c.within[0].lo <= RANGE)) return true;
  if (!forward(l, b) || !forward(r, b)) return true;
  switch (c.op) {
    case "=": return backward(l, r.lo, r.hi, b, changed) && backward(r, l.lo, l.hi, b, changed);
    case "<=": return backward(l, -Infinity, r.hi, b, changed) && backward(r, l.lo, Infinity, b, changed);
    case "<": return backward(l, -Infinity, r.hi - 1, b, changed) && backward(r, l.lo + 1, Infinity, b, changed);
    case "!=": {
      const not = (n: Num, v: number) => backward(n, n.lo === v ? v + 1 : n.lo, n.hi === v ? v - 1 : n.hi, b, changed);
      return (r.lo !== r.hi || not(l, r.lo)) && (l.lo !== l.hi || not(r, l.lo));
    }
  }
}
