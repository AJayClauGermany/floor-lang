// Running expressions backwards: a function is a relation between its arguments and
// its result, so `square(x) = 16` is a query like any other, with answers x = 4 and
// x = -4.
//
// A query item `lhs = rhs` where one side is known and the other has unknown variables
// is solved for them. Floor values are ground (there are no logic variables in data),
// so solving always works against a value: "which x make this expression equal that
// value?". The solvable fragment is the part of the language whose inverse is finite
// and computable:
//
//   - variables, literals, constructors, lists and records (this is pattern matching);
//   - `++` on lists and strings, in any direction (with both sides unknown, every
//     split: Prolog's append);
//   - `+ - * /` with one side known, and polynomials of degree at most 2 in a single
//     unknown (so `(f - 32) * 5 / 9 = 100` and `x * x = 16` solve);
//   - `if`, `match` and `let`, branch by branch;
//   - calls to functions written in Floor, by solving their bodies for their parameters.
//
// Solving only *proposes* answers. Every answer is then checked by running the
// expression forwards, so the forward definition stays the only truth: a solution
// that a guard, an earlier match arm or float rounding rules out is dropped.
//
// Whether an item can be solved is decided when the query is planned (`whyNot`), the
// way Mercury checks modes, so a query that would have infinitely many answers, or
// that might never stop, is an error before the program runs, not during a tick.

import type { Expr } from "../core/model.ts";
import { FloorError } from "../core/errors.ts";
import { finite } from "../core/finite.ts";
import { BUILTINS } from "./builtins.ts";
import { Closure, Ctor, Env, Rec, equals, show, type Value } from "./values.ts";
import { patVars, refs, type Ctx, type Interp } from "./interp.ts";

/** The one builtin that runs backwards: `reverse(xs) = ys` is `xs = reverse(ys)`. */
const REVERSE = BUILTINS.get("reverse");

/** How deep inverted calls may nest before solving gives up. */
const MAX_DEPTH = 200;

// ---------- the static check: can this run backwards? ----------

interface Static {
  /** functions being inverted, by name and which parameters are unknown */
  stack: Set<string>;
  /** the value being solved for is a strict part of the one the current function was asked for */
  smaller: boolean;
}

/** The shortest list or string `e` can be, judging by how it is written. */
function minLen(e: Expr): number {
  if (e.k === "list") return e.items.length;
  if (e.k === "str") return e.parts.reduce<number>((n, p) => n + (typeof p === "string" ? p.length : 0), 0);
  if (e.k === "binary" && e.op === "++") return minLen(e.l) + minLen(e.r);
  return 0;
}

/** Is `e` certainly a non-empty list or string? Then the other side of a `++` gets a strictly smaller part. */
const nonEmpty = (e: Expr) => minLen(e) > 0;

export class Solver {
  constructor(private interp: Interp, private print: (e: Expr) => string = () => "this") {}

  /** The same, for a variant of the interpreter. */
  for(interp: Interp): Solver { return new Solver(interp, this.print); }

  private unknownIn(e: Expr, unknown: ReadonlySet<string>): string[] {
    return [...refs(e)].filter((n) => unknown.has(n));
  }

