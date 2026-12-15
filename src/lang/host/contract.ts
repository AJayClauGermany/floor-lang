// The host contract: what a program needs from the program that embeds it, and what
// it offers back.
//
// A Floor program never touches the world directly. Everything that crosses its
// boundary is one of five things, and each belongs to one side:
//
//   the host brings                         the program offers
//   ---------------                         ------------------
//   ticks: when time moves (a clock)        inputs: messages it understands
//   effects: a handler per `emit` name      signals: watches, whose answers change
//   (optional) budgets: fuel, history kept  functions: pure ones the host can call
//
// Everything else (facts, rules, actors, checks, reactions, the order of a tick) is
// the language's and runs the same in every host. `hostContract` reads the five from
// a compiled program; `formatContract` prints them for people and `toWit` as a WIT
// world, the interface language of WebAssembly components, which is how a program
// would describe itself to a host written in any language.

import type { Stmt, TypeExpr } from "../core/model.ts";
import { columnTypes, type CompiledProgram } from "../semantics/checker.ts";
import { printType } from "../semantics/types.ts";
import { messageTypes, printTypeExpr } from "../semantics/contracts.ts";

export interface Param { name: string; type: string }

export interface HostContract {
  clock: {
    /** ticks that have `at` blocks: scripted input, tied to the tick count */
    scheduled: number[];
    /** whether anything reads the clock (`now`, `now(t)`), so the meaning of a tick shows */
    readsClock: boolean;
  };
  /** Messages the host can send, by actor. Classes whose actors are made at run time have `actor` null. */
  inputs: { actor: string | null; cls: string; messages: { name: string; params: Param[] }[] }[];
  /** Effects the host must handle: every `emit` in the program. */
  effects: { name: string; params: Param[]; from: string[] }[];
  /** Queries the host can subscribe to. */
  signals: { query: string; cols: Param[] }[];
  /** Functions the host can call directly. */
  functions: { name: string; params: Param[]; result: string; effects: string[] }[];
  /** Whether a tick can be rejected (`never` checks, key constraints): its effects are then never delivered. */
  canReject: boolean;
}

/** What the language promises every host, whatever the program. */
export const GUARANTEES = [
  "A tick runs only when the host asks for one; between ticks nothing happens.",
  "Messages sent from the host are delivered at the next tick, in the order they were sent.",
  "Effects are handed to the host after their tick commits, never during it; a rejected tick hands over none.",
  "The same program, given the same messages at the same ticks, makes the same history.",
  "Facts, rules, checks and reactions are the program's: a host reads them (query, watch, why), never writes them.",
];

