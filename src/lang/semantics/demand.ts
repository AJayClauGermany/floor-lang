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
// MAX_FACTS. Every other relation is listed, as always. So this never makes a program that
// works without it do more, or anything else. There are two ways to find out:
//
// - Before the program runs: the rule draws on ranges and lists that are known here, and a
//   short trial finds more facts than that (`tooMany`).
// - While it runs, for a rule whose number of facts depends on others, such as the join of
//   the factors of a probability model (`candidates`). Its facts are counted, without going
//   through them, by the method of eliminate.ts, or else it is listed until it is too large.
//   The runtime then goes on with a variant of the program (checker.ts, `unlist`).
//
// The answers must be those of listing the facts and reading them, so also the failures. In
// the first case a rule is put in place only if it can't itself fail: its conditions compare
// whole numbers that stay exact, with nothing to divide by zero. In the second, a calculation
// that fails is reported by whatever needs that fact, so no answer is drawn from a missing
// one. Its other atoms and `not`s read facts, and those are now read by the rule that uses
// it, which is how it learns of their changes.
//
// Where a relation can't be replaced (`why candidate(3, 4, 5)`, a host that lists it), a
// LazySet runs its rule for what is asked (engine.ts, tuples.ts).

import type { Atom, BodyItem, Decl, Expr } from "../core/model.ts";
import { FloorError } from "../core/errors.ts";
import type { RelInfo } from "./checker.ts";
import { rename } from "./formulas.ts";
import { boundBy, exprRelations, itemRel, patVars, refs, type Interp } from "./interp.ts";
import { RANGE, forward, numeric, type Box, type Num } from "./search.ts";
import { MAX_FACTS } from "./tuples.ts";
import { Builtin, Env, key } from "./values.ts";

type RuleDecl = Extract<Decl, { k: "rule" }>;
interface Template { head: Expr[]; body: BodyItem[]; vars: string[] }

/** A relation that may turn out to have too many facts to list. */
export interface Candidate {
  head: Expr[];
  body: BodyItem[];
  /** `len([0 for its rule's body])`, telling solutions apart by the columns that are variables: it has at least that many facts. */
  count?: Extract<Expr, { k: "call" }>;
}

/** The relations that are worked out where they are used, and how a query is rewritten to do that. */
export class Demand {
  private readonly rules = new Map<string, Template>();
  private bodies = new WeakMap<BodyItem[], BodyItem[]>();
  private origin = new WeakMap<BodyItem[], BodyItem[]>();
  private count = 0;
  private readonly given = new Map<string, { head: Expr[]; body: BodyItem[] }>();
  /** Those that may have to be added while the program runs. */
  readonly candidates = new Map<string, Candidate>();
  constructor(private readonly interp: Interp, /** how many facts are too many */ readonly most = MAX_FACTS) {}

  /** These relations and some of the candidates. */
  with(names: Iterable<string>): Demand {
    const all = new Map(this.given);
    for (const n of names) all.set(n, this.candidates.get(n)!);
    const out = new Demand(this.interp, this.most), done = new Set<string>();
    out.count = this.count;
    const visit = (rel: string) => {
      const t = all.get(rel);
      if (!t || done.has(rel)) return;
      done.add(rel);
      const reads = new Set<string>();
      const vars = boundBy(t.body);
      for (const it of t.body) itemRelations(this.interp, it, reads, vars);
      reads.forEach(visit); // a rule it uses is put in place first
      out.add(rel, t.head, out.body(t.body));
      out.given.set(rel, t);
    };
    [...all.keys()].forEach(visit);
    for (const [rel, c] of this.candidates) if (!all.has(rel)) out.candidates.set(rel, c);
    return out;
  }

  has(rel: string) { return this.rules.has(rel); }
  get size() { return this.rules.size; }
  names() { return [...this.rules.keys()]; }

