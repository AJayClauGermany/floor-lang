// The runtime: advances time in discrete ticks.
//
// One tick:
//   1. at-blocks scheduled for this tick run (input from the "outside world")
//   2. every queued message is delivered to its actor, one at a time.
//      Handlers read a consistent snapshot of the previous tick; their writes
//      (state :=, insert, retract, spawn) are buffered. Mid-tick only the actor
//      itself sees what it did to its own state and tables (see drafts.ts).
//   3. the buffered changes are applied to the base facts
//   4. the reactive core re-derives only what changed (see engine.ts)
//   5. `never` checks run; if one fails the whole tick is rolled back
//   6. `when` reactions fire for bindings that just became true; they may send
//      messages (delivered next tick) and emit effects
//   7. effects are handed to the host, after the tick is committed

import { privateReads } from "./owned.ts";
import { apply, Draft, type Change } from "./drafts.ts";
import { SENDER } from "./clauses.ts";
import { NONE, SOME } from "./builtins.ts";
import { checkInputEffects } from "./effects.ts";
import { reorder, resolveAliases } from "./aliases.ts";
import { lowerInput } from "./lower.ts";
import { nameInput } from "./functions.ts";
import { instanceNamed, resolveInstances } from "./generics.ts";
import { resolvePast } from "./temporal.ts";
import { resolveFormulas } from "./formulas.ts";
import type { Decl, Atom, BodyItem, Expr, Stmt, TestQuery } from "../core/model.ts";
import { evaluate, polarView, possibleOf, type StratumStat } from "./engine.ts";
import type { AggState } from "./aggregates.ts";
import { eventRows, handled, ROLLED_BACK } from "./events.ts";
import { checkOffers } from "./offers.ts";
import { STEP_LIMIT, isPattern, patVars, queryNames, type Ctx, type DbView } from "./interp.ts";
import { Contracts, printTypeExpr, senderName } from "./contracts.ts";
import { answers, asksOf, plan, shownNames, timelinesOf } from "./moments.ts";
import { VALUE, aboutQuestion, asksValue, isExpression, onePlace, otherRuns, withQuestion } from "./questions.ts";
import { worldsOf } from "./worlds.ts";
import { hasGiven, saysWhen } from "../core/rewrite.ts";
import { Explainer, type ExplainLimits, type Why, type WhyNot } from "./explain.ts";
import { FloorError, NOWHERE, type Loc } from "../core/errors.ts";
import { finite } from "../core/finite.ts";
import type { Frontend } from "../core/frontend.ts";
import { CompileErrors, type ActorClass, type CompiledProgram } from "./checker.ts";
import type { Relation } from "./relations.ts";
import { TupleSet, diff, type Delta, type Tuple } from "./tuples.ts";
import { Closure, Ctor, Env, Rec, Ref, display, key, ownName, show, tupleKey, unstorable, type Value } from "./values.ts";

export interface Message {
  to: Ref;
  name: string;
  args: Value[];
  from: string; // "@ana", "at 3", "when #2", "host"
  /** where in the program it was sent, if it was */
  at?: Loc;
}

export type MessageStatus = "handled" | "not understood" | "no such actor" | "refused" | "error";

export interface MessageLog extends Message {
  status: MessageStatus;
  error?: string;
  loc?: Loc;
}

export interface Effect {
  name: string;
  args: Value[];
  from: string;
  tick: number;
}

export interface Violation {
  level: "never" | "warn";
  message: string;
  bindings: [string, Value][];
  loc: Loc;
}

export interface ActorSnap {
  id: string;
  cls: string;
  fields: ReadonlyMap<string, Value>;
}

export interface Reaction {
  when: number;
  src: string;
  bindings: [string, Value][];
}

/** Who changed an input fact: an `at` block, or an actor handling a message (an index into the tick's messages). */
export interface Origin {
  from: string;
  message?: number;
}

export interface TickRecord {
  tick: number;
  labels: string[];
  messages: MessageLog[];
  effects: Effect[];
  violations: Violation[];
  rejected: boolean;
  errors: { message: string; loc?: Loc; from: string }[];
  stats: StratumStat[];
  /** Candidates tried to evaluate the tick, before its reactions (see `RuntimeOptions.searchLimit`). */
  tried: number;
  changes: Map<string, Delta>; // every relation that changed this tick
  /** Who inserted or deleted each input fact that changed: relation -> tuple key -> origin. */
  origins: Map<string, Map<string, Origin>>;
  base: Map<string, TupleSet>;
  derived: Map<string, TupleSet>;
  /** Facts that are neither true nor false (the well-founded semantics), for relations that have some. Not in `derived`. */
  undef: Map<string, TupleSet>;
  actors: Map<string, ActorSnap>;
  reactions: Reaction[];
  spawned: string[];
  sent: number; // messages queued for the next tick
}

export interface RuntimeOptions {
  /** Called for every effect after its tick commits. */
  onEffect?: (e: Effect) => void;
  /** Per-effect-name handlers (take precedence over onEffect). */
  effects?: Record<string, (args: Value[], e: Effect) => void>;
  /** Safety cap for run(). */
  maxTicks?: number;
  /**
   * How many candidates (rows and list elements that a query tries, one by one) a tick may
   * try, and each query from the host: 10 million unless given, Infinity for no limit. A
   * tick that needs more is rejected: an unfinished search is never taken for an answer.
   */
  searchLimit?: number;
  /**
   * How many calls one function call in a rule, a handler or a query may make before it is
   * stopped, those it makes in turn included (default 10,000,000). It is what stops a
   * function that never ends. The program can say how many it needs in a comment
   * (`// runtime: steps 50000000`); what the host says goes first.
   */
  stepLimit?: number;
  /**
   * For tests of the language's laws: reorder a tick's messages before they are
   * delivered. Floor delivers them in the order they were sent; messages to different
   * actors commute, so a reordering that keeps each actor's own order gives the same tick.
   */
  deliveryOrder?: (messages: readonly Message[], tick: number) => Message[];
}

type Op = Change & { by?: Origin };

interface Buffer {
  spawnCount: number;
  ops: Op[];
  sends: Message[];
  effects: Effect[];
  spawns: { id: string; cls: string; args: Value[] }[];
}

/** Errors that leave a tick without a trustworthy state: in a rule, a `never` check or a starting actor. Others are only reported. */
const blocks = (e: TickRecord["errors"][number]) => e.from === "rules" || e.from === "never" || e.from === "commit" || e.from.startsWith("spawn ");

const newBuffer = (spawnCount = 0): Buffer => ({ spawnCount, ops: [], sends: [], effects: [], spawns: [] });

// JS callers can reuse mutable arrays and records. Copy data only where it
// crosses the host boundary, retaining Floor's tags and callable identities.
function copyData(v: Value): Value {
  if (typeof v === "number") return finite(v);
  if (Array.isArray(v)) return v.map(copyData);
  if (v instanceof Ref) return new Ref(v.id);
  if (v instanceof Ctor) return new Ctor(v.name, v.args.map(copyData), v.place);
  if (v instanceof Rec) return new Rec(Object.fromEntries(Object.entries(v.fields).map(([k, x]) => [k, copyData(x)])));
  return v;
}

const copyRow = (row: Tuple): Value[] => row.map(copyData);