export function hostContract(prog: CompiledProgram): HostContract {
  const ast = prog.ast;
  const msgTypes = messageTypes(ast);
  const show = (t: TypeExpr | null | undefined) => (t ? (prog.frontend ? prog.frontend.printType(t) : printTypeExpr(t)) : "Any");

  // inputs: each actor spawned by the program, then classes only spawned at run time
  const inputs: HostContract["inputs"] = [];
  const messagesOf = (cls: string) => [...prog.actors.get(cls)!.handlers.values()].map((h) => {
    const types = msgTypes.get(`${cls}.${h.name}`);
    return { name: h.name, params: h.params.map((p, i) => ({ name: p, type: show(types?.[i]) })) };
  });
  for (const s of prog.spawns) inputs.push({ actor: s.name, cls: s.cls, messages: messagesOf(s.cls) });
  const spawned = new Set(prog.spawns.map((s) => s.cls));
  for (const cls of prog.actors.keys()) if (!spawned.has(cls) && prog.actors.get(cls)!.handlers.size) inputs.push({ actor: null, cls, messages: messagesOf(cls) });

  // effects: every emit, wherever it is written; argument types are inferred (types.ts),
  // and an argument is named after the variable passed, if every emit passes the same one
  const effects = new Map<string, { names: (string | null)[]; from: Set<string> }>();
  const walk = (stmts: Stmt[], from: string) => {
    for (const s of stmts) {
      if (s.k === "emit") {
        const names = s.args.map((a) => (a.k === "var" ? a.name : null));
        const e = effects.get(s.name) ?? { names, from: new Set() };
        e.names = e.names.map((n, i) => (n === names[i] ? n : null));
        e.from.add(from);
        effects.set(s.name, e);
      }
      if (s.k === "if") { walk(s.then, from); if (s.else) walk(s.else, from); }
      if (s.k === "for") walk(s.block, from);
      if (s.k === "match") for (const a of s.arms) walk(a.body, from);
    }
  };
  for (const d of ast.decls) {
    if (d.k === "actor") for (const h of d.handlers) walk(h.body, `${d.name}.${h.name}`);
    if (d.k === "when") walk(d.block, "when");
    if (d.k === "at") walk(d.block, `at ${d.tick}`);
  }

  const signals = prog.watches.map((w) => {
    const types = w.view ? columnTypes(prog, w.view) : [];
    return { query: w.src, cols: w.plan.locals.filter((c) => !c.startsWith("_")).map((c, i) => ({ name: c, type: types[w.plan.locals.indexOf(c)] ?? types[i] ?? "Any" })) };
  });

  const rows = new Map(prog.effects.rows.filter((r) => r.context === "fn").map((r) => [r.label.slice(3), r.effects]));
  const functions = ast.decls.flatMap((d) => {
    if (d.k !== "fn") return [];
    const ty = prog.typing.fns.get(d.name);
    const result = d.ret ? show(d.ret) : ty ? printType(ty, prog.typing.ctorOwner) : "Any";
    return [{ name: d.name, params: d.params.map((p, i) => ({ name: p, type: show(d.types?.[i]) })), result, effects: rows.get(d.name) ?? [] }];
  });

  const readsNow = (x: unknown): boolean => JSON.stringify(x, (k, v) => (k === "loc" || k === "c" ? undefined : v)).match(/"k":"now"|"rel":"now"/) !== null;
  return {
    clock: { scheduled: [...new Set(prog.ats.map((a) => a.tick))].sort((a, b) => a - b), readsClock: prog.effects.rows.some((r) => r.effects.includes("time")) || readsNow(ast.decls.filter((d) => d.k !== "test")) },
    inputs,
    effects: [...effects].map(([name, e]) => {
      const tys = prog.typing.emits.get(name) ?? [];
      const params = e.names.map((n, i) => ({ name: n ?? `arg${i + 1}`, type: tys[i] ? printType(tys[i], prog.typing.ctorOwner) : "Any" }));
      return { name, params, from: [...e.from] };
    }),
    signals,
    functions,
    canReject: prog.checks.some((c) => c.level === "never") || [...prog.rels.values()].some((r) => r.kind === "derived" && r.keys),
  };
}

const sig = (ps: Param[]) => ps.map((p) => (p.type === "Any" ? p.name : `${p.name}: ${p.type}`)).join(", ");

/** The contract, for people. */
export function formatContract(c: HostContract): string {
  const out: string[] = [];
  out.push("The host brings:");
  out.push(`  ticks: call step() when time should move${c.clock.scheduled.length ? `; at blocks run at ticks ${c.clock.scheduled.join(", ")}` : ""}${c.clock.readsClock ? "; the program reads the clock, so what a tick means shows in its answers" : ""}`);
  if (c.effects.length) {
    out.push("  effects: a handler for each");
    for (const e of c.effects) out.push(`    ${e.name}(${sig(e.params)})   from ${e.from.join(", ")}`);
  } else out.push("  effects: none (the program emits nothing)");
  out.push("The program offers:");
  if (c.inputs.length) {
    out.push("  inputs: messages, each delivered at the next tick");
    for (const i of c.inputs) out.push(`    ${i.actor ? `@${i.actor}` : `any ${i.cls}`}: ${i.messages.map((m) => `${m.name}(${sig(m.params)})`).join(", ")}`);
  }
  if (c.signals.length) {
    out.push("  signals: watches, whose answers the host can subscribe to");
    for (const s of c.signals) out.push(`    ${s.query}`);
  }
  if (c.functions.length) {
    out.push("  functions:");
    for (const f of c.functions) out.push(`    ${f.name}(${sig(f.params)})${f.effects.length ? ` ! ${f.effects.join(", ")}` : ""}`);
  }
  if (c.canReject) out.push("  A tick can be rejected by a check; its effects are then never delivered.");
  out.push("The language guarantees:");
  for (const g of GUARANTEES) out.push(`  - ${g}`);
  return out.join("\n");
}

