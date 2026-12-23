// The reactive core: evaluates rules stratum by stratum, recomputing only what changed.
//
// For each stratum (a group of mutually recursive rules) we pick one of three modes:
//   skipped      none of its inputs changed this tick, so its previous result is reused
//   incremental  only what the change can affect is re-derived (see below)
//   recomputed   the stratum is evaluated from scratch (still semi-naive)
//
// A recursive stratum is incremental when the inputs that changed are read positively.
// If they only gained facts, semi-naive evaluation continues from the new facts. If
// they lost facts, it uses delete and re-derive (DRed, Gupta, Mumick & Subrahmanian
// 1993): delete every fact that had a derivation through a lost fact, put back those
// that can still be derived in one step, and continue semi-naively from those and from
// the new input facts. A changed input read under `not` or in an aggregate makes a
// recursive stratum recomputed.
//
// A non-recursive stratum is always incremental. For each rule it finds the solutions
// the change can affect, in the old database and in the new one:
//   - solutions that use a removed fact (old) or an added fact (new) in a positive atom;
//   - solutions whose key, a rule variable, matches a changed fact read under `not` or
//     inside an expression: `not price(item, _)` is keyed by `item`;
//   - solutions in a group whose aggregate changed (see aggregates.ts).
// Tuples derived from the old ones are removed unless they can still be derived; tuples
// derived from the new ones are added. Only a read that no rule variable keys forces
// the whole rule to be re-run, in both databases.

import { FloorError, type Loc } from "../core/errors.ts";
import { isPattern, patVars, type Ctx, type DbView, type Plan } from "./interp.ts";
import { relLabel, type CompiledProgram, type RuleInfo, type Stratum } from "./checker.ts";
import { LazySet, MAX_FACTS, TupleSet, diff, type Delta, type Tuple } from "./tuples.ts";
import { Ctor, Env, Rec, compare, isFn, show, tupleKey, type Value } from "./values.ts";
import { build, groupKey, ruleReads, update, valueOf, type AggSite, type AggState } from "./aggregates.ts";
import * as H from "./hamt.ts";

export type StratumMode = "skipped" | "incremental" | "recomputed";

export interface StratumStat {
  index: number;
  rels: string[];
  mode: StratumMode;
  reason: string;
  derivations: number; // tuples newly derived during this evaluation
  rounds: number;
}

export interface EvalResult {
  /** The program it was evaluated with: a variant of the one given if a relation was too large to list (`unlist`). */
  prog: CompiledProgram;
  derived: Map<string, TupleSet>;
  deltas: Map<string, Delta>; // changes to derived relations
  stats: StratumStat[];
  /** running aggregate state, to pass to the next evaluation */
  aggs: AggState;
  /**
   * Views (the hidden relations of checks, reactions and watches) whose query failed.
   * They keep their last good answer, are reported by the runtime like a failed check,
   * and are evaluated from scratch next time.
   */
  viewErrors: Map<string, FloorError>;
  /**
   * Under the well-founded semantics: the facts of each relation that are neither true
   * nor false (only relations that have some). `derived` holds only the true facts.
   */
  undef: Map<string, TupleSet>;
}

/** How deeply constructors, lists and records in a derived fact may nest: past it, a rule is building values without end. */
const MAX_DEPTH = 500;

function nestedPast(v: Value, n: number): boolean {
  if (n < 0) return true;
  if (Array.isArray(v)) return v.some((x) => typeof x === "object" && nestedPast(x, n - 1));
  if (v instanceof Ctor) return v.args.some((x) => typeof x === "object" && nestedPast(x, n - 1));
  if (v instanceof Rec) return Object.values(v.fields).some((x) => typeof x === "object" && nestedPast(x, n - 1));
  return false;
}
const STOP = Symbol("stop");
const MAX_ROUNDS = 10_000;
const SMALL = 200;

/**
 * Evaluate all strata. A relation that turns out too large to list, but needn't be listed,
 * is worked out where it is used from then on (demand.ts).
 * @param base     contents of every non-derived relation (after this tick's changes)
 * @param prev     derived relations from the previous tick (null = first evaluation)
 * @param changes  what changed in non-derived relations this tick (ignored when prev is null)
 * @param oldBase  non-derived relations before this tick's changes
 * @param prevAggs aggregate state from the previous evaluation
 */
export function evaluate(
  prog: CompiledProgram,
  base: Map<string, TupleSet>,
  prev: Map<string, TupleSet> | null,
  changes: Map<string, Delta>,
  oldBase: Map<string, TupleSet> | null = null,
  prevAggs: AggState | null = null,
  prevViewErrors: ReadonlyMap<string, FloorError> | null = null,
  prevUndef: ReadonlyMap<string, TupleSet> | null = null,
): EvalResult {
  const given = prog, work = prog.interp.allowance, before = work.tried;
  for (;;) {
    try {
      return evaluateWith(prog, prog !== given, base, prev, changes, oldBase, prevAggs, prevViewErrors, prevUndef);
    } catch (e) {
      if (!(e instanceof TooManyFacts) || !prog.interp.demand?.candidates.has(e.rel)) throw e;
      try { prog = prog.unlist(e.rel); } catch (x) { throw x instanceof FloorError ? e : x; }
      work.tried = before;
    }
  }
}

/**
 * `afresh`: the last tick was evaluated with other rules. Theirs may add fractions up in
 * another order, and a fact is found again by its exact value, so nothing is updated from
 * the last tick's facts. They are still what the changes are told from.
 */
