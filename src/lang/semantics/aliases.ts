// Relation aliases: `relation friends_with = friends` gives a relation a second name, and
// `relation child_of(c, p) = parent(p, c)` one that lists its columns in another order.
//
// An alias is resolved before anything else looks at the program: every atom, lookup
// and call that names it is rewritten to the relation it stands for, with its arguments
// put in that relation's order. So an alias has no rows of its own, and facts, rules,
// inserts and queries through any name meet the same relation.

import type { Program } from "../core/model.ts";
import { FloorError, type Loc } from "../core/errors.ts";

/** What an alias stands for. `perm`: the relation's column i is the alias's column perm[i]; null keeps the order. */
export interface Alias { rel: string; perm: number[] | null }

/** Each alias of a program, mapped to the relation it finally stands for. */
export function collectAliases(ast: Program, report: (e: FloorError) => void): Map<string, Alias> {
  const direct = new Map<string, { of: string; perm: number[] | null; loc: Loc }>();
  const taken = new Map<string, string>([["now", "the clock"]]);
  const arity = new Map<string, number>();
  for (const d of ast.decls) {
    if (d.k === "rel") { taken.set(d.name, "a relation"); arity.set(d.name, d.cols.length); }
    else if (d.k === "fn") taken.set(d.name, "a function");
    else if (d.k === "actor") taken.set(d.name, "an actor class");
    else if (d.k === "interface") taken.set(d.name, "an interface");
  }
  for (const d of ast.decls) {
    if (d.k === "alias" && d.cols) arity.set(d.name, d.cols.length);
  }
  for (const d of ast.decls) {
    if (d.k !== "alias") continue;
    const fail = (msg: string) => report(new FloorError(msg, d.loc));
    if (direct.has(d.name)) { fail(`'${d.name}' is made an alias twice`); continue; }
    const what = taken.get(d.name);
    if (what) { fail(`'${d.name}' is already ${what}, so it can't also be an alias`); continue; }
    if (taken.get(d.of) === "a function") { fail(`'${d.of}' is a function; only a relation can have an alias`); continue; }
    let perm: number[] | null = null;
    if (d.cols && d.args) {
      const dup = d.cols.find((c, i) => d.cols!.indexOf(c) !== i);
      if (dup) { fail(`'${d.name}' has two columns called '${dup}'`); continue; }
      const extra = d.args.find((a) => !d.cols!.includes(a));
      const missing = d.cols.find((c) => !d.args!.includes(c));
      const twice = d.args.find((a, i) => d.args!.indexOf(a) !== i);
      if (extra || missing || twice || d.args.length !== d.cols.length) {
        const why = extra ? `'${extra}' isn't one of its columns` : missing ? `'${missing}' is left out` : `'${twice}' is used twice`;
        fail(`An alias with columns must give each of them to '${d.of}' once, in any order, like ${d.of}(${[...d.cols].reverse().join(", ")}): ${why}`);
        continue;
      }
      const n = arity.get(d.of);
      if (n !== undefined && n !== d.args.length) { fail(`'${d.of}' has ${n} column${n === 1 ? "" : "s"}, but here it has ${d.args.length}`); continue; }
      perm = d.args.map((a) => d.cols!.indexOf(a));
      if (perm.every((p, i) => p === i)) perm = null;
    }
    direct.set(d.name, { of: d.of, perm, loc: d.loc });
  }
  const out = new Map<string, Alias>();
  for (const [name, first] of direct) {
    const seen = [name];
    let cur: Alias = { rel: first.of, perm: first.perm };
    let bad = false;
    while (direct.has(cur.rel)) {
      if (seen.includes(cur.rel)) { report(new FloorError(`Aliases go round in a circle: ${[...seen, cur.rel].join(" = ")}`, first.loc)); bad = true; break; }
      seen.push(cur.rel);
      const next = direct.get(cur.rel)!;
      // next.of's column j is cur.rel's column next.perm[j], which is this alias's column cur.perm[that]
      const perm = next.perm ? next.perm.map((j) => (cur.perm ? cur.perm[j] : j)) : cur.perm;
      cur = { rel: next.of, perm };
    }
    if (!bad) out.set(name, cur);
  }
  return out;
}

/** `xs` in the order of the relation `alias` stands for. */
export function reorder<T>(alias: Alias, xs: readonly T[]): T[] {
  return alias.perm ? alias.perm.map((i) => xs[i]) : [...xs];
}

/**
 * `x` with every alias replaced by the relation it stands for: in atoms (`child_of(a, b)`,
 * `a.child_of(b)`), lookups (`friends_with[a]`) and calls used as conditions, with arguments
 * reordered. Unchanged parts are shared, and `x` itself is returned if nothing names an alias.
 * A use that doesn't fit is reported and left as it is; without `report` it throws.
 */
export function resolveAliases<T>(x: T, aliases: ReadonlyMap<string, Alias>, report?: (e: FloorError) => void): T {
  if (!aliases.size) return x;
  const fail = (e: FloorError) => { if (report) report(e); else throw e; };
  const fits = (name: string, a: Alias, n: number, loc: Loc) => {
    if (!a.perm || a.perm.length === n) return true;
    fail(new FloorError(`'${name}' has ${a.perm.length} column${a.perm.length === 1 ? "" : "s"}, but here it has ${n}`, loc));
    return false;
  };
  const go = (v: unknown): unknown => {
    if (!v || typeof v !== "object") return v;
    if (Array.isArray(v)) {
      let changed = false;
      const out = v.map((e) => { const n = go(e); if (n !== e) changed = true; return n; });
      return changed ? out : v;
    }
    const o = v as Record<string, unknown>;
    if (o.k === "alias") return o;
    let out: Record<string, unknown> | null = null;
    for (const [k, val] of Object.entries(o)) {
      if (k === "loc" || k === "c") continue;
      const n = go(val);
      if (n !== val) (out ??= { ...o })[k] = n;
    }
    const cur = out ?? o;
    const loc = o.loc as Loc;
    const isAtom = o.k === undefined && typeof o.rel === "string" && Array.isArray(o.args);
    const a = isAtom || o.k === "lookup" ? aliases.get(o.rel as string) : undefined;
    if (a && isAtom && fits(o.rel as string, a, (cur.args as unknown[]).length, loc)) {
      out = { ...cur, rel: a.rel, args: reorder(a, cur.args as unknown[]) };
      if (a.perm) { delete out.dot; out.written = cur.args; } // the subject is no longer the first argument
    } else if (a && o.k === "lookup") {
      if (a.perm) fail(new FloorError(`'${o.rel}' lists the columns of '${a.rel}' in another order, so look rows up with ${a.rel}[…]`, loc));
      else out = { ...cur, rel: a.rel };
    }
    const fn = o.k === "call" ? cur.fn as { k: string; name?: string } : null;
    const fa = fn?.k === "var" ? aliases.get(fn.name!) : undefined;
    if (fa && fits(fn!.name!, fa, (cur.args as unknown[]).length, loc)) {
      out = { ...cur, fn: { ...fn, name: fa.rel }, args: reorder(fa, cur.args as unknown[]) };
    }
    return out ?? o;
  };
  return go(x) as T;
}