  /**
   * Why `e = <a known value>` can't be solved for the `unknown` variables, or null if it
   * can. Solving binds every unknown variable `e` mentions.
   */
  whyNot(e: Expr, unknown: ReadonlySet<string>, st: Static = { stack: new Set(), smaller: false }): string | null {
    const u = this.unknownIn(e, unknown);
    if (!u.length) return null;
    const p = this.print;
    const seq = (parts: Expr[], smaller: boolean): string | null => {
      let left = new Set(unknown);
      for (const x of parts) {
        const why = this.whyNot(x, left, { ...st, smaller });
        if (why) return why;
        left = new Set([...left].filter((n) => !refs(x).has(n)));
      }
      return null;
    };
    switch (e.k) {
      case "var": return null;
      case "ctor":
        if (this.interp.kinds.has(e.name)) return `${p(e)} asks whether an actor exists, which can't be run backwards`;
        return seq(e.args, true);
      case "list": return seq(e.rest ? [...e.items, e.rest] : e.items, true);
      case "record":
        if (e.spread) return `a record built from another one (${p(e)}) can't be run backwards`;
        return seq(e.fields.map((f) => f.value), true);
      case "unary": return this.whyNot(e.e, unknown, st);
      case "binary": {
        const lu = this.unknownIn(e.l, unknown).length > 0;
        const ru = this.unknownIn(e.r, unknown).length > 0;
        if (e.op === "++") {
          if (!ru) return this.whyNot(e.l, unknown, { ...st, smaller: st.smaller || nonEmpty(e.r) });
          if (!lu) return this.whyNot(e.r, unknown, { ...st, smaller: st.smaller || nonEmpty(e.l) });
          return this.whyNot(e.l, unknown, { ...st, smaller: st.smaller || nonEmpty(e.r) })
            ?? this.whyNot(e.r, new Set([...unknown].filter((n) => !refs(e.l).has(n))), { ...st, smaller: st.smaller || nonEmpty(e.l) });
        }
        if (e.op === "+" || e.op === "-" || e.op === "*" || e.op === "/") {
          if (!lu) return this.whyNot(e.r, unknown, { ...st, smaller: false });
          if (!ru) return this.whyNot(e.l, unknown, { ...st, smaller: false });
          if (u.length === 1 && polyDegree(e, u[0]) !== null) return null;
          if (u.length > 1) return `${p(e)} has more than one unknown (${u.join(", ")}), so it has endless answers`;
          return `'${u[0]}' appears on both sides of ${p(e)} in a way Floor can't solve (it solves polynomials up to x * x)`;
        }
        if (e.op === "==") {
          if (!lu || !ru) return this.whyNot(lu ? e.l : e.r, unknown, { ...st, smaller: false });
        }
        return `${p(e)} is a condition: knowing it is true or false doesn't say what ${u.join(", ")} ${u.length === 1 ? "is" : "are"}`;
      }
      case "if": {
        for (const [branch, holds] of [[e.t, true], [e.e, false]] as const) {
          const why = this.whyNot(branch, unknown, st);
          if (why) return why;
          const left = new Set([...unknown].filter((n) => !refs(branch).has(n)));
          const cu = this.unknownIn(e.cond, left);
          if (!cu.length) continue;
          const c = e.cond;
          if (holds && c.k === "binary" && c.op === "==") {
            const why2 = this.whyNot(c, left, { ...st, smaller: false });
            if (!why2) continue;
          }
          return `in ${p(e)}, ${holds ? "" : "when "}${p(c)} ${holds ? "holding" : "is false, that"} doesn't say what ${cu.join(", ")} ${cu.length === 1 ? "is" : "are"}`;
        }
        return null;
      }
      case "let": {
        if (!this.unknownIn(e.value, unknown).length) {
          return this.whyNot(e.body, new Set([...unknown].filter((n) => !patVars(e.pat).has(n))), st);
        }
        const pv = patVars(e.pat);
        const why = this.whyNot(e.body, new Set([...unknown, ...pv]), st);
        if (why) return why;
        const missing = [...pv].filter((n) => !refs(e.body).has(n));
        if (missing.length || hasWild(e.pat)) return `the result of ${p(e)} doesn't say what ${missing.join(", ") || "_"} is`;
        return this.whyNot(e.value, new Set([...unknown].filter((n) => !refs(e.body).has(n))), { ...st, smaller: false });
      }
      case "match": {
        for (const arm of e.arms) {
          const pv = patVars(arm.pat);
          const why = this.whyNot(arm.body, new Set([...unknown, ...pv]), st);
          if (why) return why;
          const left = new Set([...unknown, ...pv].filter((n) => !refs(arm.body).has(n)));
          const missing = [...pv].filter((n) => left.has(n));
          if (missing.length || hasWild(arm.pat)) {
            return `the arm ${p(arm.pat)} => ${p(arm.body)} doesn't say what ${missing.join(", ") || "_ (anything)"} ${missing.length > 1 ? "are" : "is"}, so it has endless answers`;
          }
          if (arm.guard && this.unknownIn(arm.guard, left).length) return `the guard of ${p(arm.pat)} has unknowns`;
          const why2 = this.whyNot(e.e, new Set([...left].filter((n) => !pv.has(n))), st);
          if (why2) return why2;
        }
        return null;
      }
      case "call": {
        const f = e.fn.k === "var" && !unknown.has(e.fn.name) ? this.interp.globals.get(e.fn.name) : undefined;
        if (f === REVERSE && e.args.length === 1) return this.whyNot(e.args[0], unknown, st);
        if (!(f instanceof Closure)) {
          return f ? `${p(e.fn)} is built in, and built-ins only run forwards` : `${p(e)} calls a function that isn't known yet, so it can't be run backwards`;
        }
        if (f.params.length !== e.args.length) return null; // reported when it runs
        const open = e.args.map((a) => this.unknownIn(a, unknown).length > 0);
        const id = `${f.name}/${open.map((o) => (o ? "?" : "+")).join("")}`;
        if (st.stack.has(id)) {
          return st.smaller ? null : `running ${f.name} backwards calls itself on a value that isn't smaller, so it might never stop`;
        }
        const params = new Set(f.params.filter((_, i) => open[i]));
        const inner: Static = { stack: new Set([...st.stack, id]), smaller: false };
        const why = this.whyNot(f.body, params, inner);
        if (why) return f.name === "lambda" ? why : `${f.name} can't run backwards: ${why}`;
        const unused = [...params].filter((n) => !refs(f.body).has(n));
        if (unused.length) return `${f.name} doesn't use ${unused.join(", ")}, so any value would do`;
        return seq(e.args.filter((_, i) => open[i]), false);
      }
      case "str": return `${p(e)} puts values into a string, which Floor can't take apart. Join strings with ++ instead`;
      case "comp": return `a list built from a query (${p(e)}) can't be run backwards`;
      case "lambda": return "a function can't be solved for";
      default: return `${p(e)} can't be run backwards`;
    }
  }

