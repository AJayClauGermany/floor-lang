// Relations with too many facts to list, worked out where they are used.
//
//   rule candidate(a, b, c) if a in range(1, 1000), b in range(a, 1000), c in range(b, 1000)
//   rule solution(a, b, c) if candidate(a, b, c), a + b + c = 1000, a * a + b * b = c * c
//
// A relation's facts are normally listed first and then read. `candidate` has about 166
// million, so that can't work. But no one needs them all: put the body of its rule in place
// of the atom that uses it, and its ranges and the conditions of `solution` are one query,
// which narrows every variable (search.ts) and finds the one answer in a few hundred tries.
//
// This is done only for a relation that certainly can't be listed, because it would pass
// MAX_FACTS: then its rule draws on ranges and lists that are known here, and a short trial
// finds more facts than that. Every other relation is listed, as always. So this never
// makes a program that works without it do more, or anything else.
//
// The answers must be those of listing the facts and reading them, so also the failures. A
// rule is put in place only if it can't itself fail: its conditions compare whole numbers
// that stay exact, with nothing to divide by zero. Its other atoms and `not`s read facts,
// and those are now read by the rule that uses it, which is how it learns of their changes.
//
// Where a relation can't be replaced (`why candidate(3, 4, 5)`, a host that lists it), a
// LazySet runs its rule for what is asked (engine.ts, tuples.ts).

import type { Atom, BodyItem, Decl, Expr } from "../core/model.ts";
import { FloorError } from "../core/errors.ts";
import type { RelInfo } from "./checker.ts";
import { rename } from "./formulas.ts";
import { exprRelations, isPattern, itemRel, refs, type Interp } from "./interp.ts";
import { RANGE, forward, numeric, type Box, type Num } from "./search.ts";
import { MAX_FACTS } from "./tuples.ts";
import { Builtin, Env, key } from "./values.ts";

type RuleDecl = Extract<Decl, { k: "rule" }>;
interface Template { head: Expr[]; body: BodyItem[]; vars: string[] }

/** The relations that are worked out where they are used, and how a query is rewritten to do that. */
export class Demand {
  private readonly rules = new Map<string, Template>();
  private bodies = new WeakMap<BodyItem[], BodyItem[]>();
  private origin = new WeakMap<BodyItem[], BodyItem[]>();
  private count = 0;
  constructor(private readonly interp: Interp) {}

  has(rel: string) { return this.rules.has(rel); }
  get size() { return this.rules.size; }
  names() { return [...this.rules.keys()]; }

  add(rel: string, head: Expr[], body: BodyItem[]) {
    const vars = new Set<string>();
    for (const it of body) itemNames(it, vars);
    this.rules.set(rel, { head, body, vars: [...vars].filter((n) => !n.startsWith("%")) }); // %range is a function
    this.bodies = new WeakMap(); // what was rewritten without it
  }

  /** The query as it was before `body` rewrote it. */
  written(items: BodyItem[]): BodyItem[] { return this.origin.get(items) ?? items; }

  /** A query with each use of such a relation replaced, also inside its comprehensions. The same array if there is none. */
  body(items: BodyItem[]): BodyItem[] {
    if (!this.rules.size || this.origin.has(items)) return items;
    let out = this.bodies.get(items);
    if (!out) {
      out = [];
      for (const raw of items) {
        const it = this.interp.normalize(raw);
        const rule = it.k === "atom" || it.k === "not" ? this.rules.get(it.atom.rel) : undefined;
        if (rule && (it.k === "atom" || it.k === "not") && it.atom.args.every(simple)) out.push(...this.replace(rule, it));
        else {
          const n = this.inside(raw) as BodyItem;
          if (n !== raw) this.interp.samePlace(raw, n);
          out.push(n);
        }
      }
      if (out.length === items.length && out.every((x, i) => x === items[i])) out = items;
      else this.origin.set(out, items);
      this.bodies.set(items, out);
    }
    return out;
  }

  rule(d: RuleDecl): RuleDecl {
    if (!this.rules.size) return d;
    const body = this.body(d.body), args = this.inside(d.head.args) as Expr[];
    return body === d.body && args === d.head.args ? d : { ...d, body, head: { ...d.head, args } };
  }