  add(rel: string, head: Expr[], body: BodyItem[]) {
    const vars = new Set<string>();
    for (const it of body) itemNames(it, vars);
    this.rules.set(rel, { head, body, vars: [...vars].filter((n) => !n.startsWith("%")) }); // %range is a function
    this.given.set(rel, { head, body });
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

function itemRelations(interp: Interp, it: BodyItem, out: Set<string>, vars: ReadonlySet<string>) {
  if (it.k === "atom" || it.k === "not") out.add(itemRel(it));
  for (const e of it.k === "atom" || it.k === "not" ? it.atom.args : it.k === "guard" ? [it.e] : it.k === "forall" ? [] : [it.pat, it.e]) exprRelations(e, interp.isRel, out, interp.fnReads, vars);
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
  if ([...byRel.keys()].every((r) => banned.has(r))) return new Demand(interp, most);

  /** What a rule's body reads, and whether one is under a plain `not`; nothing if it has an error. */
  const reads = (body: BodyItem[], head: Expr[]) => {
    const all = new Set<string>(), not = new Set<string>();
    try {
      const items = body.map((it) => interp.normalize(it)), vars = boundBy(items);
      for (const it of items) {
        if (it.k === "atom" || it.k === "not") { all.add(it.atom.rel); if (it.k === "not") not.add(it.atom.rel); }
        itemRelations(interp, it, all, vars);
      }
      for (const e of head) exprRelations(e, interp.isRel, all, interp.fnReads, vars);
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

  /** Relations of some that a rule or another query reads in a way that needs their facts. */
  const needed = (d: Demand) => {
    const left = new Set<string>();
    for (const b of [...rules.map((d) => ({ body: d.body, args: d.head.args })), ...queries.map((body) => ({ body, args: [] }))]) {
      try {
        const r = d.rule({ k: "rule", head: { rel: "", args: b.args, loc: NOWHERE }, body: b.body, loc: NOWHERE });
        for (const rel of reads(r.body, r.head.args).all) if (d.has(rel)) left.add(rel);
      } catch (e) { if (!(e instanceof FloorError)) throw e; }
    }
    return left;
  };
  /** The other relations that could be worked out where they are used, if they turn out too large. */
  const later = (out: Demand) => {
    const may = new Map<string, Candidate>();
    for (const [rel, [d]] of byRel) {
      if (banned.has(rel) || out.has(rel) || under(rel).has(rel) || undefinedFacts(rel)) continue;
      try {
        const c = candidate(interp, d);
        if (c) may.set(rel, c);
      } catch (e) { if (!(e instanceof FloorError)) throw e; }
    }
    for (;;) {
      out.candidates.clear();
      may.forEach((c, rel) => out.candidates.set(rel, c));
      const left = may.size ? needed(out.with(may.keys())) : [];
      let changed = false;
      for (const rel of left) if (may.delete(rel)) changed = true;
      if (!changed) return out;
    }
  };

  for (;;) {
    const out = new Demand(interp, most);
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
    if (!out.size) return later(out);
    // a rule that reads one in some other way needs its facts
    const left = needed(out);
    if (!left.size) return later(out);
    left.forEach((r) => banned.add(r));
  }
}

/**
 * A rule that can be put in place of an atom, whatever its facts: a join, with conditions
 * and calculations. Its atoms' arguments are matched as they are, and no name in it means
 * something else where it is put.
 */
function candidate(interp: Interp, d: RuleDecl): Candidate | null {
  const items = d.body.map((it) => interp.normalize(it));
  for (const it of items) {
    if (it.k === "forall") return null;
    if ((it.k === "atom" || it.k === "not") && !it.atom.args.every(simple)) return null;
  }
  if (!items.some((it) => it.k === "atom" || it.k === "in")) return null;
  // functions it uses: by a name that no variable of another rule can hide
  const locals = new Set(interp.plan(d.body, new Set(), undefined, d.head.args).locals);
  const inner = new Set<string>(); // variables of the queries inside its conditions
  if (!inside(items, inner) || !d.head.args.every((a) => inside(a, inner))) return null;
  const names = new Set<string>();
  items.forEach((it) => itemNames(it, names));
  d.head.args.forEach((a) => refs(a, names));
  const to = new Map<string, string>();
  for (const n of names) {
    const v = interp.globals.get(n);
    if (v === undefined || locals.has(n) || n.startsWith("%")) continue;
    if (inner.has(n) || interp.fnReads.has(n)) return null;
    to.set(n, `%.${n}`);
    interp.globals.set(`%.${n}`, v);
  }
  // in a rule, `x in xs` asks whether x is in the list: a fact is one however often it is found
  const body = (rename(items, to) as BodyItem[]).map((it) => interp.asIs(it.k === "in" ? { ...it, once: true } : it)), head = rename(d.head.args, to) as Expr[];

  // how many facts are there at least?
  const shown = new Set(head.flatMap((h) => (h.k === "var" ? [h.name] : [])));
  let counted = body;
  for (let n = -1; n !== counted.length;) {
    // `w = p * q`, which nothing else needs: a column, but not one that tells more facts apart
    n = counted.length;
    counted = counted.filter((it) => {
      if (it.k !== "bind") return true;
      const x = [it.pat, it.e].find((e) => e.k === "var" && locals.has(e.name)) as { name: string } | undefined;
      const others = new Set<string>();
      for (const o of counted) if (o !== it) itemNames(o, others);
      if (!x || others.has(x.name) || refs(it.pat === (x as unknown) ? it.e : it.pat).has(x.name)) return true;
      shown.delete(x.name);
      return false;
    });
  }
  if (!shown.size || !counted.length) return { head, body };
  const hide = new Map([...locals].filter((n) => !shown.has(n)).map((n) => [n, `_%.${n}`]));
  const loc = d.loc;
  return {
    head, body, count: {
      k: "call", fn: { k: "var", name: "%len", loc }, loc,
      args: [{ k: "comp", head: { k: "num", v: 0, loc }, body: (rename(counted, hide) as BodyItem[]).map((it) => interp.asIs(it)), loc }],
    },
  };
}

/**
 * Collect the names that queries inside a condition give a value, or say that it has
 * something that can't be put in place: a hidden variable doesn't tell solutions apart, so
 * a query there may only ask whether there is an answer (`forall`, `not (...)`), and what
 * a lambda, let or match names could be the name of a variable it is put with.
 */
function inside(x: unknown, out: Set<string>, empty = false): boolean {
  if (!x || typeof x !== "object") return true;
  if (Array.isArray(x)) return x.every((v) => inside(v, out, empty));
  const o = x as Expr & Record<string, unknown>;
  if (o.k === "lambda" || o.k === "let" || o.k === "match" || (o.k === "comp" && !empty)) return false;
  if (o.k === "comp") {
    for (const it of o.body) {
      if (it.k === "atom") it.atom.args.forEach((a) => patVars(a, out));
      else if (it.k === "in") patVars(it.pat, out);
      else if (it.k === "bind") { patVars(it.pat, out); patVars(it.e, out); }
    }
  }
  const e = o.k === "call" && o.fn.k === "var" && o.fn.name === "%empty";
  return Object.entries(o).every(([k, v]) => k === "loc" || k === "c" || inside(v, out, e));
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