  // ---------- solving ----------

  private depth = 0;

  /**
   * Every way to bind the unknown variables of `e` (those not in `env`) so that `e`
   * evaluates to `v`, each checked by evaluating `e` forwards.
   */
  solve(e: Expr, v: Value, env: Env, ctx: Ctx): Env[] {
    const names = env.names();
    const unknown = [...refs(e)].filter((n) => !names.has(n) && !this.interp.globals.has(n));
    const out: Env[] = [];
    const seen = new Set<string>();
    for (const sol of this.go(e, v, env, ctx)) {
      // keep only the query's own variables: names bound inside (by match arms) stay inside
      const vals = new Map(unknown.map((n) => [n, sol.get(n)!]));
      if ([...vals.values()].some((x) => x === undefined)) throw new FloorError(`Solving ${this.print(e)} left a variable without a value`, e.loc);
      const res = vals.size ? env.extend(vals) : env;
      if (!this.forwards(e, v, res, ctx)) continue;
      const k = unknown.map((n) => show(vals.get(n)!)).join("\u0001");
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(res);
    }
    return out;
  }

  private forwards(e: Expr, v: Value, env: Env, ctx: Ctx): boolean {
    try {
      return equals(this.interp.eval(e, env, ctx), v);
    } catch (err) {
      if (err instanceof FloorError && !err.fatal) return false; // this candidate doesn't give v: it fails
      throw err;
    }
  }

  private known(e: Expr, env: Env): boolean {
    for (const n of refs(e)) if (!env.has(n) && !this.interp.globals.has(n)) return false;
    return true;
  }

  private stuck(e: Expr, why: string): FloorError {
    return new FloorError(`Can't run ${this.print(e)} backwards: ${why}`, e.loc);
  }

  /** Solve parts in order, each against its own value. */
  private seq(parts: Expr[], vals: readonly Value[], env: Env, ctx: Ctx): Env[] {
    let envs = [env];
    parts.forEach((x, i) => { envs = envs.flatMap((en) => this.go(x, vals[i], en, ctx)); });
    return envs;
  }

