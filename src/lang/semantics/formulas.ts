// First-order queries: `forall`, and `or`, `and` and `not` over relations.
//
// A query is a conjunction of items, its variables existentially quantified. First-order
// logic adds disjunction, negation of a whole formula, and universal quantification. The
// Lloyd–Topor transformation (1984) turns each of these into what Datalog already has.
// Floor compiles them away before anything else reads the program:
//
//   rule h if a, (b or c), d     two rules: h if a, b, d   and   h if a, c, d
//                                (only at the top of a rule body, so recursion through
//                                `or` stays positive, as if the two rules were written)
//
//   q or r (anywhere else)       v̄ in [v̄ for q] ++ [v̄ for r]
//                                (v̄: the variables both sides name; none: a condition)
//
//   not (q and r)                %empty([0 for q, r])
//
//   forall q { r }               %empty([0 for q, not r])
//                                (`not r` for one atom; %empty([0 for r]) for more)
//
// A comprehension runs with the bindings of the query around it, so the nested queries
// see the outer variables; and because the engine already treats a comprehension as a
// read under negation, stratification and incremental evaluation are unchanged.
// `%empty` is the builtin `empty`, under a name no program can redefine.

import type { Atom, BodyItem, Decl, Expr, Program } from "../core/model.ts";
import type { Loc } from "../core/errors.ts";
import { isPattern, patVars, refs } from "./interp.ts";

/** The builtin `empty`, under a name programs can't shadow. */
export const EMPTY = "%empty";

export interface Formulas {
  ast: Program;
  /** a rewritten declaration -> the declaration as written */
  written: Map<Decl, Decl>;
  /** where an item was compiled from a formula: its location -> the item as written */
  shown: Map<Loc, BodyItem>;
}

/** Names the program uses as relations: declared, stated, derived, inserted, actor kinds and state. */
function relationNames(ast: Program): Set<string> {
  const out = new Set<string>(["now"]);
  const stmts = (ss: unknown): void => {
    if (!ss || typeof ss !== "object") return;
    if (Array.isArray(ss)) { ss.forEach(stmts); return; }
    const o = ss as Record<string, unknown>;
    if ((o.k === "insert" || o.k === "retract") && o.atom) out.add((o.atom as Atom).rel);
    for (const [k, v] of Object.entries(o)) if (k !== "loc" && k !== "c") stmts(v);
  };
  for (const d of ast.decls) {
    switch (d.k) {
      case "rel": out.add(d.name); break;
      case "alias": out.add(d.name); break;
      case "fact": d.atoms.forEach((a) => out.add(a.rel)); break;
      case "rule": out.add(d.head.rel); break;
      case "interface": out.add(d.name); break;
      case "actor":
        out.add(d.name);
        d.params.forEach((p) => out.add(`${d.name}.${p}`));
        d.state.forEach((s) => out.add(`${d.name}.${s.name}`));
        stmts(d.handlers);
        break;
      case "at": stmts(d.block); break;
    }
  }
  return out;
}

/** Rename variables throughout, except where a function parameter shadows them. */
export function rename(x: unknown, to: ReadonlyMap<string, string>): unknown {
  if (!x || typeof x !== "object") return x;
  if (Array.isArray(x)) return x.map((v) => rename(v, to));
  const o = x as Record<string, unknown>;
  if (o.k === "var" && typeof o.name === "string" && to.has(o.name)) return { ...o, name: to.get(o.name) };
  if (o.k === "lambda") {
    const params = o.params as string[];
    if (params.some((p) => to.has(p))) return rename(o, new Map([...to].filter(([n]) => !params.includes(n))));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) out[k] = k === "loc" || k === "c" ? v : rename(v, to);
  return out;
}

/** What a name in a query refers to. */
export interface Names {
  isRel(name: string): boolean;
  isFn(name: string): boolean;
  isKind(name: string): boolean;
}