// ---------------------------------------------------------------- WIT

const WIT_KEYWORDS = new Set(["use", "type", "func", "u8", "u16", "u32", "u64", "s8", "s16", "s32", "s64", "f32", "f64", "char", "bool", "string", "option", "result", "list", "tuple", "record", "enum", "flags", "variant", "resource", "own", "borrow", "interface", "world", "import", "export", "package", "include", "static", "constructor", "future", "stream", "with", "as", "from", "_"]);

/** A WIT identifier: lower kebab-case, each part starting with a letter. */
export function witName(s: string): string {
  const parts = s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((p) => (/^[0-9]/.test(p) ? `n${p}` : p));
  const id = parts.join("-") || "x";
  return WIT_KEYWORDS.has(id) ? `%${id}` : id;
}

/** How a value crosses the component boundary: as a WIT number, string or bool when its type says so, otherwise as JSON. */
export type WitType = "f64" | "string" | "bool" | "value";
export const witType = (t: string): WitType => (t === "Number" ? "f64" : t === "String" ? "string" : t === "Bool" ? "bool" : "value");

export interface WitParam { name: string; type: WitType }
interface WitFn { name: string; params: WitParam[] }

/**
 * Every function of a program's WIT world, with what it stands for in the program.
 * `toWit` prints it; host/typed.ts implements it, so the two always agree.
 */
export interface WitPlan {
  pkg: string;
  /** imported: one per effect the program emits */
  effects: (WitFn & { effect: string })[];
  /** exported: one per message of each actor class; the first parameter names the actor */
  inputs: (WitFn & { cls: string; message: string; actors: string[] })[];
  /** exported: the current answers of each watch */
  signals: (WitFn & { watch: number; query: string; cols: WitType[] })[];
  /** exported: the program's pure functions */
  functions: (WitFn & { fn: string; result: WitType })[];
}

/** The name a JavaScript binding gives a WIT function: lowerCamelCase, without the keyword escape. */
export const camel = (wit: string) => wit.replace(/^%/, "").replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());

export function witPlan(c: HostContract, name = "program"): WitPlan {
  const unique = (used: Set<string>) => (base: string) => { let n = base, i = 2; while (used.has(n)) n = `${base}-${i++}`; used.add(n); return n; };
  const params = (ps: Param[], taken: string[] = []): WitParam[] => {
    const u = unique(new Set(taken));
    return ps.map((p) => ({ name: u(witName(p.name)), type: witType(p.type) }));
  };

  const eff = unique(new Set());
  const effects = c.effects.map((e) => ({ name: eff(witName(e.name)), effect: e.name, params: params(e.params) }));

  const inp = unique(new Set());
  const classes = new Map<string, { actors: string[]; messages: HostContract["inputs"][number]["messages"] }>();
  for (const i of c.inputs) {
    const k = classes.get(i.cls) ?? { actors: [], messages: i.messages };
    if (i.actor) k.actors.push(i.actor);
    classes.set(i.cls, k);
  }
  const inputs = [...classes].flatMap(([cls, k]) => k.messages.map((m) => ({
    name: inp(witName(`${cls}-${m.name}`)), cls, message: m.name, actors: k.actors,
    params: [{ name: "actor", type: "string" as const }, ...params(m.params, ["actor"])],
  })));

  const sig = unique(new Set());
  const signals = c.signals.map((s, i) => ({ name: sig(witName(s.query.split("(")[0] || "watch")), watch: i, query: s.query, params: [], cols: s.cols.map((x) => witType(x.type)) }));

  const fns = unique(new Set());
  const functions = c.functions.filter((f) => !f.effects.length).map((f) => ({ name: fns(witName(f.name)), fn: f.name, params: params(f.params), result: witType(f.result) }));

  return { pkg: witName(name), effects, inputs, signals, functions };
}