function evaluateWith(
  prog: CompiledProgram, afresh: boolean, base: Map<string, TupleSet>, prev: Map<string, TupleSet> | null, changes: Map<string, Delta>, oldBase: Map<string, TupleSet> | null,
  prevAggs: AggState | null, prevViewErrors: ReadonlyMap<string, FloorError> | null, prevUndef: ReadonlyMap<string, TupleSet> | null,
): EvalResult {
  const viewErrors = new Map<string, FloorError>();
  const undef = new Map<string, TupleSet>();
  const derived = new Map<string, TupleSet>();
  const deltas = new Map<string, Delta>();
  const stats: StratumStat[] = [];
  const allChanges = new Map(changes);
  const aggs: AggState = new Map();
  const reads = ruleReads(prog);
  const changedNonEmpty = (r: string) => {
    const d = allChanges.get(r);
    return !!d && (d.added.length > 0 || d.removed.length > 0);
  };

  for (const s of prog.strata) {
    if (s.onDemand) {
      const [r] = s.rels;
      const same = prev && !afresh && ![...s.inputs].some(changedNonEmpty);
      derived.set(r, same ? prev.get(r)! : onDemand(prog, s.rules[0], { get: (rel) => derived.get(rel) ?? base.get(rel) }));
      stats.push({ index: s.index, rels: s.rels, mode: "skipped", reason: "too many facts to list, so they are worked out where they are used", derivations: 0, rounds: 0 });
      continue;
    }
    if (s.threeValued) {
      // Recomputed whenever an input changed, or has or had undefined facts (a change to
      // those isn't in the changes). Skipped otherwise, keeping its undefined facts.
      const changed = [...s.inputs].filter(changedNonEmpty);
      if (prev && !afresh && !changed.length && ![...s.inputs].some((r) => undef.has(r) || prevUndef?.has(r))) {
        for (const r of s.rels) {
          derived.set(r, prev.get(r)!);
          const u = prevUndef?.get(r);
          if (u) undef.set(r, u);
        }
        stats.push({ index: s.index, rels: s.rels, mode: "skipped", reason: "no inputs changed", derivations: 0, rounds: 0 });
        continue;
      }
      let res: ReturnType<typeof wellFounded>;
      try {
        res = wellFounded(prog, s, base, derived, undef);
      } catch (e) {
        const view = s.rels.length === 1 && !!prog.rels.get(s.rels[0])!.view;
        if (!(e instanceof FloorError) || e.fatal || !view) throw e;
        const r = s.rels[0];
        viewErrors.set(r, e);
        derived.set(r, prev?.get(r) ?? new TupleSet(prog.rels.get(r)!.arity));
        deltas.set(r, { added: [], removed: [] });
        allChanges.set(r, { added: [], removed: [] });
        stats.push({ index: s.index, rels: s.rels, mode: "recomputed", reason: `failed: ${e.message}`, derivations: 0, rounds: 0 });
        continue;
      }
      let undefined_ = 0;
      for (const r of s.rels) {
        const before = prev?.get(r);
        const t = res.certain.get(r)!;
        const d = diff(before, t);
        derived.set(r, before && !d.added.length && !d.removed.length ? before : t);
        deltas.set(r, d);
        allChanges.set(r, d);
        const u = new TupleSet(t.arity);
        for (const x of res.possible.get(r)!.sorted()) if (!t.has(x)) u.add(x);
        if (u.size) { undef.set(r, u); undefined_ += u.size; }
      }
      const why = !prev ? "first evaluation" : changed.length ? `${changed.map((r) => `'${relLabel(prog, r)}'`).join(", ")} changed` : "an input has undefined facts";
      const how = s.wellFounded
        ? `well-founded semantics, ${res.rounds} alternations; ${undefined_ ? `${undefined_} fact${undefined_ === 1 ? "" : "s"} undefined` : "every fact true or false"}`
        : `once for what is certain and once for what is possible${undefined_ ? `; ${undefined_} undefined` : ""}`;
      stats.push({ index: s.index, rels: s.rels, mode: "recomputed", reason: `${why} (${how})`, derivations: res.derivations, rounds: res.rounds });
      continue;
    }
    const sites = s.recursive ? [] : s.rules.flatMap((r) => reads.get(r.id)!.sites);
    const changedInputs = [...s.inputs].filter(changedNonEmpty);
    let mode: StratumMode;
    let reason: string;
    const view = s.rels.length === 1 && !!prog.rels.get(s.rels[0])!.view;
    const lattice = s.rels.find((r) => prog.rels.get(r)!.lattice);
    if (!prev) { mode = "recomputed"; reason = "first evaluation"; }
    else if (afresh) { mode = "recomputed"; reason = "a relation has become too large to list, so the rules that use it work out its facts themselves"; }
    else if (view && prevViewErrors?.has(s.rels[0])) { mode = "recomputed"; reason = "its query failed last time"; }
    else if (changedInputs.length === 0) { mode = "skipped"; reason = "no inputs changed"; }
    else if (lattice) {
      // new facts can only improve a min/max column, so they extend the last answer;
      // a lost fact may have given a best value, and the next best was never kept
      const lost = changedInputs.find((r) => allChanges.get(r)!.removed.length > 0);
      const nonPos = changedInputs.find((r) => s.nonPosInputs.has(r));
      const fn = prog.rels.get(lattice)!.lattice!.fn;
      if (lost) { mode = "recomputed"; reason = `'${lost}' lost facts, and '${lattice}' keeps only its ${fn === "min" ? "smallest" : "largest"} values`; }
      else if (nonPos) { mode = "recomputed"; reason = `'${relLabel(prog, nonPos)}' is read under not / in an aggregate`; }
      else { mode = "incremental"; reason = `new facts in ${changedInputs.map((r) => `'${relLabel(prog, r)}'`).join(", ")}`; }
    }
    else if (!s.recursive) { mode = "incremental"; reason = ""; }
    else {
      const lost = changedInputs.find((r) => allChanges.get(r)!.removed.length > 0);
      const nonPos = changedInputs.find((r) => s.nonPosInputs.has(r));
      if (nonPos) { mode = "recomputed"; reason = `'${relLabel(prog, nonPos)}' is read under not / in an aggregate, and the rules are recursive`; }
      else if (lost) { mode = "incremental"; reason = ""; }
      else { mode = "incremental"; reason = `new facts in ${changedInputs.map((r) => `'${relLabel(prog, r)}'`).join(", ")}`; }
    }

    if (mode === "skipped") {
      for (const r of s.rels) derived.set(r, prev!.get(r)!);
      for (const site of sites) { const t = prevAggs?.get(site.id); if (t !== undefined) aggs.set(site.id, t); }
      stats.push({ index: s.index, rels: s.rels, mode, reason, derivations: 0, rounds: 0 });
      continue;
    }

    const newDb: DbView = { get: (rel) => derived.get(rel) ?? base.get(rel) };
    // if an input grew by much, since the last answer says little about how many there are now
    const grown = mode === "recomputed" || changedInputs.some((r) => 10 * allChanges.get(r)!.added.length >= (newDb.get(r)?.size ?? 0));
    if (grown && certainlyTooMany(prog, s.rels[0], newDb)) throw tooMany(prog, s.rels[0]);
    let result: { cur: Map<string, TupleSet>; derivations: number; rounds: number };
    try {
      if (mode === "incremental" && !s.recursive && !lattice) {
        const oldDb: DbView = { get: (rel) => prev!.get(rel) ?? oldBase?.get(rel) ?? base.get(rel) };
        const inc = incremental(prog, s, sites, newDb, oldDb, prev!, allChanges, prevAggs, aggs);
        result = { cur: inc.cur, derivations: inc.derivations, rounds: 1 };
        reason = inc.reason;
      } else if (mode === "incremental" && !lattice && changedInputs.some((r) => allChanges.get(r)!.removed.length > 0)) {
        const oldDb: DbView = { get: (rel) => prev!.get(rel) ?? oldBase?.get(rel) ?? base.get(rel) };
        const dr = deleteRederive(prog, s, base, derived, prev!, oldDb, changedInputs, allChanges);
        if (typeof dr === "string") {
          // deleting would remove most of the group: evaluating it from scratch is cheaper
          mode = "recomputed";
          reason = dr;
          result = runStratum(prog, s, base, derived, null, null, undefined);
        } else {
          result = dr;
          reason = dr.reason;
        }
      } else {
        for (const site of sites) {
          const t = tryState(prog, () => build(site, newDb, runner(prog), headOf(prog, site), prog.interp.addFirst));
          if (t !== FAILED) aggs.set(site.id, t);
        }
        const seed = mode === "incremental"
          ? new Map(changedInputs.map((r) => [r, TupleSet.from(prog.rels.get(r)!.arity, allChanges.get(r)!.added)]))
          : null;
        result = runStratum(prog, s, base, derived, mode === "incremental" ? prev! : null, seed, aggHook(sites, aggs));
      }
    } catch (e) {
      if (!(e instanceof FloorError) || e.fatal || !view) throw e;
      // a failed check, reaction or watch: keep its last answer and report it
      const r = s.rels[0];
      viewErrors.set(r, e);
      const last = prev?.get(r) ?? new TupleSet(prog.rels.get(r)!.arity);
      derived.set(r, last);
      deltas.set(r, { added: [], removed: [] });
      allChanges.set(r, { added: [], removed: [] });
      stats.push({ index: s.index, rels: s.rels, mode, reason: `failed: ${e.message}`, derivations: 0, rounds: 0 });
      continue;
    }
    const { cur, derivations, rounds } = result;
    for (const r of s.rels) {
      const before = prev?.get(r);
      const d = diff(before, cur.get(r)!);
      if (before && d.added.length === 0 && d.removed.length === 0) {
        derived.set(r, before); // unchanged: keep sharing the old set
      } else {
        derived.set(r, cur.get(r)!);
      }
      deltas.set(r, d);
      allChanges.set(r, d);
    }
    stats.push({ index: s.index, rels: s.rels, mode, reason, derivations, rounds });
  }
  return { prog, derived, deltas, stats, aggs, viewErrors, undef };
}

