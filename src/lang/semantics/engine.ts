// The reactive core: evaluates rules stratum by stratum, recomputing only what changed.
//
// For each stratum (a group of mutually recursive rules) we pick one of three modes:
//   skipped      none of its inputs changed this tick, so its previous result is reused
//   incremental  inputs only gained facts and are read positively: continue semi-naive
//                evaluation from the new facts instead of starting over
//   recomputed   an input lost facts, or is read under `not` or inside an aggregate,
//                so the stratum is evaluated from scratch (still semi-naive)

import { FloorError } from "../core/errors.ts";
import type { DbView } from "./interp.ts";
import type { CompiledProgram, Stratum } from "./checker.ts";
import { TupleSet, diff, type Delta, type Tuple } from "./tuples.ts";
import { Env, isFn, show } from "./values.ts";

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
}

const MAX_TUPLES = 200_000;
const STOP = Symbol("stop");
const MAX_ROUNDS = 10_000;

/**
 * Evaluate all strata.
 * @param base     contents of every non-derived relation (after this tick's changes)
 * @param prev     derived relations from the previous tick (null = first evaluation)
 * @param changes  what changed in non-derived relations this tick (ignored when prev is null)
 */
export function evaluate(
  prog: CompiledProgram,
  base: Map<string, TupleSet>,
  prev: Map<string, TupleSet> | null,
  changes: Map<string, Delta>,
  oldBase: Map<string, TupleSet> | null = null,
): EvalResult {
  const derived = new Map<string, TupleSet>();
  const deltas = new Map<string, Delta>();
  const stats: StratumStat[] = [];
  const allChanges = new Map(changes);
  const changedNonEmpty = (r: string) => {
    const d = allChanges.get(r);
    return !!d && (d.added.length > 0 || d.removed.length > 0);
  };

  for (const s of prog.strata) {
    const changedInputs = [...s.inputs].filter(changedNonEmpty);
    let mode: StratumMode;
    let reason: string;
    if (!prev) { mode = "recomputed"; reason = "first evaluation"; }
    else if (changedInputs.length === 0) { mode = "skipped"; reason = "no inputs changed"; }
    else {
      const lost = changedInputs.find((r) => allChanges.get(r)!.removed.length > 0);
      const nonPos = changedInputs.find((r) => s.nonPosInputs.has(r));
      const canRederive = !s.recursive && !!oldBase && s.rules.every((r) => r.headPlan);
      if (nonPos) { mode = "recomputed"; reason = `'${nonPos}' is read under not / in an aggregate`; }
      else if (lost && !canRederive) { mode = "recomputed"; reason = `'${lost}' lost facts${s.recursive ? " and the rules are recursive" : ""}`; }
      else {
        mode = "incremental";
        reason = `${lost ? "delete & re-derive: " : "new facts in "}${changedInputs.map((r) => `'${r}'`).join(", ")}${lost ? " changed" : ""}`;
      }
    }

    if (mode === "skipped") {
      for (const r of s.rels) derived.set(r, prev!.get(r)!);
      stats.push({ index: s.index, rels: s.rels, mode, reason, derivations: 0, rounds: 0 });
      continue;
    }

    const seed = mode === "incremental"
      ? new Map(changedInputs.map((r) => [r, TupleSet.from(prog.rels.get(r)!.arity, allChanges.get(r)!.added)]))
      : null;
    const removedSeed = mode === "incremental"
      ? new Map(changedInputs.filter((r) => allChanges.get(r)!.removed.length).map((r) => [r, TupleSet.from(prog.rels.get(r)!.arity, allChanges.get(r)!.removed)]))
      : null;
    const oldView: DbView | null = oldBase && prev ? { get: (rel) => prev.get(rel) ?? oldBase.get(rel) } : null;
    const { cur, derivations, rounds } = runStratum(prog, s, base, derived, mode === "incremental" ? prev! : null, seed, removedSeed, oldView);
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
  return { derived, deltas, stats };
}

function runStratum(
  prog: CompiledProgram,
  s: Stratum,
  base: Map<string, TupleSet>,
  derivedSoFar: Map<string, TupleSet>,
  prev: Map<string, TupleSet> | null,
  seed: Map<string, TupleSet> | null,
  removedSeed: Map<string, TupleSet> | null = null,
  oldView: DbView | null = null,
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
  const env0 = new Env(new Map());

  const fire = (rule: (typeof s.rules)[number], steps: typeof rule.plan.steps, db: DbView, into: Map<string, TupleSet>) => {
    const ctx = { db };
    interp.run(steps, 0, env0, ctx, (env) => {
      const t: Tuple = rule.head.args.map((a) => {
        const v = interp.eval(a, env, ctx);
        if (isFn(v)) throw new FloorError("Relations can't store functions", a.loc);
        return v;
      });
      const set = cur.get(rule.head.rel)!;
      if (set.add(t)) {
        derivations++;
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
    if (removedSeed && removedSeed.size && oldView) {
      // delete & re-derive (non-recursive strata only):
      // 1. find head tuples that used a removed input fact, in the OLD database
      const candidates = new Map<string, TupleSet>();
      const oldDb: DbView = { get: oldView.get, delta: (rel) => removedSeed.get(rel) };
      for (const rule of s.rules) {
        for (const { index, rel } of rule.posAtoms) {
          if (!removedSeed.has(rel)) continue;
          interp.run(rule.deltaPlans.get(index)!.steps, 0, env0, { db: oldDb }, (env) => {
            const t = rule.head.args.map((a) => interp.eval(a, env, { db: oldDb }));
            let c = candidates.get(rule.head.rel);
            if (!c) { c = new TupleSet(t.length); candidates.set(rule.head.rel, c); }
            c.add(t);
          });
        }
      }
      // 2. remove them, then 3. keep any that can still be derived some other way
      const newDb = view(new Map());
      for (const [rel, cands] of candidates) {
        const set = cur.get(rel)!;
        for (const t of cands.rows.values()) set.delete(t);
        for (const t of cands.rows.values()) {
          let ok = false;
          for (const rule of s.rules) {
            if (rule.head.rel !== rel || ok) continue;
            const env = rule.head.args.reduce<Env | null>((e, a, i) => (e ? interp.match(a, t[i], e) : null), env0);
            if (!env) continue;
            try {
              interp.run(rule.headPlan!.steps, 0, env, { db: newDb }, () => { ok = true; throw STOP; });
            } catch (e) { if (e !== STOP) throw e; }
          }
          if (ok) set.add(t);
        }
      }
    }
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

export function showTuple(rel: string, t: Tuple): string {
  return `${rel}(${t.map(show).join(", ")})`;
}
