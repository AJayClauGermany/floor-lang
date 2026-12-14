// The reactive core: evaluates rules stratum by stratum, recomputing only what changed.
//
// For each stratum (a group of mutually recursive rules) we pick one of three modes:
//   skipped      none of its inputs changed this tick, so its previous result is reused
//   incremental  only what the change can affect is re-derived (see below)
//   recomputed   the stratum is evaluated from scratch (still semi-naive)
//
// A recursive stratum is incremental only when its inputs gained facts and are read
// positively: semi-naive evaluation continues from the new facts. Otherwise it is
// recomputed.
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

import { FloorError } from "../core/errors.ts";
import { isPattern, type Ctx, type DbView, type Plan } from "./interp.ts";
import type { CompiledProgram, RuleInfo, Stratum } from "./checker.ts";
import { TupleSet, diff, type Delta, type Tuple } from "./tuples.ts";
import { Env, isFn, show, tupleKey, type Value } from "./values.ts";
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
}

const MAX_TUPLES = 200_000;
const STOP = Symbol("stop");
const MAX_ROUNDS = 10_000;

/**
 * Evaluate all strata.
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
): EvalResult {
  const viewErrors = new Map<string, FloorError>();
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
    const sites = s.recursive ? [] : s.rules.flatMap((r) => reads.get(r.id)!.sites);
    const changedInputs = [...s.inputs].filter(changedNonEmpty);
    let mode: StratumMode;
    let reason: string;
    const view = s.rels.length === 1 && !!prog.rels.get(s.rels[0])!.view;
    if (!prev) { mode = "recomputed"; reason = "first evaluation"; }
    else if (view && prevViewErrors?.has(s.rels[0])) { mode = "recomputed"; reason = "its query failed last time"; }
    else if (changedInputs.length === 0) { mode = "skipped"; reason = "no inputs changed"; }
    else if (!s.recursive) { mode = "incremental"; reason = ""; }
    else {
      const lost = changedInputs.find((r) => allChanges.get(r)!.removed.length > 0);
      const nonPos = changedInputs.find((r) => s.nonPosInputs.has(r));
      if (nonPos) { mode = "recomputed"; reason = `'${nonPos}' is read under not / in an aggregate, and the rules are recursive`; }
      else if (lost) { mode = "recomputed"; reason = `'${lost}' lost facts and the rules are recursive`; }
      else { mode = "incremental"; reason = `new facts in ${changedInputs.map((r) => `'${r}'`).join(", ")}`; }
    }

    if (mode === "skipped") {
      for (const r of s.rels) derived.set(r, prev!.get(r)!);
      for (const site of sites) { const t = prevAggs?.get(site.id); if (t !== undefined) aggs.set(site.id, t); }
      stats.push({ index: s.index, rels: s.rels, mode, reason, derivations: 0, rounds: 0 });
      continue;
    }

    const newDb: DbView = { get: (rel) => derived.get(rel) ?? base.get(rel) };
    let result: { cur: Map<string, TupleSet>; derivations: number; rounds: number };
    try {
      if (mode === "incremental" && !s.recursive) {
        const oldDb: DbView = { get: (rel) => prev!.get(rel) ?? oldBase?.get(rel) ?? base.get(rel) };
        const inc = incremental(prog, s, sites, newDb, oldDb, prev!, allChanges, prevAggs, aggs);
        result = { cur: inc.cur, derivations: inc.derivations, rounds: 1 };
        reason = inc.reason;
      } else {
        for (const site of sites) aggs.set(site.id, build(site, newDb, runner(prog), headOf(prog, site)));
        const seed = mode === "incremental"
          ? new Map(changedInputs.map((r) => [r, TupleSet.from(prog.rels.get(r)!.arity, allChanges.get(r)!.added)]))
          : null;
        result = runStratum(prog, s, base, derived, mode === "incremental" ? prev! : null, seed, aggHook(sites, aggs));
      }
    } catch (e) {
      if (!(e instanceof FloorError) || !view) throw e;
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
  return { derived, deltas, stats, aggs, viewErrors };
}

const env0 = new Env(new Map());

function runner(prog: CompiledProgram) {
  return (plan: Plan, db: DbView, emit: (env: Env) => void, env = env0, ctx: Ctx = { db }) => prog.interp.run(plan.steps, 0, env, ctx, emit);
}

/** Evaluate a comprehension element, or undefined if that fails (the aggregate then falls back). */
function headOf(prog: CompiledProgram, site: AggSite) {
  return (env: Env, ctx: Ctx): Value | undefined => {
    try { return prog.interp.eval(site.comp.head, env, ctx); } catch (e) { if (e instanceof FloorError) return undefined; throw e; }
  };
}