type Get = (rel: string) => TupleSet | undefined;

/**
 * A view for three-valued evaluation. Positive atoms read `pos` and `not` tests against
 * `neg`; inside a comprehension the two swap, so `forall` and `not (...)` keep the right
 * polarity at any depth.
 */
export function polarView(pos: Get, neg: Get): DbView {
  const v: DbView = { get: pos, negGet: neg };
  let flipped: DbView | undefined;
  Object.defineProperty(v, "flipped", { get: () => (flipped ??= polarView(neg, pos)) });
  return v;
}

/** Facts that certainly hold, or may hold: the true facts plus the undefined ones. */
export function possibleOf(certain: Get, undef: ReadonlyMap<string, TupleSet>): Get {
  const cache = new Map<string, TupleSet | undefined>();
  return (rel) => {
    const u = undef.get(rel);
    if (!u) return certain(rel);
    if (!cache.has(rel)) {
      const t = certain(rel)?.clone() ?? new TupleSet(u.arity);
      for (const x of u.sorted()) t.add(x);
      cache.set(rel, t);
    }
    return cache.get(rel);
  };
}

/**
 * Evaluate a group whose facts may be undefined: one that depends on itself through
 * `not` (well-founded), or one that reads such a group.
 *
 * The well-founded model is computed by the alternating fixpoint (Van Gelder 1989).
 * S(J) is the least model of the group's rules with `not` tested against J. It is
 * antitone in J, so starting from T = {} and alternating
 *     P = S(T)    an overestimate: everything that may hold
 *     T = S(P)    an underestimate: everything that certainly holds
 * T only grows, and when it stops the facts in T are true, those in P but not T are
 * undefined, and the rest are false. Inputs that are themselves undefined are read as
 * holding when computing P and as not holding when computing T. A group that is
 * stratified but reads undefined facts takes one step of each.
 */
