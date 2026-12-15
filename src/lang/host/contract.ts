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

import type { Expr, Stmt, TypeExpr } from "../core/model.ts";
import { columnTypes, type CompiledProgram } from "../semantics/checker.ts";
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
  functions: { name: string; params: Param[]; effects: string[] }[];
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

  // effects: every emit, wherever it is written
  const effects = new Map<string, { params: Param[]; from: Set<string> }>();
  const walk = (stmts: Stmt[], from: string) => {
    for (const s of stmts) {
      if (s.k === "emit") {
        const e = effects.get(s.name) ?? { params: s.args.map((a, i) => ({ name: `arg${i + 1}`, type: literalType(a) })), from: new Set() };
        // differing guesses at a parameter's type widen to Any
        s.args.forEach((a, i) => { if (e.params[i] && e.params[i].type !== literalType(a)) e.params[i].type = "Any"; });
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
  const functions = ast.decls.flatMap((d) => (d.k === "fn" ? [{ name: d.name, params: d.params.map((p, i) => ({ name: p, type: show(d.types?.[i]) })), effects: rows.get(d.name) ?? [] }] : []));

  const readsNow = (x: unknown): boolean => JSON.stringify(x, (k, v) => (k === "loc" || k === "c" ? undefined : v)).match(/"k":"now"|"rel":"now"/) !== null;
  return {
    clock: { scheduled: [...new Set(prog.ats.map((a) => a.tick))].sort((a, b) => a - b), readsClock: prog.effects.rows.some((r) => r.effects.includes("time")) || readsNow(ast.decls.filter((d) => d.k !== "test")) },
    inputs,
    effects: [...effects].map(([name, e]) => ({ name, params: e.params, from: [...e.from] })),
    signals,
    functions,
    canReject: prog.checks.some((c) => c.level === "never") || [...prog.rels.values()].some((r) => r.kind === "derived" && r.keys),
  };
}

function literalType(e: Expr): string {
  switch (e.k) {
    case "str": return "String";
    case "num": return "Number";
    case "bool": return "Bool";
    case "ref": case "self": return "Actor";
    default: return "Any";
  }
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

const witType = (t: string) => (t === "Number" ? "f64" : t === "String" ? "string" : t === "Bool" ? "bool" : "value");

/** The contract as a WIT world: what a WebAssembly component of this program would import and export. */
export function toWit(c: HostContract, name = "program"): string {
  const pkg = witName(name);
  const params = (ps: Param[]) => ps.map((p) => `${witName(p.name)}: ${witType(p.type)}`).join(", ");
  const unique = (base: string, used: Set<string>) => { let n = base, i = 2; while (used.has(n)) n = `${base}-${i++}`; used.add(n); return n; };
  const L: string[] = [];
  L.push(`// The boundary between ${name} and its host, as a WebAssembly component would declare it.`);
  L.push(`package floor:${pkg};`, "");
  L.push("interface types {");
  L.push("  /// A Floor value as JSON ({\"tag\": ..., \"args\": [...]} for constructors, {\"ref\": id} for actors): WIT types can't be recursive.");
  L.push("  type value = string;");
  L.push("  record tick {", "    number: u32,", "    rejected: bool,", "    errors: list<string>,", "  }");
  L.push("}", "");

  L.push("/// What the host brings: a handler for every effect the program emits, called after the tick commits.");
  L.push("interface effects {");
  L.push("  use types.{value};");
  const effNames = new Set<string>();
  for (const e of c.effects) L.push(`  ${unique(witName(e.name), effNames)}: func(${params(e.params)});`);
  L.push("}", "");

  L.push("/// Messages the host can send, one function per message of each actor class. Each is queued and delivered at the next tick.");
  L.push("interface inputs {");
  L.push("  use types.{value};");
  const inNames = new Set<string>();
  const classes = new Map<string, { actors: string[]; messages: HostContract["inputs"][number]["messages"] }>();
  for (const i of c.inputs) {
    const k = classes.get(i.cls) ?? { actors: [], messages: i.messages };
    if (i.actor) k.actors.push(`@${i.actor}`);
    classes.set(i.cls, k);
  }
  for (const [cls, k] of classes) {
    L.push(`  /// ${cls}: ${k.actors.length ? k.actors.join(", ") : "actors made at run time"}`);
    for (const m of k.messages) {
      const to = m.params.some((p) => witName(p.name) === "actor") ? "to-actor" : "actor";
      L.push(`  ${unique(witName(`${cls}-${m.name}`), inNames)}: func(${to}: string${m.params.length ? ", " : ""}${params(m.params)});`);
    }
  }
  L.push("}", "");

  L.push("/// Time: the host decides when a tick happens.");
  L.push("interface clock {");
  L.push("  use types.{tick};");
  L.push("  /// Run one tick: scheduled input, deliver messages, apply changes, re-derive, check, react.");
  L.push("  step: func() -> tick;");
  L.push("  /// Nothing queued, and no `at` block still to come.");
  L.push("  idle: func() -> bool;");
  L.push("}", "");

  if (c.signals.length) {
    L.push("/// Watches: the current answers of each, one row per answer.");
    L.push("interface signals {");
    L.push("  use types.{value};");
    const names = new Set<string>();
    for (const s of c.signals) {
      const cols = s.cols.map((x) => witType(x.type));
      const row = cols.length === 1 ? cols[0] : `tuple<${cols.join(", ")}>`;
      L.push(`  /// watch ${s.query}`, `  ${unique(witName(s.query.split("(")[0] || "watch"), names)}: func() -> list<${cols.length ? row : "bool"}>;`);
    }
    L.push("}", "");
  }

  const pure = c.functions.filter((f) => !f.effects.length);
  if (pure.length) {
    L.push("/// Pure functions: the same arguments always give the same result.");
    L.push("interface functions {");
    L.push("  use types.{value};");
    const names = new Set<string>();
    for (const f of pure) L.push(`  ${unique(witName(f.name), names)}: func(${params(f.params)}) -> value;`);
    L.push("}", "");
  }

  L.push("world program {");
  L.push("  import effects;");
  L.push("  export inputs;", "  export clock;");
  if (c.signals.length) L.push("  export signals;");
  if (pure.length) L.push("  export functions;");
  L.push("}");
  return L.join("\n") + "\n";
}