export class Runtime {
  /** The program. It becomes a variant of itself when a relation gets too large to list (demand.ts). */
  prog: CompiledProgram;
  tick = -1;
  base = new Map<string, TupleSet>();
  derived = new Map<string, TupleSet>();
  /** the engine's running aggregates, kept in step with `derived` */
  private aggs: AggState | null = null;
  actors = new Map<string, ActorSnap>();
  pending: Message[] = [];
  history: TickRecord[] = [];
  /** What came from outside, and after which tick: a message, statements that ran as a tick, or a tick with nothing to do in it. */
  private inputs: ({ after: number } & ({ k: "send"; message: Message } | { k: "stmts"; stmts: Stmt[] } | { k: "wait" }))[] = [];
  shows: { loc: Loc; text: string; error?: boolean }[] = [];
  /** answers last seen by reactions that are evaluated each tick (those that use `now`) */
  private whenPrev = new Map<number, Set<string>>();
  /** views (of checks, reactions, watches) whose query failed at the last evaluation */
  private viewErrors: ReadonlyMap<string, FloorError> = new Map();
  private undef: Map<string, TupleSet> = new Map();
  private opts: RuntimeOptions;
  private spawnCount = 0;
  private watchers: { body: BodyItem[]; cb: WatchCallback; last?: Map<string, Value[]> }[] = [];
  private maxAt: number;

  /**
   * Why the program can't go on, if it can't: a rule or a `never` check failed on the
   * initial state, or on time passing by itself. There is no earlier state to go back to,
   * so no tick runs after it.
   */
  stopped?: string;

  private readonly contracts: Contracts;

  /** Start on the next thing that may take long: with a new allowance of candidates, and the host's limit on calls. */
  private allow(candidates = this.opts.searchLimit) {
    this.interp.stepLimit = this.opts.stepLimit ?? this.prog.steps ?? STEP_LIMIT;
    return this.interp.allow(candidates);
  }

  constructor(prog: CompiledProgram, opts: RuntimeOptions = {}) {
    this.prog = prog;
    this.opts = opts;
    this.contracts = new Contracts(prog.ast, prog.frontend ? (t) => prog.frontend!.printType(t) : printTypeExpr);
    this.maxAt = prog.ats.reduce((m, a) => Math.max(m, a.tick), 0);
    if (!prog.offers) this.offered(prog.source.decls);
  }

  get interp() { return this.prog.interp; }

  /** Nothing can ask this runtime for an effect it doesn't have, if it said which those are. */
  private offered(code: Decl[] | Stmt[]) {
    const { effects, onEffect } = this.opts;
    const offers = this.prog.offers ?? (effects && !onEffect ? new Map(Object.keys(effects).map((name) => [name, { name }])) : undefined);
    const [wrong] = offers ? checkOffers(code, offers, false) : [];
    if (wrong) throw wrong;
  }

  /** The program started with two rows for one key, and no tick has mended it. */
  private brokenKeys = false;

  private view(base = this.base, derived = this.derived): DbView {
    return { get: (rel) => derived.get(rel) ?? base.get(rel) };
  }

  /** A finished tick, with what happened in it (events.ts). */
  private viewOf(r: TickRecord): DbView {
    const get = (rel: string) => (this.prog.rels.get(rel)?.kind === "event" ? eventRows(r, rel) : r.derived.get(rel) ?? r.base.get(rel));
    // with undefined facts, `not` holds only of what is certainly false
    return r.undef.size ? polarView(get, possibleOf(get, r.undef)) : { get };
  }

  // ---------------- tick 0 ----------------

  init(): TickRecord {
    if (this.tick >= 0) throw new Error("already initialised");
    const p = this.prog;
    const env0 = new Env(new Map());

    for (const s of p.shows) {
      this.allow();
      try {
        this.shows.push({ loc: s.loc, text: show(this.interp.eval(s.e, env0, {})) });
      } catch (e) {
        if (!(e instanceof FloorError)) throw e;
        this.shows.push({ loc: e.loc ?? s.loc, text: e.message, error: true });
      }
    }

    const work = this.allow();
    for (const r of p.rels.values()) if (r.kind !== "derived") this.base.set(r.name, new TupleSet(r.arity));
    for (const f of p.facts) this.base.get(f.rel)!.add(f.tuple);
    this.base.get("now")!.add([0]);

    const errors: TickRecord["errors"] = [];
    const spawned: string[] = [];
    for (const s of p.spawns) {
      try {
        const args = s.args.map((a) => this.interp.eval(a, env0, {}));
        const snap = this.makeActor(s.name, p.actors.get(s.cls)!, args);
        this.actors.set(s.name, snap);
        this.addActorFacts(this.base, snap);
        spawned.push(s.name);
      } catch (e) {
        if (!(e instanceof FloorError)) throw e;
        errors.push({ message: e.message, loc: e.loc ?? s.loc, from: `spawn @${s.name}` });
      }
    }

    const changes = new Map<string, Delta>();
    for (const [r, set] of this.base) if (set.size) changes.set(r, { added: set.sorted(), removed: [] });

    let stats: StratumStat[] = [];
    try {
      const res = evaluate(p, this.base, null, changes);
      this.prog = res.prog;
      this.derived = res.derived;
      this.aggs = res.aggs;
      this.viewErrors = res.viewErrors;
      this.undef = res.undef;
      stats = res.stats;
      for (const [r, d] of res.deltas) if (d.added.length) changes.set(r, d);
    } catch (e) {
      if (!(e instanceof FloorError)) throw e;
      errors.push({ message: e.message, loc: e.loc, from: "rules" });
      for (const r of p.rels.values()) if (r.kind === "derived") this.derived.set(r.name, new TupleSet(r.arity));
    }
    this.tick = 0;
    const keys = errors.length ? [] : this.keyViolations(this.derived, changes);
    this.brokenKeys = keys.length > 0;
    const violations = errors.length ? [] : [...keys, ...this.runChecks(0, this.view(), this.derived, this.viewErrors, errors)];
    const effects: Effect[] = [];
    const failure = errors.find(blocks) ?? (work.spent ? errors[errors.length - 1] : undefined);
    this.allow();
    if (failure) {
      this.stopped = `The program can't start: ${failure.message}`;
      this.pending = [];
    }
    const reactions = failure ? [] : this.runWhens(0, effects, errors, changes);
    const rec: TickRecord = {
      tick: 0, labels: ["initial state"], messages: [], effects, violations, rejected: !!failure, errors, stats, tried: work.tried, changes, origins: new Map(),
      base: this.base, derived: this.derived, undef: this.undef, actors: this.actors, reactions, spawned, sent: this.pending.length,
    };
    this.finish(rec);
    return rec;
  }

  private makeActor(id: string, cls: ActorClass, args: Value[]): ActorSnap {
    const fields = new Map<string, Value>();
    cls.params.forEach((pn, i) => fields.set(pn, args[i]));
    const env = new Env(new Map(fields));
    for (const s of cls.state) {
      const v = this.interp.eval(s.init, env, {});
      fields.set(s.name, v);
      env.vars.set(s.name, v);
    }
    return { id, cls: cls.name, fields };
  }

  private addActorFacts(base: Map<string, TupleSet>, a: ActorSnap) {
    const cls = this.prog.actors.get(a.cls)!;
    const ref = new Ref(a.id);
    base.get(cls.name)!.add([ref]);
    for (const i of cls.implements) base.get(i)!.add([ref]);
    for (const pn of cls.params) if (cls.shown.has(pn)) this.storable(base, `${cls.name}.${pn}`, [ref, a.fields.get(pn)!]);
    for (const s of cls.state) if (s.pub) this.storable(base, `${cls.name}.${s.name}`, [ref, a.fields.get(s.name)!]);
  }

  private storable(base: Map<string, TupleSet>, rel: string, t: Tuple) {
    this.interp.storable(t);
    base.get(rel)!.add(t);
  }

  // ---------------- ticks ----------------

  /** Is there anything left to do? */
  get idle(): boolean {
    return this.stopped !== undefined || this.pending.length === 0 && this.tick >= this.maxAt;
  }