function wellFounded(
  prog: CompiledProgram, s: Stratum, base: Map<string, TupleSet>, derived: Map<string, TupleSet>, undef: ReadonlyMap<string, TupleSet>,
): { certain: Map<string, TupleSet>; possible: Map<string, TupleSet>; derivations: number; rounds: number } {
  const own = new Set(s.rels);
  const certainIn: Get = (rel) => derived.get(rel) ?? base.get(rel);
  const possibleIn = possibleOf(certainIn, undef);
  let derivations = 0;
  // S(J): with `possible`, inputs read as everything that may hold
  const step = (j: Map<string, TupleSet>, possible: boolean) => {
    const pos = possible ? possibleIn : certainIn;
    const neg = possible ? certainIn : possibleIn;
    const r = runStratum(prog, s, base, derived, null, null, undefined, undefined, {
      ext: pos,
      neg: (rel) => (own.has(rel) ? j.get(rel) : neg(rel)),
    });
    derivations += r.derivations;
    return r.cur;
  };
  const empty = () => new Map(s.rels.map((r) => [r, new TupleSet(prog.rels.get(r)!.arity)]));
  let certain = empty();
  let rounds = 0;
  for (;;) {
    if (++rounds > MAX_ROUNDS) throw new FloorError(`Rules for ${s.rels.join(", ")} did not settle after ${MAX_ROUNDS} rounds`);
    const possible = step(certain, true);
    if (!s.wellFounded) return { certain: step(possible, false), possible, derivations, rounds };
    const next = step(possible, false);
    if (s.rels.every((r) => next.get(r)!.size === certain.get(r)!.size)) return { certain: next, possible, derivations, rounds };
    certain = next;
  }
}

const env0 = new Env(new Map());

class TooManyFacts extends FloorError { rel = ""; }

function tooMany(prog: CompiledProgram, rel: string, hint = "Give its query fewer values to try, or one more condition", loc?: Loc) {
  const e = new TooManyFacts(`'${relLabel(prog, rel)}' has more than ${MAX_FACTS.toLocaleString("en-US")} facts, so they can't be listed. ${hint}`, loc);
  e.rel = rel;
  return e;
}

/** How many facts of a relation can be listed. */
function mostFacts(prog: CompiledProgram, rel: string): number {
  const { demand } = prog.interp;
  return demand?.candidates.has(rel) ? demand.most : MAX_FACTS;
}

/** How many candidates to try to find out, without listing them, that a relation has too many facts. */
const COUNT_FIRST = 50_000;

/**
 * Has a relation too many facts to list, as far as that is quick to see? Its facts are
 * counted one variable at a time (eliminate.ts), which takes little for a join of many
 * small tables, where listing would only find out at the last fact that fits.
 */
function certainlyTooMany(prog: CompiledProgram, rel: string, db: DbView): boolean {
  const { interp } = prog, c = interp.demand?.candidates.get(rel);
  if (!c?.count) return false;
  const most = mostFacts(prog, rel);
  let bound = 1;
  for (const it of c.body) {
    if (it.k === "atom") {
      const set = db.get(it.atom.rel), n = set instanceof LazySet ? Infinity : set?.size ?? 0;
      if (!n) return false;
      bound *= n;
    } else if (it.k === "in") bound = Infinity;
  }
  if (!(bound > most)) return false;
  const way = interp.elimination(c.count, "len", new Set());
  if (!way) return false;
  const work = interp.allowance, before = work.tried;
  try {
    const n = interp.within(COUNT_FIRST, () => way.run(env0, { db }));
    return n !== undefined && n > most;
  } catch (e) {
    if (!(e instanceof FloorError)) throw e;
    delete work.spent; // listing it reports that
    return false;
  } finally { work.tried = before; }
}

/** The facts of a relation with too many to list: runs its rule for the ones asked for. */
function onDemand(prog: CompiledProgram, rule: RuleInfo, db: DbView): LazySet {
  const { interp } = prog, { args } = rule.head;
  return new LazySet(args.length, rule.head.rel, (cols, vals, emit) => {
    let env: Env | null = env0;
    cols.forEach((c, i) => { if (env && isPattern(args[c])) env = interp.match(args[c], vals[i], env); });
    if (!env) return;
    const want = groupKey(vals);
    interp.run(interp.cachedPlan(rule.decl.body, env.names()).steps, 0, env, { db }, (e) => {
      const t = headTuple(prog, rule, e, { db });
      if (groupKey(cols.map((c) => t[c])) === want) emit(t);
    });
  });
}

function runner(prog: CompiledProgram) {
  return (plan: Plan, db: DbView, emit: (env: Env) => void, env = env0, ctx: Ctx = { db }) => prog.interp.run(plan.steps, 0, env, ctx, emit);
}

/** Evaluate a comprehension element, or undefined if that fails (the aggregate then falls back). */
function headOf(prog: CompiledProgram, site: AggSite) {
  return (env: Env, ctx: Ctx): Value | undefined => {
    try { return prog.interp.eval(site.comp.head, env, ctx); } catch (e) { if (e instanceof FloorError && !e.fatal) return undefined; throw e; }
  };
}

/** Does the comprehension still have this solution (its group and local variables as in env)? */
function solutionExists(prog: CompiledProgram, site: AggSite) {
  const names = [...site.group, ...site.local];
  const plan = prog.interp.plan(site.comp.body, new Set(names), undefined, [], undefined, site.places);
  return (db: DbView, env: Env): boolean => {
    const bound = env0.extend(new Map(names.map((n) => [n, env.get(n)!])));
    try {
      prog.interp.run(plan.steps, 0, bound, { db }, () => { throw STOP; });
    } catch (e) {
      if (e === STOP) return true;
      throw e;
    }
    return false;
  };
}

