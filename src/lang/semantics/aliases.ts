// Relation aliases: `relation friends_with = friends` gives a relation a second name.
//
// An alias is resolved before anything else looks at the program: every atom, lookup
// and call that names it is rewritten to the relation it stands for. So an alias has
// no rows of its own, and facts, rules, inserts and queries through either name meet
// the same relation.

import type { Program } from "../core/model.ts";
import { FloorError } from "../core/errors.ts";

/** Each alias of a program, mapped to the relation it finally stands for. */
export function collectAliases(ast: Program, report: (e: FloorError) => void): Map<string, string> {
  const direct = new Map<string, { of: string; loc: Program["decls"][number]["loc"] }>();
  const taken = new Map<string, string>([["now", "the clock"]]);
  for (const d of ast.decls) {
    if (d.k === "rel") taken.set(d.name, "a relation");
    else if (d.k === "fn") taken.set(d.name, "a function");
    else if (d.k === "actor") taken.set(d.name, "an actor class");
    else if (d.k === "interface") taken.set(d.name, "an interface");
  }
  for (const d of ast.decls) {
    if (d.k !== "alias") continue;
    if (direct.has(d.name)) { report(new FloorError(`'${d.name}' is made an alias twice`, d.loc)); continue; }
    const what = taken.get(d.name);
    if (what) { report(new FloorError(`'${d.name}' is already ${what}, so it can't also be an alias`, d.loc)); continue; }
    if (taken.get(d.of) === "a function") { report(new FloorError(`'${d.of}' is a function; only a relation can have an alias`, d.loc)); continue; }
    direct.set(d.name, { of: d.of, loc: d.loc });
  }
  const out = new Map<string, string>();
  for (const [name, { loc }] of direct) {
    const seen = [name];
    let cur = direct.get(name)!.of;
    while (direct.has(cur) && !seen.includes(cur)) { seen.push(cur); cur = direct.get(cur)!.of; }
    if (seen.includes(cur)) { report(new FloorError(`Aliases go round in a circle: ${[...seen, cur].join(" = ")}`, loc)); continue; }
    out.set(name, cur);
  }
  return out;
}

/**
 * `x` with every alias replaced by the relation it stands for: in atoms (`friends_with(a, b)`,
 * `a.friends_with(b)`), lookups (`friends_with[a]`) and calls used as conditions.
 * Unchanged parts are shared, and `x` itself is returned if nothing names an alias.
 */
export function resolveAliases<T>(x: T, aliases: ReadonlyMap<string, string>): T {
  if (!aliases.size) return x;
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
    const isAtom = o.k === undefined && typeof o.rel === "string" && Array.isArray(o.args);
    if ((isAtom || o.k === "lookup") && aliases.has(o.rel as string)) (out ??= { ...o }).rel = aliases.get(o.rel as string);
    const fn = o.k === "call" ? (out ?? o).fn as { k: string; name?: string } : null;
    if (fn?.k === "var" && aliases.has(fn.name!)) (out ??= { ...o }).fn = { ...fn, name: aliases.get(fn.name!) };
    return out ?? o;
  };
  return go(x) as T;
}
