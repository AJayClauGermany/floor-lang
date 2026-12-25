// The JavaScript runtime's side of the conformance suite: answers requests (protocol.ts).
//
//   node --experimental-transform-types --no-warnings src/conformance/javascript.ts
//
// It is the example to follow for another runtime. It only runs a program and writes down
// what can be observed; what should have been is the suite's to know.

import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { CompileErrors, FloorError, Runtime, compile, runTests, type CompiledProgram, type TickRecord, type Value } from "../lang/index.ts";
import { Ctor, Env, Rec, Ref, isFn, ownName } from "../lang/semantics/values.ts";
import type { Answer, Json, Outcome, Request, Shown, Tick } from "./protocol.ts";

export function toJson(v: Value): Json {
  if (typeof v === "number") return Number.isFinite(v) ? v + 0 : { number: String(v) as "Infinity" | "-Infinity" | "NaN" };
  if (typeof v === "string" || typeof v === "boolean") return v;
  if (Array.isArray(v)) return v.map(toJson);
  if (v instanceof Ctor) return { ctor: ownName(v.name), args: v.args.map(toJson) };
  if (v instanceof Ref) return { actor: v.id };
  if (v instanceof Rec) return { record: Object.fromEntries(Object.entries(v.fields).map(([k, x]) => [k, toJson(x)])) };
  if (isFn(v)) return { fn: ownName(v.name) };
  throw new Error("unknown value");
}

export function fromJson(x: Json): Value {
  if (typeof x !== "object") return x;
  if (Array.isArray(x)) return x.map(fromJson);
  if ("ctor" in x) return new Ctor(x.ctor, x.args.map(fromJson));
  if ("actor" in x) return new Ref(x.actor);
  if ("record" in x) return new Rec(Object.fromEntries(Object.entries(x.record).map(([k, v]) => [k, fromJson(v)])));
  if ("number" in x) return Number(x.number);
  throw new Error("A host can't send a function");
}

const rowsOf = (rows: readonly (readonly Value[])[]) => rows.map((r) => r.map(toJson));
const OUTCOMES: Record<TickRecord["messages"][number]["status"], Outcome> = {
  handled: "handled", error: "failed", refused: "refused", "not understood": "not understood", "no such actor": "no such actor",
};

/** The relations a program can name from outside its actors, by the name it has for them. */
function relationsOf(prog: CompiledProgram): [shown: string, name: string][] {
  return [...prog.rels.values()]
    .filter((r) => ["base", "derived", "state", "kind"].includes(r.kind) && !r.view && !r.past && r.name !== "now" && !prog.interp.hidden.has(r.name))
    .map((r) => [r.instance ? `${r.instance.of}(${r.instance.shown.join(", ")})` : r.name, r.name]);
}

/** Each `show` of the program, in source order, as a function of the tick. */
function showsOf(rt: Runtime): ((tick: number) => Shown)[] {
  const { prog } = rt;
  const values = prog.shows.map((s) => ({ at: s.loc.offset, shown: () => ({ value: toJson(rt.interp.eval(s.e, new Env(new Map()), {})) }) }));
  const queries = prog.watches.map((w) => {
    // the checker makes a query of an expression that reads facts or the clock: `value = …`, at the place of the whole `show`
    const isValue = w.body.length === 1 && w.body[0].k === "bind" && w.body[0].loc === w.loc;
    return { at: w.loc.offset, shown: (tick: number): Shown => {
      if (rt.history[tick].errors.some((e) => e.from === `show #${w.id + 1}`)) return { error: true };
      const { cols, rows } = rt.watchRows(w, tick);
      return isValue ? { value: toJson(rows[0][0]) } : { cols, rows: rowsOf(rows) };
    } };
  });
  return [...values, ...queries].sort((a, b) => a.at - b.at).map(({ shown }) => (tick) => {
    try { return shown(tick); } catch (e) { if (e instanceof FloorError) return { error: true }; throw e; }
  });
}

export function answer(request: Request): Answer {
  const { files = {}, input = [], ticks } = request;
  let prog: CompiledProgram;
  try {
    prog = compile(request.program, { env: [], file: "main.floor", read: (path) => (Object.hasOwn(files, path) ? files[path] : null) });
  } catch (e) {
    if (!(e instanceof CompileErrors)) throw e;
    return { errors: e.errors.map((x) => ({ line: x.loc && !x.loc.file ? x.loc.line : 0, message: x.message })) };
  }
  const rt = new Runtime(prog, { onEffect: () => {} });
  rt.init();
  while (rt.stopped === undefined && rt.tick < ticks && (!rt.idle || input.some((m) => m.tick > rt.tick))) {
    for (const m of input) if (m.tick === rt.tick + 1) rt.send(m.to, m.message, (m.args ?? []).map(fromJson));
    rt.step();
  }
  const relations = relationsOf(rt.prog), shows = showsOf(rt);
  const tickOf = (r: TickRecord): Tick => ({
    rejected: r.rejected,
    facts: Object.fromEntries(relations.map(([shown, name]) => [shown, rowsOf(rt.relation(name, r.tick))])),
    undefined: Object.fromEntries(relations.map(([shown, name]) => [shown, rowsOf(rt.undefinedFacts(name, r.tick))] as const).filter(([, rows]) => rows.length)),
    messages: r.messages.map((m) => ({ to: m.to.id, message: m.name, args: m.args.map(toJson), outcome: OUTCOMES[m.status] })),
    effects: r.effects.map((e) => [e.name, ...e.args.map(toJson)]),
    never: r.violations.filter((v) => v.level === "never").map((v) => v.message),
    warn: r.violations.filter((v) => v.level === "warn").map((v) => v.message),
    shown: shows.map((show) => show(r.tick)),
  });
  return {
    ticks: rt.history.map(tickOf),
    ended: rt.stopped !== undefined ? "stopped" : rt.idle ? "idle" : "limit",
    tests: Object.fromEntries(prog.tests.length ? runTests(prog, { maxTicks: ticks }).map((t) => [t.name, t.passed]) : []),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for await (const line of createInterface({ input: process.stdin })) {
    if (line.trim()) process.stdout.write(`${JSON.stringify(answer(JSON.parse(line) as Request))}\n`);
  }
}