const FAILED = Symbol("failed");

/**
 * Build or update an aggregate's state. That runs the comprehension for every group,
 * including groups no rule asks about, so a row that fails there (a division by zero in
 * one group) must not fail the program: the site is left without state, and the
 * aggregate is evaluated per group, as if there were no state, where it is used.
 */
function tryState<T>(prog: CompiledProgram, f: () => T): T | typeof FAILED {
  const work = prog.interp.allowance, before = work.tried;
  try { return f(); } catch (e) {
    if (!(e instanceof FloorError)) throw e;
    // the same goes for a search that is too large: nothing may need its answer
    if (e.fatal) { work.tried = before; delete work.spent; }
    return FAILED;
  }
}

/** The interpreter hook that reads aggregates from their state. */
function aggHook(sites: AggSite[], state: AggState | null): Ctx["agg"] {
  if (!sites.length || !state) return undefined;
  const byCall = new Map(sites.map((s) => [s.call, s]));
  return (call, env) => {
    const site = byCall.get(call);
    if (!site || !state.has(site.id)) return undefined;
    const g = H.get(state.get(site.id)!, groupKey(site.group.map((n) => env.get(n)!)));
    return valueOf(site, g);
  };
}

/** The fact a rule derives from one solution of its body. */
function headTuple(prog: CompiledProgram, rule: RuleInfo, env: Env, ctx: Ctx): Tuple {
  return rule.head.args.map((a) => {
    try {
      const v = prog.interp.eval(a, env, ctx);
      if (isFn(v) && !prog.rels.get(rule.head.rel)!.view) throw new FloorError("Relations can't store functions", a.loc);
      return v;
    } catch (e) {
      if (e instanceof FloorError) prog.interp.nameRow(e, [a], env);
      throw e;
    }
  });
}

/** Update a non-recursive stratum from what changed in its inputs. */
function incremental(
  prog: CompiledProgram,
  s: Stratum,
  sites: AggSite[],
  newDb: DbView,
  oldDb: DbView,
  prev: Map<string, TupleSet>,
  changes: Map<string, Delta>,
  prevAggs: AggState | null,
  aggs: AggState,
): { cur: Map<string, TupleSet>; derivations: number; reason: string } {
  const interp = prog.interp;
  const run = runner(prog);
  const reads = ruleReads(prog);
  const changed = new Map<string, Delta>();
  for (const r of s.inputs) {
    const d = changes.get(r);
    if (d && (d.added.length || d.removed.length)) changed.set(r, d);
  }
  const removedSets = new Map<string, TupleSet>();
  const addedSets = new Map<string, TupleSet>();
  for (const [r, d] of changed) {
    const arity = prog.rels.get(r)!.arity;
    if (d.removed.length) removedSets.set(r, TupleSet.from(arity, d.removed));
    if (d.added.length) addedSets.set(r, TupleSet.from(arity, d.added));
  }
  const notes = new Set<string>();

  // 1. aggregates: bring each site's state up to date, and note the groups that changed
  const groupsChanged = new Map<AggSite, Map<string, Value[]>>();
  for (const site of sites) {
    const prevTable = prevAggs?.get(site.id);
    const touches = [...site.rels].some((r) => changed.has(r));
    if (!touches && prevTable !== undefined) { aggs.set(site.id, prevTable); continue; }
    const all = new Map([["*", []]]); // unknown: treat every group as changed
    if (prevTable === undefined) {
      const t = tryState(prog, () => build(site, newDb, run, headOf(prog, site), prog.interp.addFirst));
      if (t !== FAILED) aggs.set(site.id, t);
      groupsChanged.set(site, all);
      continue;
    }
    const oldDelta: DbView = { get: oldDb.get, delta: (r) => removedSets.get(r) };
    const newDelta: DbView = { get: newDb.get, delta: (r) => addedSets.get(r) };
    const res = tryState(prog, () => update(site, prevTable, oldDelta, newDelta, removedSets, addedSets, (plan, db, emit) => run(plan, db, emit), solutionExists(prog, site), headOf(prog, site)));
    if (res === FAILED) { groupsChanged.set(site, all); continue; }
    aggs.set(site.id, res.table);
    if (res.changed.size) groupsChanged.set(site, res.changed);
  }
  const oldCtx: Ctx = { db: oldDb, agg: aggHook(sites, prevAggs) };
  const newCtx: Ctx = { db: newDb, agg: aggHook(sites, aggs) };

  // 2. for each rule, the head tuples of affected solutions, before and after
  const candidates = new Map<string, Map<string, Tuple>>(); // derived before, may be gone
  const fresh = new Map<string, Map<string, Tuple>>(); // derived now
  let derivations = 0;
  const heads = (rule: RuleInfo, ctx: Ctx, into: Map<string, Map<string, Tuple>>) => (env: Env) => {
    const t = headTuple(prog, rule, env, ctx);
    let m = into.get(rule.head.rel);
    if (!m) { m = new Map(); into.set(rule.head.rel, m); }
    m.set(tupleKeyOf(t), t);
    if (into === fresh) derivations++;
  };
  for (const rule of s.rules) {
    const info = reads.get(rule.id)!;
    // keyed reads: rule variable(s) -> values that are affected
    const keyed = new Map<string, { vars: string[]; vals: Map<string, Value[]> }>();
    let all = "";
    const affect = (vars: string[], gk: string, vals: Value[]) => {
      const k = vars.join(",");
      let e = keyed.get(k);
      if (!e) { e = { vars, vals: new Map() }; keyed.set(k, e); }
      e.vals.set(gk, vals);
    };
    for (const read of info.reads) {
      const d = changed.get(read.rel);
      if (!d) continue;
      if (read.keyVar === undefined) { all ||= `'${relLabel(prog, read.rel)}' is read without a key, so the rule ran again`; continue; }
      for (const t of [...d.removed, ...d.added]) affect([read.keyVar], groupKeyOne(t[read.col!]), [t[read.col!]]);
    }
    for (const site of info.sites) {
      const g = groupsChanged.get(site);
      if (!g) continue;
      if (!site.group.length || g.has("*")) { all ||= `its ${site.fn} changed, so the rule ran again; the ${site.fn} itself is kept up to date`; continue; }
      for (const [gk, vals] of g) affect(site.group, gk, vals);
    }
    if (all) {
      notes.add(all);
      run(rule.plan, oldDb, heads(rule, oldCtx, candidates), env0, oldCtx);
      run(rule.plan, newDb, heads(rule, newCtx, fresh), env0, newCtx);
      continue;
    }
    for (const { index, rel } of rule.posAtoms) {
      const plan = rule.deltaPlans.get(index)!;
      if (removedSets.has(rel)) run(plan, oldDb, heads(rule, oldCtx, candidates), env0, { ...oldCtx, db: { get: oldDb.get, delta: (r) => removedSets.get(r) } });
      if (addedSets.has(rel)) run(plan, newDb, heads(rule, newCtx, fresh), env0, { ...newCtx, db: { get: newDb.get, delta: (r) => addedSets.get(r) } });
    }
    for (const { vars, vals } of keyed.values()) {
      // the rule's own plan, with the key already bound: its atoms then look the key up,
      // and steps run in the same order as a full evaluation, so nothing is evaluated
      // that a full evaluation wouldn't evaluate
      const plan = rule.plan;
      for (const v of vals.values()) {
        const env = env0.extend(new Map(vars.map((n, i) => [n, v[i]])));
        run(plan, oldDb, heads(rule, oldCtx, candidates), env, oldCtx);
        run(plan, newDb, heads(rule, newCtx, fresh), env, newCtx);
      }
      notes.add(`re-derived for ${vals.size} value${vals.size === 1 ? "" : "s"} of ${vars.join(", ")}`);
    }
  }

  // 3. remove what may be gone, add what is derived now, and keep what can still be derived
  const cur = new Map<string, TupleSet>();
  for (const r of s.rels) cur.set(r, prev.get(r)!.clone());
  for (const [rel, m] of fresh) {
    const set = cur.get(rel)!;
    for (const t of m.values()) set.add(t);
    if (set.size > mostFacts(prog, rel)) throw tooMany(prog, rel);
  }
  for (const [rel, m] of candidates) {
    const set = cur.get(rel)!;
    const now = fresh.get(rel);
    for (const [k, t] of m) {
      if (now?.has(k) || !set.has(t)) continue;
      if (!rederivable(prog, s, rel, t, newCtx)) set.delete(t);
    }
  }
  const changedRels = [...changed.keys()].map((r) => `'${relLabel(prog, r)}'`).join(", ");
  return { cur, derivations, reason: `${changedRels} changed${notes.size ? `; ${[...notes].join("; ")}` : ""}` };
}

