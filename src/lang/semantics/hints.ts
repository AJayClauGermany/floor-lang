// Hints: notes a tool may show that are not problems. They never stop or change a program.
//
// A comprehension has one element per distinct binding of its named variables, not one
// per row: `[p for cause(_, p)]` gives one 0.5 for two causes of 0.5. That is right for
// `min`, `max` or a count of distinct things, and usually wrong when the elements are then
// added or multiplied, which is where evidence and weights are combined. So the hint is
// given only there: a comprehension with `_` in what it queries, passed straight to `sum`,
// `avg`, `fold` or one of the program's own functions.
//
// A list is different: going through one gives every element, in order. Until December 2026
// it gave each distinct element once, sorted, so a count or a sum can have changed without
// an error. The hint about `unique` points at
// those, and can go once programs from before then have been looked at.

import type { Atom, BodyItem, Decl, Expr, Program } from "../core/model.ts";
import { FloorError } from "../core/errors.ts";
import type { Frontend } from "../core/frontend.ts";
import { patVars } from "./interp.ts";

/** Builtins that combine every element, so equal elements from different rows matter. */
const COMBINE = new Set(["sum", "avg", "fold"]);

export function comprehensionHints(ast: Program, frontend: Frontend | null): FloorError[] {
  const own = new Set(ast.decls.flatMap((d: Decl) => (d.k === "fn" ? [d.name] : [])));
  const out: FloorError[] = [];
  const print = (e: Expr) => { try { return frontend ? frontend.printExpr(e) : "this comprehension"; } catch { return "this comprehension"; } };
  const visit = (x: unknown) => {
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) { x.forEach(visit); return; }
    const o = x as Record<string, unknown>;
    if (o.k === "call" && (o.fn as Expr).k === "var") {
      const name = (o.fn as Extract<Expr, { k: "var" }>).name;
      if (COMBINE.has(name) || COUNT.has(name)) {
        for (const a of o.args as Expr[]) {
          const list = a.k === "comp" ? repeats(a.body) : undefined;
          if (list) out.push(new FloorError(`In ${print(a)}, equal elements of ${print(list)} each count, where they used to count once. If once is meant, go through ${print({ k: "call", fn: { k: "var", name: "unique", loc: list.loc }, args: [list], loc: list.loc })}.`, a.loc, "check"));
        }
      }
      if (COMBINE.has(name) || own.has(name)) {
        for (const a of o.args as Expr[]) {
          if (a.k !== "comp") continue;
          const atom = a.body.find((it): it is Extract<BodyItem, { k: "atom" }> => it.k === "atom" && it.atom.args.some(hasWild));
          if (!atom) continue;
          out.push(new FloorError(
            `In ${print(a)}, rows of '${atom.atom.rel}' that differ only at '_' give one element, so ${name} combines equal values once. ` +
              `If each row should count, name that column: ${suggest(atom.atom, frontend)}`, a.loc, "check"));
        }
      }
    }
    for (const [k, v] of Object.entries(o)) if (k !== "loc" && k !== "c") visit(v);
  };
  visit(ast.decls);
  return out;
}

/** Builtins that count elements. */
const COUNT = new Set(["len", "count"]);

/** The first list a query goes through that could hold an element twice. */
function repeats(body: BodyItem[]): Expr | undefined {
  const known = new Set<string>();
  for (const it of body) {
    if (it.k === "atom") it.atom.args.forEach((a) => patVars(a, known));
    if (it.k !== "in") continue;
    const own = patVars(it.pat);
    if ((hasWild(it.pat) || [...own].some((n) => !known.has(n))) && !distinct(it.e)) return it.e;
    own.forEach((n) => known.add(n));
  }
  return undefined;
}

/** Is a list, as it is written, certain not to repeat an element? */
function distinct(e: Expr): boolean {
  if (e.k === "call") return e.fn.k === "var" && (e.fn.name === "range" || e.fn.name === "unique");
  if (e.k !== "list" || e.rest) return false;
  const vals = e.items.map((x) => (x.k === "num" || x.k === "bool" ? `${x.v}` : x.k === "str" && x.parts.every((p) => typeof p === "string") ? JSON.stringify(x.parts) : x.k === "ref" ? `@${x.name}` : undefined));
  return !vals.includes(undefined) && new Set(vals).size === vals.length;
}

function hasWild(e: Expr): boolean {
  if (e.k === "wild") return true;
  if (e.k === "ctor") return e.args.some(hasWild);
  if (e.k === "list") return e.items.some(hasWild) || (!!e.rest && hasWild(e.rest));
  if (e.k === "record") return e.fields.some((f) => hasWild(f.value));
  return false;
}

/** The atom with its first `_` named, as a suggestion: cause(source, p). */
function suggest(a: Atom, fe: Frontend | null): string {
  let done = false;
  const name = (e: Expr): Expr => {
    if (done) return e;
    if (e.k === "wild") { done = true; return { k: "var", name: "source", loc: e.loc }; }
    if (e.k === "ctor") return { ...e, args: e.args.map(name) };
    return e;
  };
  const atom: Atom = { ...a, args: a.args.map(name) };
  try { if (fe) return fe.printQuery([{ k: "atom", atom, loc: a.loc }]); } catch { /* fall through */ }
  return `${a.rel}(…)`;
}