  /** Run ticks until nothing is scheduled or pending (or the cap is hit). */
  run(maxTicks = this.opts.maxTicks ?? 200): TickRecord[] {
    if (this.tick < 0) this.init();
    const out: TickRecord[] = [];
    let n = 0;
    while (!this.idle) {
      if (n++ >= maxTicks) {
        const last = this.history[this.history.length - 1];
        last.errors.push({ message: `Stopped after ${maxTicks} ticks: messages are still flowing. Is there a message loop?`, from: "runtime" });
        break;
      }
      out.push(this.step());
    }
    return out;
  }

  /**
   * Run ticks until a query has an answer. It is asked of each state as it stands after a
   * tick, the current one first, never of a tick in progress. At most `maxTicks` more ticks
   * run, and an answer after the last of them counts.
   *
   * Without an answer, `ended` says why it stopped, and none of the reasons says that there
   * never would be one. Nothing is thrown away: messages in flight stay queued, so calling
   * this, `run` or `step` again goes on from there.
   */
  runUntil(src: string, opts: { maxTicks?: number; idleTicks?: boolean } = {}): RunUntil {
    const body = this.fe.parseQuery(src), max = opts.maxTicks ?? this.opts.maxTicks ?? 200;
    const ticks: TickRecord[] = [];
    if (this.tick < 0) ticks.push(this.init());
    for (let n = 0; ; n++) {
      const answer = this.stopped === undefined ? this.queryItems(body) : { cols: [], rows: [] };
      const ended = this.stopped !== undefined ? "stopped" : answer.rows.length ? "match" : this.idle && !opts.idleTicks ? "idle" : n >= max ? "limit" : undefined;
      if (ended) return { ended, tick: this.tick, answer, ticks };
      ticks.push(this.step());
    }
  }

  /** Queue a message from the host; it is delivered on the next tick. */
  send(to: string | Ref, name: string, args: Value[] = [], from = "host") {
    if (this.stopped !== undefined) throw new FloorError(this.stopped);
    const message = { to: new Ref(typeof to === "string" ? to.replace(/^@/, "") : to.id), name, args: copyRow(args).map((v) => this.interp.adopt(v)), from };
    this.inputs.push({ after: this.tick, k: "send", message });
    this.pending.push(message);
  }

  /** Run one tick. */
  step(): TickRecord {
    if (this.stopped !== undefined) throw new FloorError(this.stopped);
    if (this.tick < 0) return this.init();
    if (this.idle) this.inputs.push({ after: this.tick, k: "wait" });
    return this.advance();
  }

  /**
   * The same run of another program: one that differs in what a question gives it. It gets the
   * same input at the same ticks. If nothing is left to happen here, it runs until that is so
   * there, and otherwise as far as this one is. Its effects go nowhere.
   */
  private again(prog: CompiledProgram): Runtime {
    const { maxTicks, searchLimit, stepLimit, deliveryOrder } = this.opts;
    const rt = new Runtime(prog, { maxTicks, searchLimit, stepLimit, deliveryOrder });
    const upTo = (tick: number) => { while (rt.tick < tick) rt.step(); };
    for (const x of this.inputs) {
      upTo(x.after);
      if (x.k === "send") rt.send(x.message.to, x.message.name, x.message.args, x.message.from);
      else if (x.k === "stmts") rt.performStmts(x.stmts);
      else upTo(x.after + 1);
    }
    if (this.idle) rt.run(); else upTo(this.tick);
    return rt;
  }

  private advance(input?: Stmt[]): TickRecord {
    const t = this.tick + 1;
    const p = this.prog;
    const snapshot = this.view();
    const work = this.allow();
    let buf = newBuffer(this.spawnCount);
    const collect = (local: Buffer, by: Origin) => {
      for (const op of local.ops) op.by = by;
      buf.ops.push(...local.ops);
      buf.effects.push(...local.effects);
      buf.spawns.push(...local.spawns);
      buf.spawnCount = local.spawnCount;
    };
    const errors: TickRecord["errors"] = [];
    const labels: string[] = [];
    const inbox = this.pending;
    if (input) {
      // Console sends are incoming, not replies. Its effects still belong to
      // the transaction. Don't consume pending messages if input fails.
      this.exec(input, new Env(new Map()), { db: snapshot, now: t }, buf, "console", null);
      const [now, later] = this.arriving(buf.sends, buf.spawns);
      for (const { at: _, ...m } of now) inbox.push(m);
      buf.sends = later;
    }
    this.pending = [];

    // 1. scheduled input
    const atSends: Message[] = [];
    for (const a of p.ats) {
      if (a.tick !== t) continue;
      if (a.label) labels.push(a.label);
      const local = newBuffer(buf.spawnCount);
      try {
        this.exec(a.block, new Env(new Map()), { db: snapshot, now: t }, local, `at ${t}`, null);
        collect(local, { from: `at ${t}` });
        const [now, later] = this.arriving(local.sends, local.spawns);
        atSends.push(...now);
        buf.sends.push(...later);
      } catch (e) {
        if (!(e instanceof FloorError)) throw e;
        errors.push({ message: e.message, loc: e.loc, from: `at ${t}` });
      }
    }

    // 2. deliver messages
    const working = new Map<string, Draft>(); // by actor
    const setUp = [...buf.ops]; // by the `at` blocks
    const messages: MessageLog[] = [];
    const arriving = [...inbox, ...atSends];
    for (const m of this.opts.deliveryOrder ? this.opts.deliveryOrder(arriving, t) : arriving) {
      const actor = this.actors.get(m.to.id);
      if (!actor) { messages.push({ ...m, status: "no such actor" }); continue; }
      const cls = p.actors.get(actor.cls)!;
      const h = cls.handlers.get(m.name);
      if (!h) { messages.push({ ...m, status: "not understood" }); continue; }
      if (!cls.open.has(m.name) && m.from !== `@${m.to.id}`) {
        const error = `${cls.name}.${m.name} is private: only @${m.to.id} itself can send it. To let others, write ${this.interp.q("pub")} before its handler`;
        messages.push({ ...m, status: "refused", error, loc: m.at ?? h.loc });
        errors.push({ message: `${m.name}(${m.args.map(show).join(", ")}) to @${m.to.id} from ${senderName(m.from)} was refused: ${error}`, loc: m.at, from: m.from });
        continue;
      }
      if (h.params.length !== m.args.length) {
        messages.push({ ...m, status: "error", error: `${cls.name}.${m.name} takes ${h.params.length} arguments but got ${m.args.length}`, loc: h.loc });
        continue;
      }
      // the boundary check: arguments must fit the handler's declared types
      const misfit = this.contracts.checkMessage(cls.name, m.name, h.params, m.args, (id) => this.actors.get(id)?.cls);
      if (misfit) {
        const error = `${cls.name}.${m.name} expects ${misfit}`;
        messages.push({ ...m, status: "refused", error, loc: m.at ?? h.loc });
        errors.push({ message: `${m.name}(${m.args.map(show).join(", ")}) to @${m.to.id} from ${senderName(m.from)} was refused: ${error}`, loc: m.at, from: m.from });
        continue;
      }
      let own = working.get(actor.id);
      if (!own) working.set(actor.id, own = new Draft(m.to, actor.fields, (rel) => snapshot.get(rel), p.rels, setUp));
      const local = newBuffer(buf.spawnCount);
      const draft = own.begin(local.ops);
      try {
        // `sender`: the actor that sent the message, if one did; fields and parameters of that name hide it
        const sender = m.from.startsWith("@") ? SOME(new Ref(m.from.slice(1))) : NONE;
        const env = new Env(draft, new Env(new Map([[SENDER, sender]]))).extend(new Map(h.params.map((pn, i) => [pn, m.args[i]])));
        this.exec(h.body, env, { db: { get: snapshot.get, own: own.table }, now: t, self: m.to }, local, `@${actor.id}`, { cls, draft });
        own.end(true);
        collect(local, { from: `@${actor.id}`, message: messages.length });
        buf.sends.push(...local.sends);
        messages.push({ ...m, status: "handled" });
      } catch (e) {
        if (!(e instanceof FloorError)) throw e;
        own.end(false);
        messages.push({ ...m, status: "error", error: e.message, loc: e.loc });
        errors.push({ message: `${cls.name} handling ${m.name}: ${e.message}`, loc: e.loc, from: `@${actor.id}` });
      }
    }

    // 3-5. commit, derive, check
    let rejected = false;
    let violations: Violation[] = [];
    if (work.spent) errors[errors.length - 1].message += ROLLED_BACK; // a handler's search wasn't finished
    let attempt = work.spent ? null : this.commit(t, buf, working, errors, messages);
    const before = this.prog;
    if (attempt) {
      this.prog = attempt.prog;
      const failed = errors.length;
      violations = [...this.keyViolations(attempt.derived, attempt.changes), ...this.runChecks(t, this.view(attempt.base, attempt.derived), attempt.derived, attempt.viewErrors, errors)];
      if (violations.some((v) => v.level === "never")) rejected = true;
      // a `never` check that fails can't say that nothing is wrong
      for (const e of errors.slice(failed)) if (blocks(e) || work.spent) { rejected = true; e.message += ROLLED_BACK; }
    }
    if (!attempt || rejected) {
      // roll back: the tick happens, but none of its changes do
      buf = newBuffer(this.spawnCount);
      this.prog = before;
      this.allow();
      const failedViolations = violations;
      const again: TickRecord["errors"] = [];
      attempt = this.commit(t, buf, new Map(), again);
      if (!attempt) return this.stop(t, labels, messages, failedViolations, errors, work.tried);
      this.prog = attempt.prog;
      // a `never` says why the tick was rejected, and a `warn` is about the state there is now
      const now = this.runChecks(t, this.view(attempt.base, attempt.derived), attempt.derived, attempt.viewErrors, again);
      violations = [...failedViolations.filter((v) => v.level === "never"), ...now.filter((v) => v.level === "warn")];
      // what still fails without the tick's changes, once
      for (const e of again) if (!errors.some((x) => x.loc === e.loc && x.from === e.from)) errors.push(e);
      rejected = true;
    }
    if (!rejected) this.brokenKeys = false;
    this.base = attempt.base;
    this.derived = attempt.derived;
    this.aggs = attempt.aggs;
    this.viewErrors = attempt.viewErrors;
    this.undef = attempt.undef;
    this.actors = attempt.actors;
    this.spawnCount = buf.spawnCount;
    this.tick = t;
    this.pending.push(...buf.sends);

    // 6. reactions
    this.allow();
    const effects = [...buf.effects];
    const reactions = this.runWhens(t, effects, errors, attempt.changes, rejected);

    const rec: TickRecord = {
      tick: t, labels, messages, effects, violations, rejected, errors, stats: attempt.stats, tried: work.tried, changes: attempt.changes, origins: attempt.origins,
      base: this.base, derived: this.derived, undef: this.undef, actors: this.actors, reactions, spawned: attempt.spawned, sent: this.pending.length,
    };
    this.finish(rec);
    return rec;
  }

