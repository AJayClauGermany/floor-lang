// Past-time temporal operators: `once q`, `historically q` and `q since r`.
//
// These are the operators of past-time linear temporal logic (Lichtenstein, Pnueli and
// Zuck 1985), next to `prev`, which is its "yesterday". Each can be computed from this
// tick and its own value at the last tick, so each is compiled away before anything
// else reads the program: an item that uses one reads a hidden derived relation instead,
// computed by two rules over `prev`. This is how runtime monitors for past-time logic
// work (Havelund and Roşu 2002): one relation of memory per operator, updated once a tick.
//
//   once p(x̄)          %once.p(x̄) if p(x̄)
//                       %once.p(x̄) if prev %once.p(x̄)
//
//   historically p(x̄)  %historically.p(x̄) if p(x̄), now(0)
//                       %historically.p(x̄) if p(x̄), prev %historically.p(x̄)
//
//   q since r           %since1(v̄) if r                        (v̄: the variables of r)
//                       %since1(v̄) if q, prev %since1(v̄)
//
// Because the hidden relations are ordinary rules, the engine maintains them
// incrementally, stratification and types need nothing new, and "why" walks back
// through `prev` to the tick where the fact started.

import type { Atom, BodyItem, Decl, Expr, Past, Program } from "../core/model.ts";
import { FloorError, type Loc } from "../core/errors.ts";
import { isPattern, patVars } from "./interp.ts";

/** The hidden relation that holds `op rel`. */
export const pastRel = (op: Past, rel: string) => `%${op}.${rel}`;

/** What a hidden relation stands for, for display. */
export type Hidden =
  | { op: Past; of: string }
  | { op: "since"; hold: Atom; from: Atom; vars: string[] };

/** Which of its operator's two rules a generated rule is: where the fact starts, or how it carries over a tick. */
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

const v = (name: string, loc: Loc): Expr => ({ k: "var", name, loc });

/**
 * Compile `once`, `historically` and `since` away (see the top of this file). `fns`
 * names the program's functions, which these operators can't be applied to. Problems
 * are reported, and the item is left as it is.
 */