const groupKeyOne = (v: Value) => groupKey([v]);
const tupleKeyOf = (t: Tuple) => groupKey(t);

/**
 * Can any rule of the stratum still derive t? Each rule runs with the head's pattern
 * variables already bound, planned for that, so its most selective atoms go first
 * (`reach(a, c) if reach(a, b), edge(b, c)` looks up the edges into c first).
 * That order can evaluate a condition a full evaluation would have filtered out first;
 * if it fails, the rule's own plan, in a full evaluation's order, decides instead.
 */
function rederivable(prog: CompiledProgram, s: Stratum, rel: string, t: Tuple, ctx: Ctx): boolean {
  const interp = prog.interp;
  const want = tupleKeyOf(t);
  for (const rule of s.rules) {
    if (rule.head.rel !== rel) continue;
    let env: Env | null = env0;
    for (let i = 0; i < t.length && env; i++) {
      const p = rule.head.args[i];
      if (isPattern(p)) env = interp.match(p, t[i], env);
    }
    if (!env) continue;
    const found = (plan: Plan) => {
      try {
        interp.run(plan.steps, 0, env!, ctx, (e) => {
          if (tupleKeyOf(rule.head.args.map((a) => interp.eval(a, e, ctx))) === want) throw STOP;
        });
      } catch (e) {
        if (e === STOP) return true;
        throw e;
      }
      return false;
    };
    let yes: boolean;
    try {
      yes = found(boundPlan(prog, rule));
    } catch (e) {
      if (!(e instanceof FloorError) || e.fatal) throw e;
      yes = found(rule.plan);
    }
    if (yes) return true;
  }
  return false;
}

const boundPlans = new WeakMap<RuleInfo, Plan>();
/** The rule's body planned with its head's pattern variables bound. */
function boundPlan(prog: CompiledProgram, rule: RuleInfo): Plan {
  let p = boundPlans.get(rule);
  if (!p) {
    const names = new Set<string>();
    for (const a of rule.head.args) if (isPattern(a)) patVars(a, names);
    // on a tie, read the stratum's own relations last: under recursion they are the big ones
    const own = new Set(prog.strata.find((s) => s.rules.includes(rule))?.rels ?? []);
    try { p = prog.interp.plan(rule.decl.body, names, undefined, [], own); } catch { p = rule.plan; }
    boundPlans.set(rule, p);
  }
  return p;
}