  /** What an `at` block sends arrives at once, except at an actor it has just made, which is there from the next tick on. */
  private arriving(sends: Message[], spawns: Buffer["spawns"]): [now: Message[], later: Message[]] {
    const made = new Set(spawns.map((s) => s.id));
    return [sends.filter((m) => !made.has(m.to.id)), sends.filter((m) => made.has(m.to.id))];
  }

  /** Time passing made a rule fail, with or without this tick's changes: keep the last state, and stop. */
  private stop(t: number, labels: string[], messages: MessageLog[], violations: Violation[], errors: TickRecord["errors"], tried: number): TickRecord {
    this.stopped = `The program stopped at tick ${t}: ${errors.find(blocks)?.message.replace(ROLLED_BACK, "") ?? "a rule failed"}`;
    this.tick = t;
    this.pending = [];
    const rec: TickRecord = {
      tick: t, labels, messages, effects: [], violations, rejected: true, errors, stats: [], tried, changes: new Map(), origins: new Map(),
      base: this.base, derived: this.derived, undef: this.undef, actors: this.actors, reactions: [], spawned: [], sent: 0,
    };
    this.finish(rec);
    return rec;
  }

  private commit(
    t: number,
    buf: Buffer,
    working: ReadonlyMap<string, Draft>,
    errors: TickRecord["errors"],
    messages: MessageLog[] = [],
  ) {
    const p = this.prog;
    const base = new Map(this.base);
    const touched = new Set<string>();
    const touch = (rel: string) => {
      if (!touched.has(rel)) { touched.add(rel); base.set(rel, base.get(rel)!.clone()); }
      return base.get(rel)!;
    };
    try {
      // facts
      const origins = new Map<string, Map<string, Origin>>();
      const by = (rel: string, k: string, o?: Origin) => {
        if (!o) return;
        let m = origins.get(rel);
        if (!m) { m = new Map(); origins.set(rel, m); }
        m.set(k, o);
      };
      for (const op of buf.ops) {
        apply(touch(op.rel), op, p.rels.get(op.rel)?.keys, (k) => by(op.rel, k, op.by));
      }
      // actor state
      const actors = new Map(this.actors);
      for (const [id, { fields: draft }] of working) {
        const old = this.actors.get(id)!;
        const cls = p.actors.get(old.cls)!;
        let changed = false;
        for (const s of cls.state) {
          const before = old.fields.get(s.name)!, after = draft.get(s.name)!;
          if (key(before) === key(after)) continue;
          changed = true;
          if (!s.pub) continue;
          const rel = touch(`${cls.name}.${s.name}`);
          rel.delete([new Ref(id), before]);
          rel.add([new Ref(id), after]);
        }
        if (changed) actors.set(id, { id, cls: old.cls, fields: draft });
      }
      // spawns
      const spawned: string[] = [];
      for (const s of buf.spawns) {
        const snap = this.makeActor(s.id, p.actors.get(s.cls)!, s.args);
        actors.set(s.id, snap);
        const cls = p.actors.get(s.cls)!;
        for (const r of [cls.name, ...cls.implements, ...[...cls.shown].map((x) => `${cls.name}.${x}`)]) touch(r);
        this.addActorFacts(base, snap);
        spawned.push(s.id);
      }
      // relations read with prev: as they were when the last tick ended
      for (const r of p.rels.values()) {
        if (r.kind !== "prev") continue;
        const now = this.derived.get(r.of!) ?? this.base.get(r.of!)!;
        if (base.get(r.name) !== now) { base.set(r.name, now); touched.add(r.name); }
      }
      // clock
      const clock = touch("now");
      clock.deleteKey(tupleKey([t - 1]));
      clock.add([t]);
      if (p.logs) {
        base.set("received", handled(messages));
        touched.add("received");
      }

      const changes = new Map<string, Delta>();
      for (const r of touched) {
        const d = diff(this.base.get(r), base.get(r));
        if (d.added.length || d.removed.length) changes.set(r, d);
        else base.set(r, this.base.get(r)!); // keep sharing unchanged sets
      }
      const res = evaluate(p, base, this.derived, changes, this.base, this.aggs, this.viewErrors, this.undef);
      for (const [r, d] of res.deltas) if (d.added.length || d.removed.length) changes.set(r, d);
      return { prog: res.prog, base, derived: res.derived, undef: res.undef, aggs: res.aggs, viewErrors: res.viewErrors, actors, stats: res.stats, changes, spawned, origins };
    } catch (e) {
      if (!(e instanceof FloorError)) throw e;
      errors.push({ message: `${e.message}${ROLLED_BACK}`, loc: e.loc, from: "commit" });
      return null;
    }
  }