export function desugarPast(ast: Program, fns: ReadonlySet<string>, report: (e: FloorError) => void, words: (w: Past | "since") => string = (w) => w): Desugared {
  const hidden = new Map<string, Hidden>();
  const generated = new Map<Decl, Generated>();
  const written = new Map<Decl, Decl>();
  const rules: Decl[] = [];
  let sinces = 0;

  const rule = (rel: string, step: Generated["step"], head: Expr[], body: BodyItem[], loc: Loc) => {
    const d: Decl = { k: "rule", head: { rel, args: head, loc }, body, loc };
    generated.set(d, { rel, step });
    rules.push(d);
  };
  const notFn = (a: Atom, word: string) => {
    if (fns.has(a.rel)) throw new FloorError(`'${word}' reads a relation, but '${a.rel}' is a function`, a.loc);
  };

  const past = (it: Extract<BodyItem, { k: "atom" | "not" }>): BodyItem => {
    const op = it.past!;
    notFn(it.atom, words(op));
    const rel = pastRel(op, it.atom.rel);
    if (!hidden.has(rel)) {
      hidden.set(rel, { op, of: it.atom.rel });
      const loc = it.atom.loc;
      const xs = it.atom.args.map((_, i) => v(`_${i + 1}`, loc));
      const self = (prev: boolean): BodyItem => ({ k: "atom", atom: { rel, args: xs, loc }, ...(prev ? { prev: true as const } : {}), loc });
      const now: BodyItem = { k: "atom", atom: { rel: it.atom.rel, args: xs, loc }, loc };
      if (op === "once") {
        rule(rel, "start", xs, [now], loc);
        rule(rel, "carry", xs, [self(true)], loc);
      } else {
        rule(rel, "start", xs, [now, { k: "atom", atom: { rel: "now", args: [{ k: "num", v: 0, loc }], loc }, loc }], loc);
        rule(rel, "carry", xs, [now, self(true)], loc);
      }
    }
    const { past: _, ...rest } = it;
    return { ...rest, atom: { ...it.atom, rel } } as BodyItem;
  };

  const since = (it: Extract<BodyItem, { k: "atom" }>): BodyItem => {
    const hold = it.atom, from = it.since!;
    const word = words("since");
    notFn(hold, word);
    notFn(from, word);
    for (const a of [...hold.args, ...from.args]) {
      if (!isPattern(a)) throw new FloorError(`Both sides of '${word}' must use names, values and _ as arguments, not expressions: bind the expression elsewhere in the query`, a.loc);
    }
    const vars: string[] = [];
    for (const a of from.args) for (const n of patVars(a)) if (!vars.includes(n)) vars.push(n);
    const holdVars = new Set<string>();
    hold.args.forEach((a) => patVars(a, holdVars));
    const missing = [...holdVars].find((n) => !vars.includes(n));
    if (missing) {
      throw new FloorError(`In 'q ${word} r', r must name every variable q does, because the answer starts when r holds. '${missing}' is in ${hold.rel} but not in ${from.rel}.`, hold.loc);
    }
    const rel = `%since${++sinces}`;
    const loc = it.loc;
    hidden.set(rel, { op: "since", hold, from, vars });
    const head = vars.map((n) => v(n, loc));
    rule(rel, "start", head, [{ k: "atom", atom: from, loc: from.loc }], loc);
    rule(rel, "carry", head, [{ k: "atom", atom: hold, loc: hold.loc }, { k: "atom", atom: { rel, args: head, loc }, prev: true, loc }], loc);
    return { k: "atom", atom: { rel, args: head, loc }, loc };
  };

  const item = (it: Extract<BodyItem, { k: "atom" | "not" }>): BodyItem => {
    try {
      if (it.k === "atom" && it.since) return since(it);
      return past(it);
    } catch (e) {
      if (!(e instanceof FloorError)) throw e;
      report(e);
      const { past: _p, ...rest } = it as Extract<BodyItem, { k: "atom" }>;
      delete (rest as { since?: Atom }).since;
      return rest as BodyItem;
    }
  };

  const go = (x: unknown): unknown => {
    if (!x || typeof x !== "object") return x;
    if (Array.isArray(x)) {
      let changed = false;
      const out = x.map((e) => { const n = go(e); if (n !== e) changed = true; return n; });
      return changed ? out : x;
    }
    const o = x as Record<string, unknown>;
    if ((o.k === "atom" || o.k === "not") && "atom" in o && (o.past || o.since)) return item(o as Extract<BodyItem, { k: "atom" | "not" }>);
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
 * The same for a query or statements from outside the program (the console, a host). Its operators
 * must read relations the program keeps for them already: a hidden relation's history
 * starts when the program does, so it can't be made after the fact.
 */
export function resolvePast<T>(x: T, hidden: ReadonlyMap<string, Hidden>, words: (w: Past | "since") => string = (w) => w): T {
  const go = (x: unknown): unknown => {
    if (!x || typeof x !== "object") return x;
    if (Array.isArray(x)) return x.map(go);
    const o = x as Record<string, unknown>;
    if ((o.k === "atom" || o.k === "not") && "atom" in o && (o.past || o.since)) {
      const it = o as Extract<BodyItem, { k: "atom" | "not" }>;
      if (it.k === "atom" && it.since) {
        throw new FloorError(`'${words("since")}' can only be used in the program, where it is kept from the first tick: add a rule that uses it`, it.loc);
      }
      const rel = pastRel(it.past!, it.atom.rel);
      if (!hidden.has(rel)) {
        throw new FloorError(`The program doesn't keep '${words(it.past!)} ${it.atom.rel}': use it in a rule, check or watch, so it is kept from the first tick`, it.loc);
      }
      const { past: _, ...rest } = it;
      return { ...rest, atom: { ...it.atom, rel } };
    }
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(o)) out[k] = k === "loc" || k === "c" ? val : go(val);
    return out;
  };
  return go(x) as T;
}