/**
 * Delete and re-derive, for a recursive stratum whose positive inputs changed.
 *  1. Over-delete: semi-naively, in the old database, every fact of the stratum with a
 *     derivation that uses a lost input fact or an over-deleted fact.
 *  2. Re-derive: put back each over-deleted fact that one rule still derives from what is
 *     left and the new inputs.
 *  3. Insert: continue semi-naively from the re-derived facts and the new input facts.
 * A fact that is still derivable but not in one step from what is left is derived again
 * in step 3, from a re-derived or new fact its derivation must use.
 * If step 1 reaches more than half of a stratum of more than SMALL facts, it stops and
 * returns why: DRed would then do more work than evaluating the stratum from scratch.
 * (A small stratum is cheap either way.)
 */
function deleteRederive(
  prog: CompiledProgram,
  s: Stratum,
  base: Map<string, TupleSet>,
  derivedSoFar: Map<string, TupleSet>,
  prev: Map<string, TupleSet>,
  oldDb: DbView,
  changedInputs: string[],
  changes: Map<string, Delta>,
): { cur: Map<string, TupleSet>; derivations: number; rounds: number; reason: string } | string {
  const interp = prog.interp;
  const own = new Set(s.rels);
  const total = s.rels.reduce((n, r) => n + prev.get(r)!.size, 0);
  const lostNames = changedInputs.filter((r) => changes.get(r)!.removed.length).map((r) => `'${r}'`).join(", ");
  const arity = (r: string) => prog.rels.get(r)!.arity;
  const gone = new Map(s.rels.map((r) => [r, new TupleSet(arity(r))]));
  let overDeleted = 0;
  let rounds = 0;

  // 1. over-delete
  const fire = (deltas: Map<string, TupleSet>, which: (rel: string) => boolean): Map<string, TupleSet> => {
    const next = new Map<string, TupleSet>();
    const ctx: Ctx = { db: { get: oldDb.get, delta: (r) => deltas.get(r) } };
    for (const rule of s.rules) {
      for (const { index, rel } of rule.posAtoms) {
        if (!which(rel) || !deltas.get(rel)?.size) continue;
        interp.run(rule.deltaPlans.get(index)!.steps, 0, env0, ctx, (env) => {
          const t: Tuple = rule.head.args.map((a) => interp.eval(a, env, ctx));
          const r = rule.head.rel;
          if (!prev.get(r)!.has(t) || !gone.get(r)!.add(t)) return;
          overDeleted++;
          let d = next.get(r);
          if (!d) { d = new TupleSet(t.length); next.set(r, d); }
          d.add(t);
        });
      }
    }
    return next;
  };
  const lost = new Map<string, TupleSet>();
  for (const r of changedInputs) {
    const d = changes.get(r)!;
    if (d.removed.length) lost.set(r, TupleSet.from(arity(r), d.removed));
  }
  let frontier = fire(lost, (r) => !own.has(r));
  rounds++;
  while ([...frontier.values()].some((d) => d.size > 0)) {
    if (total > SMALL && overDeleted > total / 2) return `${lostNames} lost facts, and more than half of ${s.rels.map((r) => `'${r}'`).join(", ")} depended on them`;
    if (++rounds > MAX_ROUNDS) throw new FloorError(`Rules for ${s.rels.join(", ")} did not settle after ${MAX_ROUNDS} rounds`);
    frontier = fire(frontier, (r) => own.has(r));
  }

  // 2. remove, then re-derive in one step
  const cur = new Map<string, TupleSet>();
  for (const r of s.rels) {
    const set = prev.get(r)!.clone();
    for (const t of gone.get(r)!.sorted()) set.delete(t);
    cur.set(r, set);
  }
  const newCtx: Ctx = { db: { get: (rel) => cur.get(rel) ?? derivedSoFar.get(rel) ?? base.get(rel) } };
  const seed = new Map<string, TupleSet>();
  let rederived = 0;
  for (const [r, set] of gone) {
    for (const t of set.sorted()) {
      if (!rederivable(prog, s, r, t, newCtx)) continue;
      cur.get(r)!.add(t); // later checks may use it: it is derivable
      let d = seed.get(r);
      if (!d) { d = new TupleSet(t.length); seed.set(r, d); }
      d.add(t);
      rederived++;
    }
  }

  // 3. insert, semi-naively, from the re-derived facts and the new input facts
  for (const r of changedInputs) {
    const d = changes.get(r)!;
    if (d.added.length) seed.set(r, TupleSet.from(arity(r), d.added));
  }
  const ins = seed.size ? runStratum(prog, s, base, derivedSoFar, cur, seed, undefined) : { cur, derivations: 0, rounds: 0 };
  return {
    cur: ins.cur,
    derivations: rederived + ins.derivations,
    rounds: rounds + ins.rounds,
    reason: `${lostNames} lost facts: deleted ${overDeleted} that depended on them, re-derived ${rederived}${ins.derivations ? `, derived ${ins.derivations} more` : ""} (delete and re-derive)`,
  };
}

