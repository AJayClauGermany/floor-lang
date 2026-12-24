// What went between the program's actors, and what it told the world, as relations:
//
//   received(actor, message)   the messages the actors handled this tick
//   emitted(effect)            what the program emitted this tick
//   rejected(message)          why this tick was rejected, so that nothing in it happened
//
//   never "{a} acted while dead" if received(a, _), dead(a)
//   test "Ben hears of it" { expect received(@ben, learn("map", _)) by 6 }
//   test "and says so" { expect emitted(print("I know!")) at t, t <= 7 }
//   test "nobody can take two" { expect rejected("{@ben} has two keys") at 3 }
//
// Their rows hold for one tick, like the clock's. A message is written as it is sent and an
// effect as it is emitted: `learn("map", _)` is a value named after the message, which only
// these relations hold. So a name that no actor handles, or that nothing emits, is an error.
//
// A tick's messages are handled before its rules are worked out, so rules, checks and
// reactions can read `received`. What it emits is complete only once its reactions have run,
// so `emitted` is for those who look at a finished tick: tests, and questions from outside.
// So is `rejected`: for the program, what a rejected tick did never happened.
//
// A program that has something of its own by one of these names keeps it.

import type { Decl, Expr, Program, Stmt } from "../core/model.ts";
import { isEvent } from "../core/rewrite.ts";
import { FloorError, type Loc } from "../core/errors.ts";
import { definedNames } from "./generics.ts";
import { editDistance } from "./interp.ts";
import type { MessageLog, TickRecord } from "./runtime.ts";
import { TupleSet } from "./tuples.ts";
import { Ctor } from "./values.ts";

/** Their columns. */
const EVENTS = { received: ["actor", "message"], emitted: ["effect"], rejected: ["message"] } as const;
type EventName = keyof typeof EVENTS;
export const EVENT_NAMES: readonly string[] = Object.keys(EVENTS);

/** The relations there are without being declared, and their columns: the clock's, and those of events the program doesn't name something itself. */
export function givenRelations(ast: Program): Map<string, readonly string[]> {
  const own = definedNames(ast);
  return new Map<string, readonly string[]>([["now", ["tick"]], ...Object.entries(EVENTS).filter(([n]) => !own.has(n))]);
}

/** What an error of a tick says if the tick was rejected because of it. */
export const ROLLED_BACK = " (tick rolled back)";

/** What can be written in the first two: every message an actor handles or effect emitted, and how many arguments it takes. */
export type EventNames = Partial<Record<Exclude<EventName, "rejected">, ReadonlyMap<string, ReadonlySet<number>>>>;

export function eventNames(ast: Program): EventNames {
  const given = givenRelations(ast);
  const received = new Map<string, Set<number>>(), emitted = new Map<string, Set<number>>();
  const add = (m: Map<string, Set<number>>, name: string, n: number) => m.set(name, (m.get(name) ?? new Set()).add(n));
  for (const d of ast.decls) if (d.k === "actor") for (const h of d.handlers) add(received, h.name, (h.pats ?? h.params).length);
  eachEmit(ast.decls, (s) => add(emitted, s.name, s.args.length));
  return { ...(given.has("received") ? { received } : {}), ...(given.has("emitted") ? { emitted } : {}) };
}

export function eachEmit(code: readonly (Decl | Stmt)[], f: (s: Extract<Stmt, { k: "emit" }>) => void) {
  const visit = (x: unknown) => {
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) { x.forEach(visit); return; }
    if ((x as Stmt).k === "emit") f(x as Extract<Stmt, { k: "emit" }>);
    for (const [k, v] of Object.entries(x)) if (k !== "loc" && k !== "c") visit(v);
  };
  visit(code);
}