  /** A query's answers as environments: from its view if it has one, else by running it. */
  private answers(
    q: { body: BodyItem[]; plan: { locals: string[] }; loc: Loc; view?: string },
    db: DbView, derived: ReadonlyMap<string, TupleSet>, viewErrors: ReadonlyMap<string, FloorError>, ctx: Ctx,
  ): Env[] {
    if (!q.view) return this.interp.solutions(q.body, new Env(new Map()), ctx, q.loc);
    const err = viewErrors.get(q.view);
    if (err) throw err;
    return derived.get(q.view)!.sorted().map((t) => this.envOf(q.plan.locals, t));
  }

  private envOf(names: string[], t: Tuple): Env {
    return new Env(new Map(names.map((n, i) => [n, t[i]])));
  }

  /**
   * A keyed relation that rules compute has at most one row per key, like a `never`
   * check: only rows added this tick can break that, unless it was broken already.
   */
  private keyViolations(derived: ReadonlyMap<string, TupleSet>, changes: ReadonlyMap<string, Delta>): Violation[] {
    const out: Violation[] = [];
    for (const rel of (this.brokenKeys ? derived : changes).keys()) {
      const info = this.prog.rels.get(rel);
      if (!info?.keys || info.kind !== "derived") continue;
      const set = derived.get(rel)!;
      const seen = new Set<string>();
      for (const row of this.brokenKeys ? set.sorted() : changes.get(rel)!.added) {
        const vals = info.keys.map((i) => row[i]);
        const k = vals.map(key).join("|");
        if (seen.has(k)) continue;
        seen.add(k);
        const rows = set.lookup(info.keys, vals);
        if (rows.length < 2) continue;
        const names = info.keys.map((i) => info.cols[i]);
        out.push({
          level: "never",
          message: `'${rel}' has one row per ${names.join(" and ")}, but ${names.map((n, i) => `${n} = ${show(vals[i])}`).join(", ")} has ${rows.length}: ${rows.map((r) => `${rel}(${r.map(show).join(", ")})`).join(", ")}`,
          bindings: info.keys.map((i, j) => [info.cols[i], vals[j]]),
          loc: info.loc!,
        });
      }
    }
    return out;
  }

  private runChecks(now: number, db: DbView, derived: ReadonlyMap<string, TupleSet>, viewErrors: ReadonlyMap<string, FloorError>, errors: TickRecord["errors"]): Violation[] {
    const out: Violation[] = [];
    for (const c of this.prog.checks) {
      try {
        const sols = this.answers(c, db, derived, viewErrors, { db, now });
        for (const s of sols) {
          const bindings: [string, Value][] = c.plan.locals.map((n) => [n, s.get(n)!]);
          let message: string;
          try {
            message = display(this.interp.eval(c.message, s, { db, now }));
          } catch (e) {
            if (!(e instanceof FloorError)) throw e;
            message = `${c.text} (${e.message})`;
          }
          out.push({ level: c.level, message, bindings, loc: c.loc });
        }
      } catch (e) {
        if (!(e instanceof FloorError)) throw e;
        errors.push({ message: e.message, loc: e.loc ?? c.loc, from: c.level });
      }
    }
    return out;
  }

  /**
   * Fire reactions for answers that just became true. A reaction with a view fires on
   * the rows its view gained this tick; one that reads the clock as an expression is
   * re-run and compared with the answers it saw last tick.
   */
  private runWhens(t: number, effects: Effect[], errors: TickRecord["errors"], changes: ReadonlyMap<string, Delta>, rejected = false): Reaction[] {
    const db = this.view();
    // a watch that failed keeps its last answer: say so
    for (const w of this.prog.watches) {
      const err = w.view && this.viewErrors.get(w.view);
      if (err) errors.push({ message: err.message, loc: err.loc ?? w.loc, from: `show #${w.id + 1}` });
    }
    const reactions: Reaction[] = [];
    const fire = (w: (typeof this.prog.whens)[number], s: Env, bindings: [string, Value][]) => {
      // Time still advances on rejection: track clock edges but publish nothing.
      if (rejected) return;
      const local = newBuffer();
      this.exec(w.block, s, { db, now: t }, local, `when #${w.id + 1}`, null);
      this.pending.push(...local.sends);
      effects.push(...local.effects);
      reactions.push({ when: w.id, src: w.src, bindings });
    };
    for (const w of this.prog.whens) {
      try {
        if (w.view) {
          const err = this.viewErrors.get(w.view);
          if (err) throw err;
          for (const row of changes.get(w.view)?.added ?? []) {
            // one failing reaction doesn't stop the others
            try {
              fire(w, this.envOf(w.plan.locals, row), w.plan.locals.map((n, i) => [n, row[i]]));
            } catch (e) {
              if (!(e instanceof FloorError)) throw e;
              errors.push({ message: e.message, loc: e.loc ?? w.loc, from: `when #${w.id + 1}` });
            }
          }
          continue;
        }
        const sols = this.interp.solutions(w.body, new Env(new Map()), { db, now: t }, w.loc);
        const prev = this.whenPrev.get(w.id) ?? new Set<string>();
        const nowKeys = new Set<string>();
        for (const s of sols) {
          const bindings: [string, Value][] = w.plan.locals.map((n) => [n, s.get(n)!]);
          const k = bindings.map(([, v]) => key(v)).join("|");
          nowKeys.add(k);
          if (!prev.has(k)) fire(w, s, bindings); // edge-triggered: only newly true bindings react
        }
        this.whenPrev.set(w.id, nowKeys);
      } catch (e) {
        if (!(e instanceof FloorError)) throw e;
        errors.push({ message: e.message, loc: e.loc ?? w.loc, from: `when #${w.id + 1}` });
      }
    }
    return reactions;
  }

  private finish(rec: TickRecord) {
    this.history.push(rec);
    for (const e of rec.effects) {
      const h = this.opts.effects?.[e.name];
      if (!h && !this.opts.onEffect) continue;
      const out = { ...e, args: copyRow(e.args) };
      if (h) h(out.args, out);
      else this.opts.onEffect?.(out);
    }
    for (const w of this.watchers) this.notify(w, this.queryItems(w.body, rec.tick), rec.tick);
  }

  // ---------------- statements ----------------