/** Compile `forall` and connectives over relations away (see the top of this file). */
export function desugarFormulas(ast: Program, globals: ReadonlySet<string>): Formulas {
  const fns = new Set([...globals, ...ast.decls.flatMap((d) => (d.k === "fn" ? [d.name] : []))]);
  const rels = relationNames(ast);
  const kinds = new Set(ast.decls.flatMap((d) => (d.k === "actor" || d.k === "interface" ? [d.name] : [])));
  const c = compiler({ isRel: (n) => rels.has(n), isFn: (n) => fns.has(n), isKind: (n) => kinds.has(n) });
  const written = new Map<Decl, Decl>();
  const decls: Decl[] = [];
  for (const d of ast.decls) {
    const parts = d.k === "rule" ? c.expand(d) : [d];
    for (const p of parts) {
      const n = c.go(p) as Decl;
      if (n !== d) written.set(n, d);
      decls.push(n);
    }
  }
  return { ast: written.size ? { ...ast, decls } : ast, written, shown: c.shown };
}

/** The same for input from outside the program: a console query, a statement. */
export function resolveFormulas<T>(x: T, names: Names): T {
  return compiler(names).go(x) as T;
}

function compiler(names: Names) {
  const shown = new Map<Loc, BodyItem>();
  let fresh = 0;

  /** The atom an expression stands for, if it reads a relation. */
  const leaf = (e: Expr): Atom | null => {
    if (e.k === "call" && e.fn.k === "var" && names.isRel(e.fn.name) && !names.isFn(e.fn.name)) return { rel: e.fn.name, args: e.args, loc: e.loc };
    if (e.k === "qcall") return { rel: `${e.cls}.${e.name}`, args: e.args, loc: e.loc };
    if (e.k === "ctor" && names.isKind(e.name)) return { rel: e.name, args: e.args, loc: e.loc };
    return null;
  };
  /** Does a boolean expression combine relations with and, or, not? */
  const logical = (e: Expr): boolean => {
    if (leaf(e)) return true;
    if (e.k === "binary" && (e.op === "and" || e.op === "or")) return logical(e.l) || logical(e.r);
    if (e.k === "unary" && e.op === "not") return logical(e.e);
    return false;
  };

  /** A formula to compile: connectives over relations. A lone relation used as a condition already works. */
  const compound = (e: Expr): boolean => logical(e) && !leaf(e);

  const zero = (loc: Loc): Expr => ({ k: "num", v: 0, loc });
  const comp = (head: Expr, body: BodyItem[], loc: Loc): Expr => ({ k: "comp", head, body, loc });
  const empty = (body: BodyItem[], loc: Loc): Expr => ({ k: "call", fn: { k: "var", name: EMPTY, loc }, args: [comp(zero(loc), body, loc)], loc });

  /** Variables a query binds: the pattern variables of its atoms, bindings and list elements. */
  const boundBy = (body: BodyItem[]): Set<string> => {
    const out = new Set<string>();
    for (const it of body) {
      if (it.k === "atom") it.atom.args.forEach((a) => isPattern(a) && patVars(a, out));
      else if ((it.k === "bind" || it.k === "in") && isPattern(it.pat)) patVars(it.pat, out);
      else if (it.k === "bind" && isPattern(it.e)) patVars(it.e, out);
    }
    return out;
  };

  /** `not x`: an absence for one atom, else no solution of x. */
  const negation = (x: BodyItem[], loc: Loc): BodyItem => {
    if (x.length === 1 && x[0].k === "atom" && !x[0].since && !x[0].past) return { k: "not", atom: x[0].atom, ...(x[0].prev ? { prev: true as const } : {}), loc };
    return { k: "guard", e: empty(x, loc), loc };
  };

  /** The items a boolean expression stands for, when it is used as a query item. */
  const items = (e: Expr): BodyItem[] => {
    const a = leaf(e);
    if (a) return [{ k: "atom", atom: a, loc: e.loc }];
    if (!logical(e)) return [{ k: "guard", e: expr(e), loc: e.loc }];
    if (e.k === "binary" && e.op === "and") return [...items(e.l), ...items(e.r)];
    const out = e.k === "unary" ? negation(items(e.e), e.loc) : disjunction(e as Extract<Expr, { k: "binary" }>);
    shown.set(out.loc, { k: "guard", e, loc: e.loc }); // explanations show the formula as written
    return [out];
  };
  const disjuncts = (e: Expr): Expr[] => (e.k === "binary" && e.op === "or" ? [...disjuncts(e.l), ...disjuncts(e.r)] : [e]);
  const disjunction = (e: Extract<Expr, { k: "binary" }>): BodyItem => {
    const bodies = disjuncts(e).map(items);
    // the variables every way through binds come out of the formula; the others must be bound before it
    const sets = bodies.map(boundBy);
    const vars = [...sets[0]].filter((n) => sets.every((s) => s.has(n))).sort();
    const loc = e.loc;
    if (!vars.length) {
      const all = bodies.map((b) => comp(zero(loc), b, loc)).reduce((x, y) => ({ k: "binary", op: "++", l: x, r: y, loc }));
      return { k: "guard", e: { k: "unary", op: "not", e: { k: "call", fn: { k: "var", name: EMPTY, loc }, args: [all], loc }, loc }, loc };
    }
    const tuple = (to?: Map<string, string>): Expr => {
      const v = (n: string): Expr => ({ k: "var", name: to?.get(n) ?? n, loc });
      return vars.length === 1 ? v(vars[0]) : { k: "list", items: vars.map(v), loc };
    };
    // inside each list the shared variables get fresh names: the list is computed first, and
    // `in` then binds them (or, when they are bound already, keeps only matching rows)
    const all = bodies.map((b) => {
      const to = new Map(vars.map((n) => [n, `%${++fresh}.${n}`]));
      return comp(tuple(to), rename(b, to) as BodyItem[], loc);
    }).reduce((x, y) => ({ k: "binary", op: "++", l: x, r: y, loc }));
    return { k: "in", pat: tuple(), e: all, once: true, loc };
  };

  /** A query item, compiled; formulas become one or more items. */
  const item = (it: BodyItem): BodyItem[] => {
    if (it.k === "forall") {
      const cond = body(it.cond), then = body(it.then);
      const out: BodyItem = { k: "guard", e: empty([...cond, negation(then, it.loc)], it.loc), loc: it.loc };
      shown.set(it.loc, it);
      return [out];
    }
    if (it.k === "guard" && compound(it.e)) {
      return items(it.e);
    }
    return [go(it) as BodyItem];
  };
  const body = (b: BodyItem[]): BodyItem[] => b.flatMap(item);
  /** An expression with the queries inside it compiled. */
  const expr = (e: Expr): Expr => go(e) as Expr;

  const isItem = (o: Record<string, unknown>) => o.k === "forall" || (o.k === "guard" && "e" in o);
  const go = (x: unknown): unknown => {
    if (!x || typeof x !== "object") return x;
    if (Array.isArray(x)) {
      let changed = false;
      const out: unknown[] = [];
      for (const v of x) {
        const o = v as Record<string, unknown>;
        if (v && typeof v === "object" && !Array.isArray(v) && isItem(o)) {
          const n = item(v as BodyItem);
          if (n.length !== 1 || n[0] !== v) changed = true;
          out.push(...n);
        } else {
          const n = go(v);
          if (n !== v) changed = true;
          out.push(n);
        }
      }
      return changed ? out : x;
    }
    const o = x as Record<string, unknown>;
    let out: Record<string, unknown> | null = null;
    for (const [k, val] of Object.entries(o)) {
      if (k === "loc" || k === "c") continue;
      const n = go(val);
      if (n !== val) (out ??= { ...o })[k] = n;
    }
    return out ?? o;
  };

  /** A rule whose body has `or` at the top becomes one rule per way through it. */
  const expand = (d: Extract<Decl, { k: "rule" }>): Extract<Decl, { k: "rule" }>[] => {
    let ways: BodyItem[][] = [[]];
    for (const it of d.body) {
      const parts = it.k === "guard" && compound(it.e) ? splitAnd(it.e) : [it];
      for (const p of parts) {
        const alts = p.k === "guard" && p.e.k === "binary" && p.e.op === "or" && compound(p.e) ? disjuncts(p.e).map(items) : [[p]];
        ways = ways.flatMap((w) => alts.map((a) => [...w, ...a]));
      }
    }
    if (ways.length === 1) return [d];
    return ways.map((b) => ({ ...d, body: b }));
  };
  const splitAnd = (e: Expr): BodyItem[] =>
    e.k === "binary" && e.op === "and" && logical(e) ? [...splitAnd(e.l), ...splitAnd(e.r)] : [{ k: "guard", e, loc: e.loc }];

  return { go, expand, shown };
}