/** Does the comprehension still have this solution (its group and local variables as in env)? */
function solutionExists(prog: CompiledProgram, site: AggSite) {
  const names = [...site.group, ...site.local];
  const plan = prog.interp.cachedPlan(site.comp.body, new Set(names));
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
    if (prevTable === undefined) {
      aggs.set(site.id, build(site, newDb, run, headOf(prog, site)));
      groupsChanged.set(site, new Map([["*", []]])); // unknown: treat every group as changed
      continue;
    }
    const oldDelta: DbView = { get: oldDb.get, delta: (r) => removedSets.get(r) };
    const newDelta: DbView = { get: newDb.get, delta: (r) => addedSets.get(r) };
    const res = update(site, prevTable, oldDelta, newDelta, removedSets, addedSets, (plan, db, emit) => run(plan, db, emit), solutionExists(prog, site), headOf(prog, site));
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
    const t: Tuple = rule.head.args.map((a) => {
      const v = interp.eval(a, env, ctx);
      if (isFn(v) && !prog.rels.get(rule.head.rel)!.view) throw new FloorError("Relations can't store functions", a.loc);
      return v;
    });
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
      if (read.keyVar === undefined) { all ||= `'${read.rel}' is read without a key, so the rule ran again`; continue; }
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
    if (set.size > MAX_TUPLES) throw new FloorError(`Relation '${rel}' grew past ${MAX_TUPLES} facts`);
  }
  for (const [rel, m] of candidates) {
    const set = cur.get(rel)!;
    const now = fresh.get(rel);
    for (const [k, t] of m) {
      if (now?.has(k) || !set.has(t)) continue;
      if (!rederivable(prog, s, rel, t, newCtx)) set.delete(t);
    }
  }
  const changedRels = [...changed.keys()].map((r) => `'${r}'`).join(", ");
  return { cur, derivations, reason: `${changedRels} changed${notes.size ? `; ${[...notes].join("; ")}` : ""}` };
}

const groupKeyOne = (v: Value) => groupKey([v]);
const tupleKeyOf = (t: Tuple) => groupKey(t);

/**
 * Can any rule of the stratum still derive t? Each rule runs its own plan, with the
 * head's pattern variables already bound, so steps run in the same order as a full
 * evaluation and nothing is evaluated that a full evaluation wouldn't evaluate.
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
    try {
      interp.run(rule.plan.steps, 0, env, ctx, (e) => {
        if (tupleKeyOf(rule.head.args.map((a) => interp.eval(a, e, ctx))) === want) throw STOP;
      });
    } catch (e) {
      if (e === STOP) return true;
      throw e;
    }
  }
  return false;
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
): { cur: Map<string, TupleSet>; derivations: number; rounds: number } {
  const interp = prog.interp;
  const heads = new Set(s.rels);
  const cur = new Map<string, TupleSet>();
  for (const r of s.rels) {
    const arity = prog.rels.get(r)!.arity;
    cur.set(r, prev ? prev.get(r)!.clone() : new TupleSet(arity));
  }
  let derivations = 0;
  let rounds = 0;

  let delta = new Map<string, TupleSet>();
  const view = (deltaOf: Map<string, TupleSet>): DbView => ({
    get: (rel) => cur.get(rel) ?? derivedSoFar.get(rel) ?? base.get(rel),
    delta: (rel) => deltaOf.get(rel),
  });

  const fire = (rule: (typeof s.rules)[number], steps: typeof rule.plan.steps, db: DbView, into: Map<string, TupleSet>) => {
    const ctx: Ctx = { db, agg };
    interp.run(steps, 0, env0, ctx, (env) => {
      const t: Tuple = rule.head.args.map((a) => {
        const v = interp.eval(a, env, ctx);
        if (isFn(v) && !prog.rels.get(rule.head.rel)!.view) throw new FloorError("Relations can't store functions", a.loc);
        return v;
      });
      const set = cur.get(rule.head.rel)!;
      if (set.add(t)) {
        derivations++;
        onNew?.(rule.head.rel, t);
        if (set.size > MAX_TUPLES) {
          throw new FloorError(`Relation '${rule.head.rel}' grew past ${MAX_TUPLES} facts. Does a recursive rule keep inventing new values?`, rule.decl.loc);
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
      if (++rounds > MAX_ROUNDS) throw new FloorError(`Rules for ${s.rels.join(", ")} did not settle after ${MAX_ROUNDS} rounds`);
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
): Map<string, Map<string, number>> {
  const order = new Map<string, Map<string, number>>(s.rels.map((r) => [r, new Map()]));
  let n = 0;
  runStratum(prog, s, base, derived, null, null, undefined, (rel, t) => { order.get(rel)!.set(tupleKey(t), n++); });
  return order;
}

export function showTuple(rel: string, t: Tuple): string {
  return `${rel}(${t.map(show).join(", ")})`;
}