function runStratum(
  prog: CompiledProgram,
  s: Stratum,
  base: Map<string, TupleSet>,
  derivedSoFar: Map<string, TupleSet>,
  prev: Map<string, TupleSet> | null,
  seed: Map<string, TupleSet> | null,
  agg: Ctx["agg"],
  onNew?: (rel: string, t: Tuple) => void,
  /** Three-valued evaluation: what inputs read as, and what `not` tests against. */
  polar?: { ext: Get; neg: Get },
): { cur: Map<string, TupleSet>; derivations: number; rounds: number } {
  const interp = prog.interp;
  const heads = new Set(s.rels);
  const lattices = new Map(s.rels.flatMap((r) => {
    const l = prog.rels.get(r)!.lattice;
    return l ? [[r, { ...l, group: prog.rels.get(r)!.cols.map((_, i) => i).filter((i) => i !== l.col) }] as const] : [];
  }));
  const most = new Map(s.rels.map((r) => [r, mostFacts(prog, r)]));
  const cur = new Map<string, TupleSet>();
  for (const r of s.rels) {
    const arity = prog.rels.get(r)!.arity;
    cur.set(r, prev ? prev.get(r)!.clone() : new TupleSet(arity));
  }
  let derivations = 0;
  let rounds = 0;

  let delta = new Map<string, TupleSet>();
  const view = (deltaOf: Map<string, TupleSet>): DbView => {
    if (polar) {
      const v = polarView((rel) => cur.get(rel) ?? polar.ext(rel), polar.neg);
      v.delta = (rel) => deltaOf.get(rel);
      return v;
    }
    return {
      get: (rel) => cur.get(rel) ?? derivedSoFar.get(rel) ?? base.get(rel),
      delta: (rel) => deltaOf.get(rel),
    };
  };

  const fire = (rule: (typeof s.rules)[number], steps: typeof rule.plan.steps, db: DbView, into: Map<string, TupleSet>) => {
    const ctx: Ctx = { db, agg };
    try { fireRule(rule, steps, ctx, into); } catch (e) {
      // A rule that builds a bigger value from its own output (`nat(S(n)) if nat(n)`)
      // makes values nested so deeply that hashing them runs out of stack before the
      // relation grows large: report it like any other rule that keeps inventing values.
      if (!(e instanceof RangeError && e.message.includes("call stack"))) throw e;
      throw new FloorError(`Relation '${rule.head.rel}' holds values nested too deeply to compare (more than ${MAX_DEPTH} deep). Does a recursive rule keep building a bigger value from its own result, like S(n) from n?`, rule.decl.loc);
    }
  };
  const fireRule = (rule: (typeof s.rules)[number], steps: typeof rule.plan.steps, ctx: Ctx, into: Map<string, TupleSet>) => {
    interp.run(steps, 0, env0, ctx, (env) => {
      const t = headTuple(prog, rule, env, ctx);
      const set = cur.get(rule.head.rel)!;
      const lat = lattices.get(rule.head.rel);
      if (lat) {
        // one row per group: keep the better value, and drop the row it beats
        const old = set.lookup(lat.group, lat.group.map((i) => t[i]))[0];
        if (old) {
          const c = compare(t[lat.col], old[lat.col]);
          if (lat.fn === "min" ? c >= 0 : c <= 0) return;
          set.delete(old);
          into.get(rule.head.rel)?.delete(old);
        }
      }
      if (set.add(t)) {
        if (t.some((v) => typeof v === "object" && nestedPast(v, MAX_DEPTH))) {
          throw new FloorError(`Relation '${rule.head.rel}' holds values nested more than ${MAX_DEPTH} deep. Does a recursive rule keep building a bigger value from its own result, like S(n) from n?`, rule.decl.loc);
        }
        derivations++;
        onNew?.(rule.head.rel, t);
        if (set.size > most.get(rule.head.rel)!) {
          throw tooMany(prog, rule.head.rel, s.recursive ? "Does a recursive rule keep inventing new values?" : undefined, rule.decl.loc);
        }
        let d = into.get(rule.head.rel);
        if (!d) { d = new TupleSet(t.length); into.set(rule.head.rel, d); }
        d.add(t);
      }
    });
  };

  if (!seed) {
    // naive first round: every rule over everything
    for (const rule of s.rules) fire(rule, rule.plan.steps, view(new Map()), delta);
  } else {
    // incremental first round: only derivations that use at least one new input fact
    const db = view(seed);
    for (const rule of s.rules) {
      for (const { index, rel } of rule.posAtoms) {
        if (seed.has(rel)) fire(rule, rule.deltaPlans.get(index)!.steps, db, delta);
      }
    }
  }
  rounds++;

  // semi-naive rounds over the stratum's own (recursive) relations
  if (s.recursive) {
    while ([...delta.values()].some((d) => d.size > 0)) {
      if (++rounds > MAX_ROUNDS) {
        const hint = lattices.size ? `. Does a cycle keep improving a ${[...lattices.values()][0].fn} column, like a loop with a negative weight?` : "";
        throw new FloorError(`Rules for ${s.rels.join(", ")} did not settle after ${MAX_ROUNDS} rounds${hint}`);
      }
      const next = new Map<string, TupleSet>();
      const db = view(delta);
      for (const rule of s.rules) {
        for (const { index, rel } of rule.posAtoms) {
          if (heads.has(rel) && delta.get(rel)?.size) fire(rule, rule.deltaPlans.get(index)!.steps, db, next);
        }
      }
      delta = next;
    }
  }
  return { cur, derivations, rounds };
}

/**
 * The order in which a stratum's facts are first derived when it is evaluated from
 * scratch: fact -> sequence number. A fact's first derivation only uses facts of the
 * stratum with smaller numbers, so following those gives a finite explanation even
 * for recursive rules.
 */
export function derivationOrder(
  prog: CompiledProgram, s: Stratum, base: Map<string, TupleSet>, derived: Map<string, TupleSet>,
  undef: ReadonlyMap<string, TupleSet> = new Map(),
): Map<string, Map<string, number>> {
  const order = new Map<string, Map<string, number>>(s.rels.map((r) => [r, new Map()]));
  let n = 0;
  // under the well-founded semantics, the true facts are the least model with `not`
  // tested against every fact that may hold (the last step of the alternating fixpoint)
  const certain: Get = (rel) => derived.get(rel) ?? base.get(rel);
  const polar = s.threeValued ? { ext: certain, neg: possibleOf(certain, undef) } : undefined;
  runStratum(prog, s, base, derived, null, null, undefined, (rel, t) => { order.get(rel)!.set(tupleKey(t), n++); }, polar);
  return order;
}

export function showTuple(rel: string, t: Tuple): string {
  return `${rel}(${t.map(show).join(", ")})`;
}