  private exec(
    stmts: Stmt[],
    env: Env,
    ctx: Ctx,
    buf: Buffer,
    from: string,
    actor: { cls: ActorClass; draft: Map<string, Value> } | null,
  ): Env {
    const I = this.interp;
    for (const s of stmts) {
      switch (s.k) {
        case "assign": {
          const v = I.eval(s.e, env, ctx);
          const field = actor!.cls.state.find((f) => f.name === s.name);
          const f = field?.pub && unstorable(v);
          if (f) {
            throw new FloorError(f.open
              ? `'${s.name}' is public state, which rules can read, so it can't hold a function that reads facts or the clock. Leave out ${I.q("pub")}, or keep the data instead.`
              : `'${s.name}' is public state, a row that rules can read, and a row can't hold ${I.whyNot(f)}. Or leave out ${I.q("pub")}.`, s.loc);
          }
          actor!.draft.set(s.name, v);
          break;
        }
        case "let": {
          const v = I.eval(s.e, env, ctx);
          const env2 = I.match(s.pat, v, env, true);
          if (!env2) throw new FloorError(`Pattern doesn't match ${show(v)}`, s.pat.loc);
          env = env2;
          break;
        }
        case "spawn": {
          const cls = this.prog.actors.get(s.cls)!;
          let id: string;
          do { id = `${ownName(s.cls).toLowerCase()}${++buf.spawnCount}`; } while (this.actors.has(id));
          buf.spawns.push({ id, cls: cls.name, args: s.args.map((a) => I.eval(a, env, ctx)) });
          env = env.with(s.name, new Ref(id));
          break;
        }
        case "insert": {
          const tuple = this.evalArgs(s.atom, env, ctx, false) as Value[];
          I.storable(tuple, s.loc);
          buf.ops.push({ op: "insert", rel: s.atom.rel, tuple });
          break;
        }
        case "retract":
          buf.ops.push({ op: "retract", rel: s.atom.rel, args: this.evalArgs(s.atom, env, ctx, true) });
          break;
        case "send": {
          const target = I.eval(s.target, env, ctx);
          const targets = Array.isArray(target) ? target : [target];
          for (let tg of targets) {
            // an Option, like sender: Some's actor, or no one
            if (tg instanceof Ctor && tg.name === "None" && !tg.args.length) continue;
            if (tg instanceof Ctor && tg.name === "Some" && tg.args.length === 1) tg = tg.args[0];
            if (!(tg instanceof Ref)) throw new FloorError(`Messages go to actors like @ana, not ${show(tg)}`, s.target.loc);
            buf.sends.push({ to: tg, name: s.msg, args: s.args.map((a) => I.eval(a, env, ctx)), from, at: s.loc });
          }
          break;
        }
        case "emit":
          buf.effects.push({ name: s.name, args: s.args.map((a) => I.eval(a, env, ctx)), from, tick: ctx.now ?? 0 });
          break;
        case "if":
          if (I.truth(I.eval(s.cond, env, ctx), s.cond.loc, "if")) this.exec(s.then, env, ctx, buf, from, actor);
          else if (s.else) this.exec(s.else, env, ctx, buf, from, actor);
          break;
        case "for":
          for (const sol of I.solutions(s.body, env, ctx, s.loc, true)) this.exec(s.block, sol, ctx, buf, from, actor);
          break;
        case "match": {
          const v = I.eval(s.e, env, ctx);
          let matched = false;
          for (const arm of s.arms) {
            const env2 = I.match(arm.pat, v, env, true);
            if (!env2) continue;
            if (arm.guard && !I.truth(I.eval(arm.guard, env2, ctx), arm.guard.loc, "match guard")) continue;
            this.exec(arm.body, env2, ctx, buf, from, actor);
            matched = true;
            break;
          }
          if (!matched) throw new FloorError(`No match arm fits ${show(v)}`, s.loc);
          break;
        }
      }
    }
    return env;
  }

  private evalArgs(atom: Atom, env: Env, ctx: Ctx, allowWild: boolean): (Value | null)[] {
    const info = this.prog.rels.get(atom.rel);
    if (info && info.arity !== atom.args.length) {
      throw new FloorError(`Relation '${atom.rel}' has ${info.arity} columns but got ${atom.args.length}`, atom.loc);
    }
    return atom.args.map((a) => {
      if (a.k === "wild") {
        if (!allowWild) throw new FloorError(`${this.interp.q("wild")} is only allowed when retracting`, a.loc);
        return null;
      }
      return this.interp.eval(a, env, ctx);
    });
  }

  // ---------------- queries for hosts and the playground ----------------

  private record(tick?: number): TickRecord {
    const t = tick ?? this.tick;
    const r = this.history[t];
    if (!r) throw new FloorError(`No tick ${t} (the program is at tick ${this.tick})`);
    return r;
  }

  private resolved = new WeakMap<object, unknown>();
  /**
   * Input from outside (the console, a host) with the program's aliases resolved and its
   * temporal operators reading the program's hidden relations and its formulas compiled, as the checker does for the program.
   */
  /** A plain alias's relation; any other name as it is. */
  private alias = (n: string) => { const a = this.prog.interp.aliases.get(n); return a && !a.perm ? a.rel : n; };

  /**
   * A relation as a host names it: by its own name, a plain alias, or a definition given
   * relations as people read it, `reach(trusts)`, as well as by its internal name `reach[trusts]`.
   */
  private relName(name: string): string {
    if (this.prog.interp.hidden.has(this.alias(name))) throw new FloorError(this.prog.interp.unknownRel(this.alias(name)));
    if (this.relInfo(name)) return name;
    const plain = this.alias(name);
    if (plain !== name) return plain;
    if (!name.includes("(") || !this.prog.generics.generics.size) return name;
    return instanceNamed(this.fe.parseExpr(name), this.prog.generics, this.alias) ?? name;
  }

  private resolve<T extends object>(x: T): T {
    let r = this.resolved.get(x) as T | undefined;
    if (!r) {
      const aliases = this.prog.interp.aliases;
      const interp = this.prog.interp;
      r = resolveInstances(lowerInput(x, interp.constants, interp.events), this.prog.generics, this.alias);
      if (aliases.size) r = resolveAliases(r, aliases);
      r = nameInput(r, interp.functions, (n) => interp.relations.has(n) || interp.globals.has(n));
      r = resolvePast(r, this.hidden, this.prog.frontend?.word("once")) as T;
      r = resolveFormulas(r, { isRel: (n) => interp.relations.has(n), isFn: (n) => interp.globals.has(n), isKind: (n) => interp.kinds.has(n) });
      const secret = privateReads(r, interp.hidden)[0];
      if (secret) throw new FloorError(interp.unknownRel(secret.rel), secret.loc);
      this.resolved.set(x, r);
    }
    return r;
  }
  private get hidden() {
    return new Map([...this.prog.rels].flatMap(([name, info]) => (info.past ? [[name, info.past] as const] : [])));
  }

  /** The program's notation; needed by the methods that take source text. */
  private get fe(): Frontend {
    const f = this.prog.frontend;
    if (!f) throw new FloorError("This program was compiled without a syntax, so it can't read source text");
    return f;
  }

  /** Run a query (source text like `knows(a, b), not enemy(a, b)`) against a tick. */
  query(src: string, tick?: number): QueryResult {
    return this.queryItems(this.fe.parseQuery(src), tick);
  }

  /** A query's answers at a tick; `bound` gives some of its variables values (they are not columns of the answer). */
  queryItems(body: BodyItem[], tick?: number, bound?: ReadonlyMap<string, Value>): QueryResult {
    body = this.resolve(body);
    const r = this.record(tick);
    const db = this.viewOf(r);
    const env = new Env(new Map([...(bound ?? [])].map(([n, v]) => [n, this.interp.adopt(v)])));
    this.allow();
    return this.asRows(body, this.interp.solutions(body, env, { db, now: r.tick }), bound);
  }

  /**
   * For a test's query that says when (moments.ts): what its variables stand for in each answer
   * at a tick, `known` ones included. At a tick that the run doesn't have, nothing holds.
   */
  solutionsAt(body: BodyItem[], tick: number, known: ReadonlyMap<string, Value>): Map<string, Value>[] {
    body = this.resolve(body);
    const r = this.history[tick];
    const db: DbView = r ? this.viewOf(r) : { get: (rel) => { const info = this.prog.rels.get(rel); return info && new TupleSet(info.arity); } };
    this.allow();
    const env = new Env(new Map([...known].map(([n, v]) => [n, this.interp.adopt(v)])));
    const names = queryNames(body);
    const { locals } = this.interp.cachedPlan(body, new Set([...known.keys()].filter((n) => names.has(n))));
    return this.interp.solutions(body, env, { db, now: tick }).map((s) => new Map([...known, ...locals.map((n) => [n, copyData(s.get(n)!)] as [string, Value])]));
  }