/** The arguments of an atom of `rel`, with its message or effect as a value. The same array if there is nothing to do. */
export function eventArgs(rel: string, args: Expr[], names: EventNames, report: (e: FloorError) => void): Expr[] {
  const known = names[rel as keyof EventNames];
  if (!known || args.length !== EVENTS[rel as keyof EventNames].length) return args;
  const last = args.length - 1, e = args[last];
  if (e.k !== "call" || e.fn.k !== "var" || e.bare) {
    // a message that has been read already
    if (e.k === "ctor" && isEvent(e.name)) return args;
    if (e.k !== "var" && e.k !== "wild") report(new FloorError(`${rel} is asked about ${rel === "received" ? "a message, written as it is sent: received(@ana, go(_))" : "an effect, written as it is emitted: emitted(print(_))"}`, e.loc, "check"));
    return args;
  }
  const name = e.fn.name, takes = known.get(name);
  const what = rel === "received" ? "No actor handles a message" : "Nothing in this program emits";
  if (!takes) report(new FloorError(`${what} '${name}'${near(name, [...known.keys()])}`, e.loc, "check"));
  else if (!takes.has(e.args.length)) report(new FloorError(`${name} has ${count([...takes])}, but here it has ${e.args.length}`, e.loc, "check"));
  return [...args.slice(0, last), { k: "ctor", name, args: e.args, loc: e.loc }];
}

const count = (ns: number[]) => `${ns.sort((a, b) => a - b).join(" or ")} argument${ns.length === 1 && ns[0] === 1 ? "" : "s"}`;

/** `. Did you mean go?`, if a known name is close enough. */
export function near(name: string, known: string[]): string {
  const [best] = known.map((n) => [n, editDistance(n, name)] as const).filter(([, d]) => d <= Math.max(1, Math.min(2, Math.floor(name.length / 3)))).sort((a, b) => a[1] - b[1]);
  return best ? `. Did you mean ${best[0]}?` : "";
}

/** `emitted` and `rejected` where the tick isn't finished yet, and whether anything but a test reads `received`. */
export function eventUses(ast: Program, events: ReadonlySet<string>, report: (e: FloorError) => void): { received: boolean } {
  let received = false;
  const at = (rel: unknown, loc: Loc) => {
    if (typeof rel !== "string" || !events.has(rel)) return;
    if (rel === "received") received = true;
    else if (rel === "rejected") report(new FloorError("What a rejected tick did never happened, so the program can't react to it: only tests and questions from outside can read rejected(…). To let the tick happen and act on it, use a rule here in place of the check", loc, "check"));
    else report(new FloorError("What a tick emits is complete only once everything in it has run, so only tests and questions from outside can read emitted(…). Here, use what the effect was emitted for", loc, "check"));
  };
  const visit = (x: unknown) => {
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) { x.forEach(visit); return; }
    const o = x as Record<string, unknown>;
    if (Array.isArray(o.args)) at(o.rel, o.loc as Loc);
    if (o.k === "call" && (o.fn as Expr).k === "var") at((o.fn as Extract<Expr, { k: "var" }>).name, o.loc as Loc);
    for (const [k, v] of Object.entries(o)) if (k !== "loc" && k !== "c") visit(v);
  };
  for (const d of ast.decls) if (d.k !== "test") visit(d);
  return { received };
}

/** The messages that were handled, as rows of `received`. */
export function handled(messages: readonly MessageLog[]): TupleSet {
  const out = new TupleSet(2);
  for (const m of messages) if (m.status === "handled") out.add([m.to, new Ctor(m.name, m.args)]);
  return out;
}

const eventSets = new WeakMap<TickRecord, Map<string, TupleSet>>();
/** What happened in a finished tick, as rows of `received`, `emitted` or `rejected`. Nothing a rolled-back tick handled did. */
export function eventRows(r: TickRecord, rel: string): TupleSet {
  let sets = eventSets.get(r);
  if (!sets) eventSets.set(r, sets = new Map());
  let out = sets.get(rel);
  if (!out) {
    if (rel === "received") out = handled(r.rejected ? [] : r.messages);
    else {
      out = new TupleSet(1);
      if (rel === "emitted") for (const e of r.effects) out.add([new Ctor(e.name, e.args)]);
      else if (r.rejected) for (const m of reasons(r)) out.add([m]);
    }
    sets.set(rel, out);
  }
  return out;
}

/** Why a tick was rejected: what its `never` checks say, and the errors it couldn't go on after. */
const reasons = (r: TickRecord): string[] => [
  ...r.violations.filter((v) => v.level === "never").map((v) => v.message),
  ...r.errors.filter((e) => e.message.endsWith(ROLLED_BACK)).map((e) => e.message.slice(0, -ROLLED_BACK.length)),
];