  /** The queries inside an expression, rewritten. */
  private inside(x: unknown): unknown {
    if (!x || typeof x !== "object") return x;
    if (Array.isArray(x)) {
      const out = x.map((v) => this.inside(v));
      return out.every((v, i) => v === x[i]) ? x : out;
    }
    const o = x as Record<string, unknown>;
    let out: Record<string, unknown> | undefined;
    for (const [k, v] of Object.entries(o)) {
      if (k === "loc" || k === "c") continue;
      const n = k === "body" && o.k === "comp" ? this.body(v as BodyItem[]) : this.inside(v);
      if (n !== v) (out ??= { ...o })[k] = n;
    }
    return out ?? x;
  }

  /** The rule's body in place of an atom that uses it. */
  private replace(rule: Template, it: Extract<BodyItem, { k: "atom" | "not" }>): BodyItem[] {
    const { args } = it.atom;
    // a variable of the rule is the variable it is matched with, or else one nobody can name
    const to = new Map<string, string>();
    rule.head.forEach((h, i) => { const u = args[i]; if (h.k === "var" && u.k === "var" && !to.has(h.name)) to.set(h.name, u.name); });
    for (const n of rule.vars) if (!to.has(n)) to.set(n, `_%${++this.count}.${n.replace(/^_%\d*\.?/, "")}`);
    const body = rename(rule.body, to) as BodyItem[];
    rule.head.forEach((h, i) => {
      const u = args[i];
      if (u.k === "wild" || (h.k === "var" && u.k === "var" && to.get(h.name) === u.name)) return;
      body.push({ k: "bind", pat: u, e: rename(h, to) as Expr, loc: it.loc });
    });
    if (it.k === "atom") return body;
    const loc = it.loc;
    return [{ k: "guard", e: { k: "call", fn: { k: "var", name: "%empty", loc }, args: [{ k: "comp", head: { k: "num", v: 0, loc }, body, once: true, loc }], loc }, loc }];
  }
}

/** An argument that is matched with a column as it is. Anything else might fail, or not, depending on which rows are read. */
function simple(e: Expr): boolean {
  switch (e.k) {
    case "var": case "wild": case "num": case "bool": return true;
    case "str": return e.parts.every((p) => typeof p === "string");
    case "unary": return e.op === "-" && simple(e.e);
    case "binary": return (e.op === "+" || e.op === "-" || e.op === "*") && simple(e.l) && simple(e.r);
    default: return false;
  }
}

function itemNames(it: BodyItem, out: Set<string>) {
  if (it.k === "atom" || it.k === "not") it.atom.args.forEach((a) => refs(a, out));
  else if (it.k === "guard") refs(it.e, out);
  else if (it.k !== "forall") { refs(it.pat, out); refs(it.e, out); }
}

/**
 * Find the relations of a program to work out where they are used. `queries` are the other
 * queries that become rules (checks, reactions, watches): every use by a rule has to be one
 * that can be replaced. `most`: how many facts are too many.
 */