/** The contract as a WIT world: what a WebAssembly component of this program imports and exports. */
export function toWit(c: HostContract, name = "program"): string {
  const plan = witPlan(c, name);
  const params = (ps: WitParam[]) => ps.map((p) => `${p.name}: ${p.type}`).join(", ");
  const L: string[] = [];
  L.push(`// The boundary between ${name} and its host, as a WebAssembly component declares it.`);
  L.push(`package floor:${plan.pkg};`, "");
  L.push("interface types {");
  L.push("  /// A Floor value as JSON ({\"tag\": ..., \"args\": [...]} for constructors, {\"ref\": id} for actors): WIT types can't be recursive.");
  L.push("  type value = string;");
  L.push("  record tick {", "    number: u32,", "    rejected: bool,", "    errors: list<string>,", "  }");
  L.push("}", "");

  L.push("/// What the host brings: a handler for every effect the program emits, called after the tick commits.");
  L.push("interface effects {");
  L.push("  use types.{value};");
  for (const e of plan.effects) L.push(`  ${e.name}: func(${params(e.params)});`);
  L.push("}", "");

  L.push("/// Messages the host can send, one function per message of each actor class. Each is queued and delivered at the next tick.");
  L.push("/// `actor` names the receiver (\"@ana\" or \"ana\"); an error says it isn't an actor of that class.");
  L.push("interface inputs {");
  L.push("  use types.{value};");
  let last = "";
  for (const i of plan.inputs) {
    if (i.cls !== last) { L.push(`  /// ${i.cls}: ${i.actors.length ? i.actors.map((a) => `@${a}`).join(", ") : "actors made at run time"}`); last = i.cls; }
    L.push(`  ${i.name}: func(${params(i.params)}) -> result<_, string>;`);
  }
  L.push("}", "");

  L.push("/// Time: the host decides when a tick happens. The first step runs tick 0.");
  L.push("interface clock {");
  L.push("  use types.{tick};");
  L.push("  /// Run one tick: scheduled input, deliver messages, apply changes, re-derive, check, react.");
  L.push("  step: func() -> tick;");
  L.push("  /// Nothing queued, and no `at` block still to come.");
  L.push("  idle: func() -> bool;");
  L.push("  /// The last tick run.");
  L.push("  now: func() -> s32;");
  L.push("}", "");

  if (plan.signals.length) {
    L.push("/// Watches: the current answers of each, one row per answer.");
    L.push("interface signals {");
    L.push("  use types.{value};");
    for (const s of plan.signals) {
      const row = s.cols.length === 0 ? "bool" : s.cols.length === 1 ? s.cols[0] : `tuple<${s.cols.join(", ")}>`;
      L.push(`  /// watch ${s.query}`, `  ${s.name}: func() -> list<${row}>;`);
    }
    L.push("}", "");
  }

  if (plan.functions.length) {
    L.push("/// Pure functions: the same arguments always give the same result.");
    L.push("interface functions {");
    L.push("  use types.{value};");
    for (const f of plan.functions) L.push(`  ${f.name}: func(${params(f.params)}) -> result<${f.result}, string>;`);
    L.push("}", "");
  }

  L.push("world program {");
  if (plan.effects.length) L.push("  import effects;");
  L.push("  export inputs;", "  export clock;");
  if (plan.signals.length) L.push("  export signals;");
  if (plan.functions.length) L.push("  export functions;");
  L.push("}");
  return L.join("\n") + "\n";
}
