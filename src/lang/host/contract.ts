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
import { BUILTIN_CTORS } from "../semantics/builtins.ts";
import { columnTys, type CompiledProgram } from "../semantics/checker.ts";
import { ANY, declaredTy, isEmpty, printType, type Ty } from "../semantics/types.ts";
import { messageTypes, printTypeExpr } from "../semantics/contracts.ts";

/** A parameter or column: its type for people, and as the type checker knows it. */
export interface Param { name: string; type: string; ty: Ty }

/** A declared type (`type Mood = Calm | Angry(at)`): what each constructor's arguments can be. */
export interface DeclaredType { name: string; ctors: { name: string; fields?: string[]; args: Ty[] }[]; /** as people read it, with argument types */ shown: string }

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
  functions: { name: string; params: Param[]; result: string; resultTy: Ty; effects: string[] }[];
  /** Whether a tick can be rejected (`never` checks, key constraints): its effects are then never delivered. */
  canReject: boolean;
  /** The program's declared types, which values crossing the boundary can have. */
  types: DeclaredType[];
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
  const printTy = (t: Ty) => printType(t, prog.typing.ctorOwner);
  /** A parameter declared with a type, or none. */
  const declared = (name: string, t: TypeExpr | null | undefined): Param => ({ name, type: show(t), ty: t ? declaredTy(prog, t) : ANY });
  /** A parameter whose type is inferred. */
  const inferred = (name: string, t: Ty | undefined): Param => ({ name, type: t ? printTy(t) : "Any", ty: t ?? ANY });

  // inputs: each actor spawned by the program, then classes only spawned at run time
  const inputs: HostContract["inputs"] = [];
  const messagesOf = (cls: string) => [...prog.actors.get(cls)!.handlers.values()].filter((h) => prog.actors.get(cls)!.open.has(h.name)).map((h) => {
    const types = msgTypes.get(`${cls}.${h.name}`);
    return { name: h.name, params: h.params.map((p, i) => declared(p, types?.[i])) };
  });
  for (const s of prog.spawns) inputs.push({ actor: s.name, cls: s.cls, messages: messagesOf(s.cls) });
  const spawned = new Set(prog.spawns.map((s) => s.cls));
  for (const cls of prog.actors.keys()) if (!spawned.has(cls) && prog.actors.get(cls)!.open.size) inputs.push({ actor: null, cls, messages: messagesOf(cls) });

  // effects: every emit, wherever it is written; argument types are inferred (types.ts),
  // and an argument is named after what is passed, if every emit passes the same one
  const lower = (s: string | undefined) => (s && s !== "Option" ? s[0].toLowerCase() + s.slice(1) : null);
  const effects = new Map<string, { names: (string | null)[]; from: Set<string> }>();
  const walk = (stmts: Stmt[], from: string) => {
    for (const s of stmts) {
      if (s.k === "emit") {
        // named after the variable passed, or the declared type of the constructor
        const names = s.args.map((a) => (a.k === "var" ? a.name : a.k === "ctor" ? lower(prog.typing.ctorOwner.get(a.name)) : null));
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
    const types = w.view ? columnTys(prog, w.view) : [];
    return { query: w.src, cols: w.plan.locals.filter((c) => !c.startsWith("_")).map((c, i) => inferred(c, types[w.plan.locals.indexOf(c)] ?? types[i])) };
  });

  const rows = new Map(prog.effects.rows.filter((r) => r.context === "fn").map((r) => [r.label.slice(3), r.effects]));
  const functions = ast.decls.flatMap((d) => {
    if (d.k !== "fn" || !prog.pubs.has(d.name)) return [];
    const r = d.ret ? declared("result", d.ret) : inferred("result", prog.typing.fns.get(d.name));
    return [{ name: d.name, params: d.params.map((p, i) => declared(p, d.types?.[i])), result: r.type, resultTy: r.ty, effects: rows.get(d.name) ?? [] }];
  });

  const readsNow = (x: unknown): boolean => JSON.stringify(x, (k, v) => (k === "loc" || k === "c" ? undefined : v)).match(/"k":"now"|"rel":"now"/) !== null;
  return {
    clock: { scheduled: [...new Set(prog.ats.map((a) => a.tick))].sort((a, b) => a - b), readsClock: prog.effects.rows.some((r) => r.effects.includes("time")) || readsNow(ast.decls.filter((d) => d.k !== "test")) },
    inputs,
    effects: [...effects].map(([name, e]) => {
      const tys = prog.typing.emits.get(name) ?? [];
      const params = e.names.map((n, i) => inferred(prog.offers?.get(name)?.params?.[i] ?? n ?? `arg${i + 1}`, tys[i]));
      return { name, params, from: [...e.from] };
    }),
    signals,
    functions,
    canReject: prog.checks.some((c) => c.level === "never") || [...prog.rels.values()].some((r) => r.kind === "derived" && r.keys),
    // a constructor's arguments: as declared, or as inferred over every place it is built
    types: prog.types.map((t) => {
      const ctors = t.ctors.map((c) => ({ name: c.name, fields: c.fields, args: c.fields.map((_, i) => (c.types?.[i] ? declaredTy(prog, c.types[i]!) : prog.typing.ctors.get(c.name)?.[i] ?? ANY)) }));
      const shown = `type ${t.name} = ${ctors.map((c) => (c.fields.length ? `${c.name}(${c.fields.map((f, i) => `${f}: ${printTy(c.args[i])}`).join(", ")})` : c.name)).join(" | ")}`;
      return { name: t.name, ctors: ctors.map(({ name, args }) => ({ name, args })), shown };
    }),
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
    out.push("  signals: queries that are shown, whose answers the host can subscribe to");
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

/**
 * How a value crosses the component boundary. Numbers, strings, booleans, actors
 * (by id), lists, options, records and declared types have WIT types; anything else (a
 * function, a value that can be of several kinds, a record that may have more fields
 * than its type says, a recursive type) crosses as JSON.
 */
export type WitType =
  | "f64" | "string" | "bool" | "actor" | "value"
  | { list: WitType }
  | { option: WitType }
  | { result: { ok: WitType; error: WitType } }
  | { tuple: WitType[] }
  /** a declared type or a record, by its name in the world */
  | { def: string };

/**
 * A declared type as a WIT `enum` (no constructor has arguments) or `variant`, or a
 * record type as a WIT `record`. Floor's records have no names, so a record is named
 * after the first place it crosses (a parameter, a field, a function's result), and
 * records of one shape share one.
 */
export interface WitDef {
  name: string;
  /** the type's name in the program; for a record, as it is written */
  type: string;
  /** its declaration, with argument types */
  shown: string;
  enum: boolean;
  /** one per constructor; arguments cross as the payload, a tuple if there are several */
  cases: { name: string; ctor: string; args: WitType[] }[];
  /** a record's fields, by their WIT name and their name in the program */
  record?: { name: string; field: string; type: WitType }[];
}

export interface WitParam { name: string; type: WitType }
interface WitFn { name: string; params: WitParam[] }

/**
 * Every function of a program's WIT world, with what it stands for in the program.
 * `toWit` prints it; host/typed.ts implements it, so the two always agree.
 */
export interface WitPlan {
  pkg: string;
  /** the program's declared types that cross the boundary */
  types: WitDef[];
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

/** A WIT type as written in a world. */
export function printWit(t: WitType): string {
  if (typeof t === "string") return t;
  if ("list" in t) return `list<${printWit(t.list)}>`;
  if ("option" in t) return `option<${printWit(t.option)}>`;
  if ("result" in t) return `result<${printWit(t.result.ok)}, ${printWit(t.result.error)}>`;
  if ("tuple" in t) return `tuple<${t.tuple.map(printWit).join(", ")}>`;
  return t.def;
}

/** The kinds of value a type allows, counted: a WIT type needs exactly one. */
const kinds = (t: Ty) => [t.num, t.str, t.bool, t.fn, t.list, t.rec, t.ctors?.size || t.named?.size, t.refs?.size].filter(Boolean).length;

/**
 * Give each type its WIT type. Declared types become variants, unless they contain
 * themselves (`type Tree = Leaf | Node(Tree, Tree)`): WIT types can't be recursive.
 */
function witTypes(declared: DeclaredType[], taken: Set<string>) {
  const owner = new Map<string, string>(Object.entries(BUILTIN_CTORS).map(([n, c]) => [n, c.type]));
  for (const t of declared) for (const c of t.ctors) owner.set(c.name, t.name);
  const byName = new Map(declared.map((t) => [t.name, t]));

  // the declared types each one mentions, to find the recursive ones
  const mentions = (t: Ty, out: Set<string>): Set<string> => {
    if (t.list) mentions(t.list, out);
    for (const f of t.rec?.fields.values() ?? []) mentions(f, out);
    for (const [c, args] of t.ctors ?? []) { const o = owner.get(c); if (o && !(c in BUILTIN_CTORS)) out.add(o); for (const a of args) mentions(a, out); }
    for (const n of t.named?.keys() ?? []) out.add(n);
    return out;
  };
  const deps = new Map(declared.map((t) => [t.name, t.ctors.reduce((s, c) => { for (const a of c.args) mentions(a, s); return s; }, new Set<string>())]));
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean =>
    [...(deps.get(from) ?? [])].some((d) => d === to || (!seen.has(d) && (seen.add(d), reaches(d, to, seen))));

  const defs: WitDef[] = [];
  const named = new Map<string, string>();
  // a type shares a namespace with the functions of an interface that uses it
  const fns = new Set(taken);
  const fresh = (base: string) => unique(taken)(fns.has(base) ? `${base}-type` : base);
  const def = (name: string): WitType => {
    const t = byName.get(name);
    if (!t || reaches(name, name)) return "value";
    let n = named.get(name);
    if (!n) {
      n = fresh(witName(name));
      named.set(name, n);
      const cases = unique(new Set());
      const d: WitDef = {
        name: n, type: name, shown: t.shown, enum: t.ctors.every((c) => !c.args.length),
        cases: t.ctors.map((c) => ({ name: cases(witName(c.name)), ctor: c.name, args: c.args.map((a, i) => wit(a, c.fields?.[i] ?? c.name)) })),
      };
      defs.push(d); // after the types it uses
    }
    return { def: n };
  };
  // records by shape: their field names and the WIT types of their fields
  const records = new Map<string, string>();
  const record = (r: NonNullable<Ty["rec"]>, hint: string): WitType => {
    // a record that may have other fields too (`p.age` says only that p has one) has no WIT type
    if (r.open || !r.fields.size) return "value";
    const fields = [...r.fields].map(([field, ty]) => ({ field, type: wit(ty, field) }));
    const key = JSON.stringify(fields.map((f) => [f.field, printWit(f.type)]).sort());
    let n = records.get(key);
    if (!n) {
      n = fresh(witName(hint));
      records.set(key, n);
      const names = unique(new Set());
      const shown = printType({ rec: r }, owner);
      defs.push({ name: n, type: shown, shown, enum: false, cases: [], record: fields.map((f) => ({ name: names(witName(f.field)), ...f })) });
    }
    return { def: n };
  };
  const wit = (t: Ty, hint = "record"): WitType => {
    if (t.any || isEmpty(t) || kinds(t) !== 1) return "value";
    if (t.num) return "f64";
    if (t.str) return "string";
    if (t.bool) return "bool";
    if (t.refs) return "actor";
    // a list of two or more that aren't alike is a tuple; [x, y] of two numbers is as good as a list
    if (t.items && t.items.length > 1) {
      const items = t.items.map((x) => wit(x, `${hint}-item`));
      if (new Set(items.map(printWit)).size > 1) return { tuple: items };
    }
    if (t.list) return { list: wit(t.list, `${hint}-item`) };
    if (t.rec) return record(t.rec, hint);
    if (t.ctors || t.named) {
      const owners = new Set([...(t.ctors?.keys() ?? [])].map((c) => owner.get(c)));
      for (const n of t.named?.keys() ?? []) owners.add(n);
      const [o] = owners;
      if (owners.size !== 1 || !o) return "value";
      if (o === "Result") return { result: { ok: wit(t.ctors?.get("Ok")?.[0] ?? ANY), error: wit(t.ctors?.get("Error")?.[0] ?? ANY) } };
      if (o !== "Option") return def(o);
      const some = wit(t.ctors?.get("Some")?.[0] ?? ANY);
      // option<option<T>> has no single shape in JavaScript bindings
      return typeof some === "object" && "option" in some ? "value" : { option: some };
    }
    return "value";
  };
  return { wit, defs };
}

const unique = (used: Set<string>) => (base: string) => { let n = base, i = 2; while (used.has(n)) n = `${base}-${i++}`; used.add(n); return n; };

export function witPlan(c: HostContract, name = "program"): WitPlan {
  const fnNames = [
    ...c.effects.map((e) => e.name), ...c.inputs.flatMap((i) => i.messages.map((m) => `${i.cls}-${m.name}`)),
    ...c.signals.map((x) => x.query.split("(")[0]), ...c.functions.map((f) => f.name),
  ].map(witName);
  const { wit, defs } = witTypes(c.types ?? [], new Set(["value", "actor", "tick", ...fnNames]));
  const params = (ps: Param[], taken: string[] = []): WitParam[] => {
    const u = unique(new Set(taken));
    return ps.map((p) => ({ name: u(witName(p.name)), type: wit(p.ty, p.name) }));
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
    params: [{ name: "actor", type: "actor" as const }, ...params(m.params, ["actor"])],
  })));

  const sig = unique(new Set());
  const signals = c.signals.map((s, i) => ({ name: sig(witName(s.query.split("(")[0] || "watch")), watch: i, query: s.query, params: [], cols: s.cols.map((x) => wit(x.ty, x.name)) }));

  const fns = unique(new Set());
  const functions = c.functions.filter((f) => !f.effects.length).map((f) => ({ name: fns(witName(f.name)), fn: f.name, params: params(f.params), result: wit(f.resultTy, `${f.name}-result`) }));

  return { pkg: witName(name), types: defs, effects, inputs, signals, functions };
}