  private go(e: Expr, v: Value, env: Env, ctx: Ctx): Env[] {
    if (this.known(e, env)) return equals(this.interp.eval(e, env, ctx), v) ? [env] : [];
    switch (e.k) {
      case "var": return [env.with(e.name, v)];
      case "ctor":
        if (!(v instanceof Ctor) || v.name !== e.name || v.args.length !== e.args.length) return [];
        return this.seq(e.args, v.args, env, ctx);
      case "list": {
        if (!Array.isArray(v)) return [];
        if (e.rest ? v.length < e.items.length : v.length !== e.items.length) return [];
        const parts = e.rest ? [...e.items, e.rest] : e.items;
        const vals = e.rest ? [...v.slice(0, e.items.length), v.slice(e.items.length)] : v;
        return this.seq(parts, vals, env, ctx);
      }
      case "record": {
        if (!(v instanceof Rec) || e.spread) return [];
        const ks = Object.keys(v.fields);
        if (ks.length !== e.fields.length || !e.fields.every((f) => f.name in v.fields)) return [];
        return this.seq(e.fields.map((f) => f.value), e.fields.map((f) => v.fields[f.name]), env, ctx);
      }
      case "unary":
        if (e.op === "-") return typeof v === "number" ? this.go(e.e, -v, env, ctx) : [];
        return typeof v === "boolean" ? this.go(e.e, !v, env, ctx) : [];
      case "binary": return this.binary(e, v, env, ctx);
      case "if": {
        if (this.known(e.cond, env)) return this.go(this.interp.truth(this.interp.eval(e.cond, env, ctx), e.cond.loc, "if") ? e.t : e.e, v, env, ctx);
        const out: Env[] = [];
        for (const [branch, holds] of [[e.t, true], [e.e, false]] as const) {
          for (const en of this.go(branch, v, env, ctx)) {
            if (this.known(e.cond, en)) {
              if (this.interp.eval(e.cond, en, ctx) === holds) out.push(en);
            } else if (holds && e.cond.k === "binary" && e.cond.op === "==") {
              out.push(...this.equation(e.cond.l, e.cond.r, en, ctx));
            } else {
              throw this.stuck(e, `${this.print(e.cond)} has unknowns`);
            }
          }
        }
        return out;
      }
      case "let": {
        if (this.known(e.value, env)) {
          const en = this.interp.match(e.pat, this.interp.eval(e.value, env, ctx), env, true);
          return en ? this.go(e.body, v, en, ctx) : [];
        }
        return this.go(e.body, v, this.hide(env, patVars(e.pat), e), ctx).flatMap((en) => this.go(e.value, this.interp.eval(e.pat, en, ctx), en, ctx));
      }
      case "match": {
        const out: Env[] = [];
        for (const arm of e.arms) {
          for (const en of this.go(arm.body, v, this.hide(env, patVars(arm.pat), e), ctx)) {
            if (hasWild(arm.pat)) throw this.stuck(e, `the arm ${this.print(arm.pat)} has parts its result doesn't say`);
            if (arm.guard && !this.interp.truth(this.interp.eval(arm.guard, en, ctx), arm.guard.loc, "match guard")) continue;
            out.push(...this.go(e.e, this.interp.eval(arm.pat, en, ctx), en, ctx));
          }
        }
        return out;
      }
      case "call": return this.call(e, v, env, ctx);
      default: throw this.stuck(e, "it only runs forwards");
    }
  }

  /** Names a match arm or let binds must be unknown inside it, even if the query uses them. */
  private hide(env: Env, names: Set<string>, e: Expr): Env {
    for (const n of names) if (env.has(n)) throw this.stuck(e, `the pattern's '${n}' hides a variable of the same name`);
    return env;
  }

  /** `l = r` where one side is known after the other was solved. */
  private equation(l: Expr, r: Expr, env: Env, ctx: Ctx): Env[] {
    if (this.known(l, env)) return this.go(r, this.interp.eval(l, env, ctx), env, ctx);
    if (this.known(r, env)) return this.go(l, this.interp.eval(r, env, ctx), env, ctx);
    throw this.stuck(l, "both sides have unknowns");
  }