  private asRows(body: BodyItem[], sols: Env[], bound?: ReadonlyMap<string, Value>): QueryResult {
    const names = queryNames(body);
    const plan = this.interp.cachedPlan(body, bound ? new Set([...bound.keys()].filter((n) => names.has(n))) : new Set());
    const cols = plan.locals.filter((c) => !c.startsWith("_"));
    return { cols, rows: sols.map((s) => cols.map((c) => copyData(s.get(c)!))) };
  }

  /**
   * Run a query, stopping after `limit` candidates with the answers found so far. Every row
   * is an answer; if `complete` is false there may be others, and no rows then doesn't mean
   * there are none. Rules and checks can't ask this: they would be wrong where it is unfinished.
   */
  search(src: string, opts: { limit: number; tick?: number }): QueryResult & { complete: boolean; tried: number } {
    const body = this.resolve(this.fe.parseQuery(src)), r = this.record(opts.tick);
    const work = this.allow(opts.limit);
    const { found, complete } = this.interp.search(body, new Env(new Map()), { db: this.viewOf(r), now: r.tick }, undefined, false, true);
    return { ...this.asRows(body, found), complete, tried: work.tried };
  }

  /** Evaluate an expression (may read relations) against a tick. */
  evalExpr(src: string, tick?: number): Value {
    return this.evalItem(this.fe.parseExpr(src), tick);
  }

  /** Evaluate an expression of the model against a tick. */
  evalItem(e: Expr, tick?: number): Value {
    e = this.resolve(e);
    const r = this.record(tick);
    this.allow();
    return copyData(this.interp.eval(e, new Env(new Map()), { db: this.viewOf(r), now: r.tick }));
  }

  /** Run statements as if from the outside world (e.g. `@ana <- go("cave")`) and advance one tick. */
  perform(src: string): TickRecord {
    return this.performStmts(this.fe.parseStmts(src));
  }

  /** Run statements of the model as input from the outside world, and advance one tick. */
  performStmts(written: Stmt[]): TickRecord {
    const stmts = this.resolve(written);
    this.offered(stmts);
    // input from outside handles the same effects as a reaction: it can ask, not change
    checkInputEffects(stmts, this.interp, this.prog.frontend, this.prog.effects.fnEffects);
    if (this.tick < 0) this.init();
    const after = this.tick, rec = this.advance(stmts);
    this.inputs.push({ after, k: "stmts", stmts: written });
    return rec;
  }

  // ---------------- questions that a test could ask ----------------

  /**
   * Ask anything a test can expect, or what an expression is. Beside a query, that is one that
   * says when, `knows(@dov, s) at t`, or asks in another world, `knows(@dov, s) given { without
   * at 3 }`. That world is the program with this setup, run again from the start with the input
   * this one got. What says neither is asked of `tick`, and what has a `given` of the last tick
   * of its own run, as in a test.
   */
  ask(src: string, opts: AskOptions = {}): Answer {
    const { tick } = this.record(opts.tick), question = this.question(src);
    if (!saysWhen(question)) {
      if (question.length === 1 && isExpression(question[0], this.interp)) return { cols: [], rows: [], value: this.evalExpr(src, tick), tick, worlds: 0 };
      return { ...this.query(src, tick), tick, worlds: 0 };
    }
    return this.asking(() => {
      const other = hasGiven(question) ? this.prog.asking(question) : null;
      const source = other?.source ?? withQuestion(this.prog.source, question, this.interp);
      const body = this.resolve(worldsOf(source).find((w) => !w.asks)!.expects[0].body);
      const { runs, tried } = this.others(opts.worldLimit);
      const parts = plan(body, new Set(), this.interp, other ? timelinesOf(other) : undefined);
      const value = asksValue(question, this.interp), rows = new Map<string, Value[]>();
      const found = [...answers(this, parts, [{ known: new Map(), tick, from: 0 }], runs)];
      // of closure(road, a, b), `road` is the relation, unless something gives it a value
      const names = shownNames(body).filter((n) => (found.length ? found[0].known.has(n) : !this.interp.relations.has(n)));
      for (const { known } of found) {
        const row = [...names.map((n) => known.get(n)!), ...(value ? [known.get(VALUE)!] : [])];
        rows.set(tupleKey(row), row);
      }
      const all = [...rows.values()], ends = [...tried.values()].map((rt) => rt!.tick);
      return {
        cols: value ? [...names, "value"] : names, rows: all, ...(value && !names.length && all.length === 1 ? { value: all[0][0] } : {}),
        ...(question.every((it) => it.k === "at" || it.k === "given") ? {} : { tick }), worlds: ends.length, ...(question.length === 1 && question[0].k === "given" ? { ended: ends[0] } : {}),
      };
    });
  }

  /** A question as it is written. */
  private question(src: string): TestQuery[] { return this.fe.parseQuestion(src); }

  /** An error in what a question adds is one error, in the question. */
  private asking<T>(f: () => T): T {
    try { return f(); } catch (e) {
      if (e instanceof CompileErrors) throw new FloorError(e.errors.map((x) => x.message).join("; "), e.errors.length === 1 ? aboutQuestion(e.errors[0]).loc : undefined, "check");
      throw e instanceof FloorError ? aboutQuestion(e) : e;
    }
  }

  private others(most?: number) {
    return otherRuns({ asker: "question", most, start: (p) => this.again(p), frontend: this.fe });
  }

  /**
   * Where a question that says when or in which world is asked: a run, a tick of it, and what is
   * asked there. Null if it says neither. It has to be about one tick of one world.
   */
  elsewhere(src: string): { rt: Runtime; tick: number; src: string } | null {
    const question = this.question(src);
    if (!saysWhen(question)) return null;
    const at = onePlace(question), one = "Ask why about one tick of one world: the last, or one with a number";
    if (!at) throw new FloorError(one, undefined, "check");
    let rt: Runtime = this;
    if (at.given) rt = this.asking(() => {
      const other = this.prog.asking(question), [it] = asksOf(worldsOf(other.source).find((w) => !w.asks)!.expects[0].body);
      return this.others().runs(timelinesOf(other)(it), [[]])[0]();
    });
    const tick = at.tick ?? rt.tick;
    if (tick > rt.tick) throw new FloorError(`No tick ${tick} (${at.given ? "that world" : "the program"} is at tick ${rt.tick})`);
    return { rt, tick, src: this.fe.printQuery(at.body) };
  }

  // ---------------- why and why not ----------------

  private explainerCache: Explainer | null = null;
  private get explainer(): Explainer {
    this.allow();
    if (this.explainerCache?.prog !== this.prog) this.explainerCache = new Explainer(this.prog, this.history);
    return this.explainerCache;
  }

  /** Why each fact matching `rel(args)` holds at a tick (at most `max` of them). Open arguments (`_`, variables) match anything. */
  why(src: string, tick?: number, limits?: ExplainLimits, max = 5): Why[] {
    const there = this.elsewhere(src);
    if (there) return there.rt.why(there.src, there.tick, limits, max);
    const { rel, pattern } = this.factPattern(src);
    const r = this.record(tick);
    const w = this.explainer.whyNot(rel, pattern, r.tick);
    return w.present.slice(0, max).map((t) => this.explainer.why(rel, t, r.tick, limits));
  }