/** The contract as a WIT world: what a WebAssembly component of this program imports and exports. */
export function toWit(c: HostContract, name = "program"): string {
  const plan = witPlan(c, name);
  const params = (ps: WitParam[]) => ps.map((p) => `${p.name}: ${printWit(p.type)}`).join(", ");
  // the types an interface's functions mention
  const use = (fns: (WitFn & { result?: WitType; cols?: WitType[] })[]) => {
    const used = new Set<string>();
    const walk = (t: WitType) => {
      if (typeof t === "string") { if (t === "value" || t === "actor") used.add(t); }
      else if ("list" in t) walk(t.list);
      else if ("option" in t) walk(t.option);
      else if ("result" in t) { walk(t.result.ok); walk(t.result.error); }
      else if ("tuple" in t) t.tuple.forEach(walk);
      else used.add(t.def);
    };
    for (const f of fns) { f.params.forEach((p) => walk(p.type)); if (f.result) walk(f.result); f.cols?.forEach(walk); }
    return used.size ? [`  use types.{${[...used].join(", ")}};`] : [];
  };
  const L: string[] = [];
  L.push(`// The boundary between ${name} and its host, as a WebAssembly component declares it.`);
  L.push(`package floor:${plan.pkg};`, "");
  L.push("interface types {");
  L.push("  /// A Floor value with no WIT type, as JSON ({\"tag\": ..., \"args\": [...]} for constructors, {\"ref\": id} for actors).");
  L.push("  type value = string;");
  L.push("  /// An actor, by its id (\"ana\" for @ana).");
  L.push("  type actor = string;");
  for (const t of plan.types) {
    L.push(`  /// ${t.shown}`);
    if (t.record) {
      L.push(`  record ${t.name} {`);
      for (const f of t.record) L.push(`    ${f.name}: ${printWit(f.type)},`);
      L.push("  }");
    } else if (t.enum) L.push(`  enum ${t.name} { ${t.cases.map((k) => k.name).join(", ")} }`);
    else {
      L.push(`  variant ${t.name} {`);
      for (const k of t.cases) L.push(`    ${k.name}${k.args.length ? `(${printWit(k.args.length === 1 ? k.args[0] : { tuple: k.args })})` : ""},`);
      L.push("  }");
    }
  }
  L.push("  record tick {", "    number: u32,", "    rejected: bool,", "    errors: list<string>,", "  }");
  L.push("}", "");

  L.push("/// What the host brings: a handler for every effect the program emits, called after the tick commits.");
  L.push("interface effects {");
  L.push(...use(plan.effects));
  for (const e of plan.effects) L.push(`  ${e.name}: func(${params(e.params)});`);
  L.push("}", "");

  L.push("/// Messages the host can send, one function per message of each actor class. Each is queued and delivered at the next tick.");
  L.push("/// `actor` names the receiver (\"@ana\" or \"ana\"); an error says it isn't an actor of that class.");
  L.push("interface inputs {");
  L.push(...use(plan.inputs));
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
    L.push(...use(plan.signals));
    for (const s of plan.signals) {
      const row = s.cols.length === 0 ? "bool" : printWit(s.cols.length === 1 ? s.cols[0] : { tuple: s.cols });
      L.push(`  /// show ${s.query}`, `  ${s.name}: func() -> list<${row}>;`);
    }
    L.push("}", "");
  }

  if (plan.functions.length) {
    L.push("/// Pure functions: the same arguments always give the same result.");
    L.push("interface functions {");
    L.push(...use(plan.functions));
    for (const f of plan.functions) L.push(`  ${f.name}: func(${params(f.params)}) -> result<${printWit(f.result)}, string>;`);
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