  private binary(e: Extract<Expr, { k: "binary" }>, v: Value, env: Env, ctx: Ctx): Env[] {
    const lk = this.known(e.l, env), rk = this.known(e.r, env);
    const val = (x: Expr) => this.interp.eval(x, env, ctx);
    switch (e.op) {
      case "++": {
        if (typeof v !== "string" && !Array.isArray(v)) return [];
        const len = v.length;
        const cut = (a: number, b: number): Value => (typeof v === "string" ? v.slice(a, b) : (v as readonly Value[]).slice(a, b));
        if (lk) {
          const l = val(e.l);
          if (typeof l !== typeof v || Array.isArray(l) !== Array.isArray(v) || !equals(l, cut(0, (l as string).length))) return [];
          return this.go(e.r, cut((l as string).length, len), env, ctx);
        }
        if (rk) {
          const r = val(e.r);
          const n = (r as string).length;
          if (typeof r !== typeof v || Array.isArray(r) !== Array.isArray(v) || n > len || !equals(r, cut(len - n, len))) return [];
          return this.go(e.l, cut(0, len - n), env, ctx);
        }
        const out: Env[] = [];
        // each side is at least as long as it is written, so a part is never the whole when the other can't be empty
        for (let i = minLen(e.l); i <= len - minLen(e.r); i++) {
          for (const en of this.go(e.l, cut(0, i), env, ctx)) out.push(...this.go(e.r, cut(i, len), en, ctx));
        }
        return out;
      }
      case "+": case "-": case "*": case "/": {
        if (typeof v !== "number") {
          if (e.op === "+" && typeof v === "string") throw this.stuck(e, "+ turns values into text, which can't be taken apart. Join strings with ++ instead");
          return [];
        }
        const infinite = () => this.stuck(e, `every value of ${[...refs(lk ? e.r : e.l)].filter((n) => !env.has(n)).join(", ")} works`);
        if (lk || rk) {
          const k = val(lk ? e.l : e.r);
          if (typeof k !== "number") return [];
          const other = lk ? e.r : e.l;
          let target: number;
          switch (e.op) {
            case "+": target = v - k; break;
            case "-": target = lk ? k - v : v + k; break;
            case "*":
              if (k === 0) { if (v === 0) throw infinite(); return []; }
              target = v / k; break;
            default: // "/"
              if (lk) { // k / other = v
                if (v === 0) { if (k === 0) throw infinite(); return []; }
                target = k / v;
              } else {
                if (k === 0) return [];
                target = v * k;
              }
          }
          return Number.isFinite(target) ? this.go(other, target, env, ctx) : []; // no number is that large
        }
        const u = [...refs(e)].filter((n) => !env.has(n) && !this.interp.globals.has(n));
        if (u.length !== 1) throw this.stuck(e, `it has more than one unknown (${u.join(", ")})`);
        const c = this.poly(e, u[0], env, ctx);
        if (!c) throw this.stuck(e, "it is not a polynomial Floor can solve");
        c[0] -= v;
        return roots(c, () => this.stuck(e, `every value of ${u[0]} works`)).filter(Number.isFinite).map((x) => env.with(u[0], x));
      }
      case "==":
        if (typeof v !== "boolean") return [];
        if (v) return this.equation(e.l, e.r, env, ctx);
    }
    throw this.stuck(e, "a condition can't be run backwards");
  }