export function findDemand(interp: Interp, rules: RuleDecl[], queries: BodyItem[][], rels: ReadonlyMap<string, RelInfo>, most = MAX_FACTS): Demand {
  const banned = new Set<string>();
  const byRel = new Map<string, RuleDecl[]>();
  for (const d of rules) byRel.set(d.head.rel, [...(byRel.get(d.head.rel) ?? []), d]);
  for (const [rel, ds] of byRel) {
    const info = rels.get(rel);
    if (ds.length > 1 || info?.kind !== "derived" || info.keys || info.lattice || info.past || info.view) banned.add(rel);
  }
  for (const r of rels.values()) if (r.of) banned.add(r.of); // `prev` keeps its facts
  if ([...byRel.keys()].every((r) => banned.has(r))) return new Demand(interp);

  /** What a rule's body reads, and whether one is under a plain `not`; nothing if it has an error. */
  const reads = (body: BodyItem[], head: Expr[]) => {
    const all = new Set<string>(), not = new Set<string>();
    try {
      for (const raw of body) {
        const it = interp.normalize(raw);
        if (it.k === "atom" || it.k === "not") { all.add(it.atom.rel); if (it.k === "not") not.add(it.atom.rel); }
        const exprs = it.k === "atom" || it.k === "not" ? it.atom.args : it.k === "guard" ? [it.e] : it.k === "forall" ? [] : [it.pat, it.e];
        for (const e of exprs) exprRelations(e, interp.isRel, all, interp.fnReads);
      }
      for (const e of head) exprRelations(e, interp.isRel, all, interp.fnReads);
    } catch (e) { if (!(e instanceof FloorError)) throw e; }
    return { all, not };
  };
  const graph = new Map([...byRel].map(([rel, ds]) => {
    const rs = ds.map((d) => reads(d.body, d.head.args));
    return [rel, { all: new Set(rs.flatMap((r) => [...r.all])), not: new Set(rs.flatMap((r) => [...r.not])) }] as const;
  }));
  const below = new Map<string, Set<string>>();
  /** Every relation that one depends on: itself too, if it is recursive. */
  const under = (rel: string): Set<string> => {
    let out = below.get(rel);
    if (!out) {
      out = new Set();
      const next = [rel];
      for (let r = next.pop(); r !== undefined; r = next.pop()) for (const q of graph.get(r)?.all ?? []) if (!out.has(q)) { out.add(q); next.push(q); }
      below.set(rel, out);
    }
    return out;
  };
  /** May have facts that are neither true nor false: some relation depends on itself through `not`. */
  const undefinedFacts = (rel: string) => [...under(rel)].some((r) => [...graph.get(r)?.not ?? []].some((q) => q === r || under(q).has(r)));

  for (;;) {
    const out = new Demand(interp);
    const done = new Set<string>();
    const visit = (rel: string) => {
      if (done.has(rel)) return;
      done.add(rel);
      graph.get(rel)?.all.forEach(visit); // a rule it uses may have to be put in place first
      if (banned.has(rel) || !byRel.has(rel) || under(rel).has(rel) || undefinedFacts(rel)) return;
      const d = byRel.get(rel)![0];
      try {
        const body = tooMany(interp, d.head.args, out.body(d.body), most);
        if (body) out.add(rel, d.head.args, body);
      } catch (e) { if (!(e instanceof FloorError)) throw e; } // the checker reports it
    };
    [...byRel.keys()].forEach(visit);
    if (!out.size) return out;
    // a rule that reads one in some other way needs its facts
    const left = new Set<string>();
    for (const b of [...rules.map((d) => ({ body: d.body, args: d.head.args })), ...queries.map((body) => ({ body, args: [] }))]) {
      try {
        const r = out.rule({ k: "rule", head: { rel: "", args: b.args, loc: NOWHERE }, body: b.body, loc: NOWHERE });
        for (const rel of reads(r.body, r.head.args).all) if (out.has(rel)) left.add(rel);
      } catch (e) { if (!(e instanceof FloorError)) throw e; }
    }
    if (!left.size) return out;
    left.forEach((r) => banned.add(r));
  }
}
const NOWHERE = { line: 0, col: 0, offset: 0, end: 0 };

/**
 * If a rule certainly gives more than `most` facts and can't fail: its body, normalized,
 * naming built-in functions so that no variable of another rule can hide them.
 */
