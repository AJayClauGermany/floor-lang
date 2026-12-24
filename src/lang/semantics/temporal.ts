// The past-time operator `once q`: q held at some tick so far, this one included.
//
// It is one of the operators of past-time linear temporal logic (Lichtenstein, Pnueli and
// Zuck 1985), next to `prev`, which is its "yesterday". It can be computed from this tick
// and its own value at the last tick, so it is compiled away before anything else reads the
// program: an item that uses it reads a hidden derived relation instead, computed by two
// rules over `prev`. This is how runtime monitors for past-time logic work (Havelund and
// Roşu 2002): one relation of memory per operator, updated once a tick.
//
//   once p(x̄)          %once.p(x̄) if p(x̄)
//                       %once.p(x̄) if prev %once.p(x̄)
//
// The logic's other two, "at every tick so far" and "since", are written as such rules in the
// program itself (docs/language.md, "Rules that remember").
//
// Because the hidden relations are ordinary rules, the engine maintains them
// incrementally, stratification and types need nothing new, and "why" walks back
// through `prev` to the tick where the fact started.

import type { BodyItem, Decl, Expr, Program } from "../core/model.ts";
import { FloorError } from "../core/errors.ts";

/** The hidden relation that holds `once rel`. */
export const onceRel = (rel: string) => `%once.${rel}`;

/** What a hidden relation stands for, for display: `once` this relation. */
export interface Hidden { once: string }

/** Which of the two rules a generated rule is: where the fact starts, or how it carries over a tick. */
export interface Generated { rel: string; step: "start" | "carry" }

export interface Desugared {
  ast: Program;
  /** hidden relation -> what it stands for */
  hidden: Map<string, Hidden>;
  /** the rules made for the hidden relations */
  generated: Map<Decl, Generated>;
  /** a rewritten declaration -> the declaration as written */
  written: Map<Decl, Decl>;
}

type Item = Extract<BodyItem, { k: "atom" | "not" }>;
const isOnce = (o: Record<string, unknown>) => (o.k === "atom" || o.k === "not") && "atom" in o && !!o.once;
const reading = (it: Item, rel: string): BodyItem => { const { once: _, ...rest } = it; return { ...rest, atom: { ...it.atom, rel } } as BodyItem; };

/**
 * Compile `once` away (see the top of this file). `fns` names the program's functions,
 * which it can't be applied to. Problems are reported, and the item is left as it is.
 */
export function desugarPast(ast: Program, fns: ReadonlySet<string>, report: (e: FloorError) => void, word = "once"): Desugared {
  const hidden = new Map<string, Hidden>();
  const generated = new Map<Decl, Generated>();
  const written = new Map<Decl, Decl>();
  const rules: Decl[] = [];

  const item = (it: Item): BodyItem => {
    const of = it.atom.rel, loc = it.atom.loc;
    if (fns.has(of)) {
      report(new FloorError(`'${word}' reads a relation, but '${of}' is a function`, loc));
      return reading(it, of);
    }
    const rel = onceRel(of);
    if (!hidden.has(rel)) {
      hidden.set(rel, { once: of });
      const xs = it.atom.args.map((_, i): Expr => ({ k: "var", name: `_${i + 1}`, loc }));
      const rule = (step: Generated["step"], body: BodyItem) => {
        const d: Decl = { k: "rule", head: { rel, args: xs, loc }, body: [body], loc };
        generated.set(d, { rel, step });
        rules.push(d);
      };
      rule("start", { k: "atom", atom: { rel: of, args: xs, loc }, loc });
      rule("carry", { k: "atom", atom: { rel, args: xs, loc }, prev: true, loc });
    }
    return reading(it, rel);
  };

  const go = (x: unknown): unknown => {
    if (!x || typeof x !== "object") return x;
    if (Array.isArray(x)) {
      let changed = false;
      const out = x.map((e) => { const n = go(e); if (n !== e) changed = true; return n; });
      return changed ? out : x;
    }
    const o = x as Record<string, unknown>;
    if (isOnce(o)) return item(o as Item);
    let out: Record<string, unknown> | null = null;
    for (const [k, val] of Object.entries(o)) {
      if (k === "loc" || k === "c") continue;
      const n = go(val);
      if (n !== val) (out ??= { ...o })[k] = n;
    }
    return out ?? o;
  };

  const decls = ast.decls.map((d) => {
    const n = go(d) as Decl;
    if (n !== d) written.set(n, d);
    return n;
  });
  if (!rules.length && !written.size) return { ast, hidden, generated, written };
  return { ast: { ...ast, decls: [...decls, ...rules] }, hidden, generated, written };
}

/**
 * The same for a query or statements from outside the program (the console, a host). `once`
 * must read a relation the program keeps for it already: a hidden relation's history
 * starts when the program does, so it can't be made after the fact.
 */
export function resolvePast<T>(x: T, hidden: ReadonlyMap<string, Hidden>, word = "once"): T {
  const go = (x: unknown): unknown => {
    if (!x || typeof x !== "object") return x;
    if (Array.isArray(x)) return x.map(go);
    const o = x as Record<string, unknown>;
    if (isOnce(o)) {
      const it = o as Item, rel = onceRel(it.atom.rel);
      if (!hidden.has(rel)) {
        throw new FloorError(`The program doesn't keep '${word} ${it.atom.rel}': use it in a rule or a check, or show it, so it is kept from the first tick`, it.loc);
      }
      return reading(it, rel);
    }
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(o)) out[k] = k === "loc" || k === "c" ? val : go(val);
    return out;
  };
  return go(x) as T;
}