  /** Why a fact holds at a tick. */
  whyFact(rel: string, tuple: Tuple, tick?: number, limits?: ExplainLimits): Why {
    const a = this.prog.interp.aliases.get(rel);
    return this.explainer.why(a ? a.rel : rel, a ? reorder(a, tuple) : tuple, this.record(tick).tick, limits);
  }

  /** Why nothing matches a fact pattern (`told(@ana, _)`) or a whole query at a tick. */
  whyNot(src: string, tick?: number): WhyNot {
    const there = this.elsewhere(src);
    if (there) return there.rt.whyNot(there.src, there.tick);
    return this.whyNotItems(this.fe.parseQuery(src), src, tick);
  }

  /** Why nothing matches a query of the model at a tick; `src` is how it is shown. */
  whyNotItems(body: BodyItem[], src: string, tick?: number): WhyNot {
    body = this.resolve(body);
    const t = this.record(tick).tick;
    const single = body.length === 1 ? this.interp.normalize(body[0]) : null;
    if (single?.k === "atom") return this.explainer.whyNot(single.atom.rel, this.argsPattern(single.atom.args), t);
    return this.explainer.whyNotQuery(body, src, t);
  }

  /** Why nothing matches a fact pattern (null = any value) at a tick. */
  whyNotFact(rel: string, pattern: readonly (Value | null)[], tick?: number): WhyNot {
    const a = this.prog.interp.aliases.get(rel);
    return this.explainer.whyNot(a ? a.rel : rel, a ? reorder(a, pattern) : pattern, this.record(tick).tick);
  }

  private factPattern(src: string): { rel: string; pattern: (Value | null)[] } {
    const body = this.resolve(this.fe.parseQuery(src));
    const it = body.length === 1 ? this.interp.normalize(body[0]) : null;
    if (it?.k !== "atom") throw new FloorError("Ask why about one fact, like knows(@ana, s)");
    return { rel: it.atom.rel, pattern: this.argsPattern(it.atom.args) };
  }

  private argsPattern(args: Expr[]): (Value | null)[] {
    return args.map((a) => (a.k === "wild" || (isPattern(a) && patVars(a).size) ? null : this.interp.eval(a, new Env(new Map()), {})));
  }

  /**
   * Subscribe to a query: the callback runs after every tick in which its answer
   * changed, with the whole answer and what changed (rows added and removed). It also
   * runs once at once, if the program has started, with every row as added.
   */
  watch(src: string, cb: WatchCallback): () => void {
    const w: (typeof this.watchers)[number] = { body: this.resolve(this.fe.parseQuery(src)), cb };
    this.watchers.push(w);
    if (this.tick >= 0) this.notify(w, this.queryItems(w.body), this.tick, true);
    return () => { this.watchers = this.watchers.filter((x) => x !== w); };
  }

  private notify(w: (typeof this.watchers)[number], rows: QueryResult, tick: number, always = false) {
    const now = new Map(rows.rows.map((r) => [r.map(key).join("|"), r]));
    const last = w.last ?? new Map<string, Value[]>();
    const added = rows.rows.filter((r) => !last.has(r.map(key).join("|")));
    const removed = [...last].filter(([k]) => !now.has(k)).map(([, r]) => r);
    if (!always && !added.length && !removed.length) return;
    // Keep the previous answer independent of edits to the callback's rows.
    w.last = new Map([...now].map(([k, row]) => [k, copyRow(row)]));
    w.cb(rows, tick, { added, removed });
  }

  /** A declared watch's answer at a tick: read from its view, or by running its query. */
  watchRows(w: { body: BodyItem[]; plan: { locals: string[] }; view?: string }, tick?: number): QueryResult {
    if (!w.view) return this.queryItems(w.body, tick);
    const r = this.record(tick);
    const cols = w.plan.locals.filter((c) => !c.startsWith("_"));
    const idx = cols.map((c) => w.plan.locals.indexOf(c));
    const project = (t: Tuple) => idx.map((i) => copyData(t[i]));
    const undef = r.undef.get(w.view)?.sorted().map(project);
    return { cols, rows: r.derived.get(w.view)!.sorted().map(project), ...(undef ? { undef } : {}) };
  }

  /** The facts of a relation that are neither true nor false at a tick (the well-founded semantics), sorted. */
  undefinedFacts(name: string, tick?: number): Tuple[] {
    return this.record(tick).undef.get(this.relName(name))?.sorted().map(copyRow) ?? [];
  }

  /** Contents of one relation at a tick, sorted. `reach(trusts)` names a use of a definition. */
  relation(name: string, tick?: number): Tuple[] {
    name = this.relName(name);
    const r = this.record(tick);
    if (this.relInfo(name)?.kind === "computed") throw new FloorError(`'${name}' is computed on demand. Use select with its inputs or a solvable result.`);
    const set = r.derived.get(name) ?? r.base.get(name);
    if (!set) throw new FloorError(this.interp.unknownRel(name));
    return set.sorted().map(copyRow);
  }

  relInfo(name: string): Relation | undefined { return this.prog.catalog.get(name); }

  /** Match a row in any relation. Null leaves a column open. The ordinary
   * planner decides whether to scan, look up a key, compute or solve. */
  select(name: string, pattern: readonly (Value | null)[], tick?: number): Tuple[] {
    const written = name;
    name = this.relName(name);
    const info = this.relInfo(name);
    if (!info) throw new FloorError(this.interp.unknownRel(name));
    if (pattern.length !== info.arity) throw new FloorError(`'${written}' needs ${info.arity} columns`);
    const bound = new Map<string, Value>();
    const args = pattern.map((v, i) => {
      const column = `%column${i}`;
      if (v !== null) bound.set(column, this.interp.adopt(v));
      return { k: "var" as const, name: column, loc: NOWHERE };
    });
    const r = this.record(tick);
    const body: BodyItem[] = [{ k: "atom", atom: { rel: name, args, loc: NOWHERE }, loc: NOWHERE }];
    this.allow();
    const answers = this.interp.solutions(body, new Env(bound), { db: this.viewOf(r), now: r.tick });
    return answers.map(env => args.map(a => copyData(env.get(a.name)!)));
  }
}

/** Where `runUntil` ended. */
export interface RunUntil {
  /**
   * `match`: the query has an answer. `idle`: nothing is left to happen (no messages, no
   * `at` blocks to come), though time could still pass. `limit`: as many ticks as allowed
   * ran. `stopped`: the program can't go on (`Runtime.stopped`).
   */
  ended: "match" | "idle" | "limit" | "stopped";
  /** The tick it ended at: with a match, the first that has an answer. */
  tick: number;
  answer: QueryResult;
  /** The ticks this call ran. */
  ticks: TickRecord[];
}

export interface QueryResult {
  cols: string[];
  rows: Value[][];
  /** Answers that are neither true nor false, when the query reads facts under the well-founded semantics. Not in `rows`. */
  undef?: Value[][];
}

export interface AskOptions {
  /** The tick to ask at (default: the last). */
  tick?: number;
  /** How many worlds the question may ask about (default 1,000). They are counted before any of them runs. */
  worldLimit?: number;
}

/** What `ask` found. */
export interface Answer extends QueryResult {
  /** What an expression is, if the question is one. */
  value?: Value;
  /** The tick it was asked of, if some of it doesn't say. */
  tick?: number;
  /** How many other worlds it asked about. */
  worlds: number;
  /** The last tick of the other world, for a question that is all about one. */
  ended?: number;
}

/** Rows that became true and rows that stopped being true. */
export interface QueryChange {
  added: Value[][];
  removed: Value[][];
}

export type WatchCallback = (rows: QueryResult, tick: number, change: QueryChange) => void;