function tooMany(interp: Interp, head: Expr[], raw: BodyItem[], most: number): BodyItem[] | null {
  const items = raw.map((it) => interp.normalize(it));
  if (!items.some((it) => it.k === "in")) return null;
  const local = new Set<string>();
  for (const it of items) {
    if (it.k === "atom") it.atom.args.forEach((a) => a.k === "var" && local.add(a.name));
    else if ((it.k === "in" || it.k === "bind") && it.pat.k === "var") local.add(it.pat.name);
    if (it.k === "bind" && it.e.k === "var") local.add(it.e.name);
  }
  const builtin = (e: Expr, name: string) => {
    if (e.k !== "var" || local.has(e.name)) return false;
    const f = interp.globals.get(e.name);
    return f instanceof Builtin && f.name === name;
  };
  const box: Box = { known: [], lo: [], hi: [] };
  const index = new Map<string, number>(); // the whole-number variables, with their bounds
  const other = new Set<string>(); // variables of lists and facts
  const num = (e: Expr): Num | null => {
    const n = numeric(e, (v) => index.get(v), builtin);
    return n && forward(n, box) ? n : null;
  };
  const set = (name: string, lo: number, hi: number) => {
    const x = index.get(name) ?? index.size;
    index.set(name, x);
    box.known[x] = true; box.lo[x] = lo; box.hi[x] = hi;
  };
  const has = (n: string) => index.has(n) || other.has(n);
  const fixed = (e: Expr) => e.k === "wild" || (simple(e) && (e.k === "num" || e.k === "bool" || e.k === "str"));
  /** A true-or-false expression that can't fail. */
  const test = (e: Expr): boolean => {
    if (e.k === "bool") return true;
    if (e.k === "unary") return e.op === "not" && test(e.e);
    if (e.k !== "binary") return false;
    if (e.op === "and" || e.op === "or") return test(e.l) && test(e.r);
    return (e.op === "==" || e.op === "<" || e.op === ">") && !!num(e.l) && !!num(e.r);
  };

  const pure: BodyItem[] = [];
  const picks = new Set<string>(); // the variables that ranges and lists give their values
  let product = 1;
  /** Take an item if what it needs is known. */
  const take = (it: BodyItem): boolean => {
    switch (it.k) {
      case "in": {
        if (it.pat.k !== "var") return false;
        let size: number, box: [number, number] | undefined;
        if (it.e.k === "call" && it.e.args.length === 2 && builtin(it.e.fn, "range")) {
          const from = num(it.e.args[0]), to = num(it.e.args[1]);
          if (!from || !to || to.hi - from.lo > RANGE) return false;
          size = Math.max(0, to.hi - from.lo);
          box = [from.lo, Math.max(from.lo, to.hi - 1)];
        } else if (it.e.k === "list" && !it.e.rest && it.e.items.every((x) => fixed(x) && x.k !== "wild")) {
          const xs = it.e.items.map((x) => (x.k === "num" && Number.isSafeInteger(x.v) ? x.v : NaN));
          size = xs.length;
          if (xs.length && !xs.some(Number.isNaN)) box = [Math.min(...xs), Math.max(...xs)];
        } else return false;
        if (has(it.pat.name)) return true; // one more condition on it
        if (box) set(it.pat.name, ...box); else other.add(it.pat.name);
        picks.add(it.pat.name);
        product *= size;
        return true;
      }
      case "bind": {
        for (const [x, e] of [[it.pat, it.e], [it.e, it.pat]]) {
          if (x.k !== "var" || has(x.name)) continue;
          const n = num(e);
          if (n) { set(x.name, n.lo, n.hi); return true; }
        }
        return !!num(it.pat) && !!num(it.e);
      }
      case "guard": return test(it.e);
      default: return false;
    }
  };
  // facts read by the rule: they are apart from the numbers, so each goes with all of them
  for (const it of items) if (it.k === "atom") for (const a of it.atom.args) if (a.k === "var") other.add(a.name); else if (!fixed(a)) return null;
  const facts = new Set(other);
  let rest = items.filter((it) => it.k !== "atom" && it.k !== "not");
  while (rest.length) {
    const wait = rest.filter((it) => {
      if (it.k === "in" && it.pat.k === "var" && facts.has(it.pat.name)) return true;
      if (!take(it)) return true;
      pure.push(it);
      return false;
    });
    if (wait.length === rest.length) return null;
    rest = wait;
  }
  // a missing fact leaves out a few; a `not` that leaves out nearly all would need as many facts itself
  for (const it of items) if (it.k === "not" && !it.atom.args.every((a) => fixed(a) || (a.k === "var" && has(a.name)))) return null;
  if (!head.every((h) => (h.k === "var" ? has(h.name) : h.k !== "wild" && (fixed(h) || !!num(h))))) return null;
  if (product <= most) return null;

  // try it: a rule can look at many candidates for a few answers, and then it is best listed
  const shown = head.filter((h) => [...refs(h)].every((n) => !facts.has(n)));
  const apart = [...picks].every((n) => shown.some((h) => h.k === "var" && h.name === n)) && pure.every((it) => it.k !== "in" || it.e.k !== "list");
  const seen = new Set<string>();
  let n = 0;
  const before = interp.allowance;
  interp.allow(2 * most);
  try {
    const env = new Env(new Map());
    interp.run(interp.plan(pure, new Set()).steps, 0, env, {}, (e) => {
      if (apart) n++; else { seen.add(shown.map((h) => key(interp.eval(h, e, {}))).join("\u0001")); n = seen.size; }
      if (n > most) throw ENOUGH;
    });
    return null;
  } catch (e) {
    if (e !== ENOUGH) { if (e instanceof FloorError) return null; throw e; }
  } finally { interp.allowance = before; }

  const named = (e: unknown): unknown => rename(e, new Map(["range", "abs"].flatMap((f) => [...interp.globals].flatMap(([n, v]) => (v instanceof Builtin && v.name === f && !local.has(n) ? [[n, `%${f}`] as const] : [])))));
  return (named(items) as BodyItem[]).map((it) => (it.k === "in" ? { ...it, once: true } : it));
}
const ENOUGH = Symbol("enough");