  /** The coefficients of `e` as a polynomial in `x` (degree <= 2), or null. */
  private poly(e: Expr, x: string, env: Env, ctx: Ctx): number[] | null {
    if (!refs(e).has(x)) {
      const v = this.interp.eval(e, env, ctx);
      return typeof v === "number" ? [v] : null;
    }
    if (e.k === "var") return [0, 1];
    if (e.k === "unary" && e.op === "-") { const a = this.poly(e.e, x, env, ctx); return a && a.map((c) => -c); }
    if (e.k !== "binary") return null;
    const a = this.poly(e.l, x, env, ctx), b = this.poly(e.r, x, env, ctx);
    if (!a || !b) return null;
    const out: number[] = [];
    switch (e.op) {
      case "+": case "-":
        for (let i = 0; i < Math.max(a.length, b.length); i++) out[i] = (a[i] ?? 0) + (e.op === "+" ? 1 : -1) * (b[i] ?? 0);
        return out;
      case "*":
        if (a.length + b.length - 1 > 3) return null;
        for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) out[i + j] = (out[i + j] ?? 0) + a[i] * b[j];
        return out;
      case "/":
        if (b.length !== 1 || b[0] === 0) return null;
        return a.map((c) => c / b[0]);
    }
    return null;
  }

  private call(e: Extract<Expr, { k: "call" }>, v: Value, env: Env, ctx: Ctx): Env[] {
    const f = e.fn.k === "var" ? this.interp.globals.get(e.fn.name) : undefined;
    if (f === REVERSE && e.args.length === 1) return Array.isArray(v) ? this.go(e.args[0], [...v].reverse(), env, ctx) : [];
    if (!(f instanceof Closure)) throw this.stuck(e, "only functions written in Floor run backwards");
    if (f.params.length !== e.args.length) {
      throw new FloorError(`${f.name} takes ${f.params.length} argument${f.params.length === 1 ? "" : "s"} but got ${e.args.length}`, e.loc);
    }
    if (this.depth >= MAX_DEPTH) throw this.stuck(e, `it nests more than ${MAX_DEPTH} calls deep`);
    const known = new Map<string, Value>();
    e.args.forEach((a, i) => { if (this.known(a, env)) known.set(f.params[i], this.interp.eval(a, env, ctx)); });
    const fenv = f.env.extend(known);
    const open = e.args.map((a, i) => (known.has(f.params[i]) ? null : a));
    this.depth++;
    try {
      const out: Env[] = [];
      for (const sol of this.go(f.body, v, fenv, ctx)) {
        const args = f.params.map((p) => sol.get(p));
        if (args.some((a) => a === undefined)) throw this.stuck(e, `${f.name} doesn't use all its arguments, so any value would do`);
        // the forward check: f really gives v for these arguments
        try {
          if (!equals(this.interp.call(f, args as Value[], e.loc, ctx), v)) continue;
        } catch (err) {
          if (err instanceof FloorError && !err.fatal) continue;
          throw err;
        }
        const parts = open.flatMap((a, i) => (a ? [[a, args[i]!] as const] : []));
        out.push(...this.seq(parts.map(([a]) => a), parts.map(([, x]) => x), env, ctx));
      }
      return out;
    } finally {
      this.depth--;
    }
  }
}

function hasWild(p: Expr): boolean {
  if (p.k === "wild") return true;
  if (p.k === "ctor") return p.args.some(hasWild);
  if (p.k === "list") return p.items.some(hasWild) || (p.rest ? hasWild(p.rest) : false);
  return false;
}

/** The degree of `e` as a polynomial in `x`, if it is one of degree <= 2 built from + - * / (by a constant). */
function polyDegree(e: Expr, x: string): number | null {
  if (!refs(e).has(x)) return 0;
  if (e.k === "var") return 1;
  if (e.k === "unary" && e.op === "-") return polyDegree(e.e, x);
  if (e.k !== "binary") return null;
  const a = polyDegree(e.l, x), b = polyDegree(e.r, x);
  if (a === null || b === null) return null;
  switch (e.op) {
    case "+": case "-": return Math.max(a, b);
    case "*": return a + b <= 2 ? a + b : null;
    case "/": return b === 0 ? a : null;
  }
  return null;
}

/** Real roots of c[0] + c[1] x + c[2] x². */
function roots(c: number[], infinite: () => Error): number[] {
  while (c.length > 1 && c[c.length - 1] === 0) c.pop();
  if (c.length === 1) { if (c[0] === 0) throw infinite(); return []; }
  if (c.length === 2) return [-c[0] / c[1]];
  const [k, b, a] = c;
  const d = finite(b * b - 4 * a * k); // too large to say whether there are answers
  if (d < 0) return [];
  if (d === 0) return [-b / (2 * a)];
  const s = Math.sqrt(d);
  return [(-b - s) / (2 * a), (-b + s) / (2 * a)];
}

