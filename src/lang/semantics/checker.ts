// The checker / compiler: turns a parsed Program into a CompiledProgram.
//
// It resolves names, infers relations, checks arities and purity, plans every rule
// body (so body order never matters) and stratifies rules so that negation and
// aggregation are only applied to relations that are already complete.

import { collectAliases, resolveAliases } from "./aliases.ts";
import { lower, lowerInput } from "./lower.ts";
import { functionNames, nameFunctions, nameInput } from "./functions.ts";
import { IN } from "../core/model.ts";
import type { Annotations, Atom, BodyItem, Decl, Expr, Handler, Lattice, Program, Stmt, TestQuery, TypeExpr } from "../core/model.ts";
import { Interp, boundBy, exprRelations, isEmptyCall, isPattern, patVars, prevRel, refs, type Plan } from "./interp.ts";
import { byPlace, FloorError, lineOf, type Loc } from "../core/errors.ts";
import { BUILTINS, BUILTIN_CTORS } from "./builtins.ts";
import { quoteWord, type Concept, type Frontend } from "../core/frontend.ts";
import { Closure, Env, key, ownName, show, tupleKey, type Value } from "./values.ts";
import { asNamed, privateReads, writeOutTables, wrongColumns } from "./owned.ts";
import { declaredTy, eventTys, inferTypes, isEmpty, meet, printType, within, type Ty, type TypeInfo } from "./types.ts";
import { EFFECTS, checkEffects, type EffectResult } from "./effects.ts";
import { desugarPast, type Hidden } from "./temporal.ts";
import { desugarFormulas } from "./formulas.ts";
import { SENDER, mergeClauses } from "./clauses.ts";
import { Names } from "./names.ts";
import { definedNames, expandGenerics, type Generic, type Generics, type Instance } from "./generics.ts";
import { eventUses, givenRelations } from "./events.ts";
import { comprehensionHints } from "./hints.ts";
import { checkOffers, type Offer } from "./offers.ts";
import { findDemand } from "./demand.ts";
import { expandTypeNames, namesIn } from "./type-names.ts";
import { MAX_FACTS, TupleSet } from "./tuples.ts";
import { asksOf, compiledExpect, plan as planMoments, timed, timelinesOf } from "./moments.ts";
import { withQuestion } from "./questions.ts";
import { inWorld, isCase, namesOutsideFacts, plain, worldKey, worldsOf, type World } from "./worlds.ts";

/** prev: a hidden input holding another relation as it was at the end of the previous tick */
export type RelKind = "base" | "derived" | "state" | "kind" | "clock" | "event" | "prev";

export interface RelInfo {
  name: string;
  arity: number;
  cols: string[];
  kind: RelKind;
  loc?: Loc;
  /** The actor class it belongs to: its state, or a table of its own (owned.ts), which only it can change. */
  owner?: string;
  /** a hidden relation the engine maintains for a check, reaction or watch (its answers) */
  view?: { of: "check" | "when" | "show"; id: number };
  /** declared column types */
  types?: Annotations;
  /** for kind prev: the relation it holds the previous tick of */
  of?: string;
  /** key columns: at most one row per key; inserting a row replaces the row with its key */
  keys?: number[];
  /** a min/max column: one row per value of the other columns (its keys), holding the best value */
  lattice?: Lattice;
  /** a hidden relation that holds a past-time operator's answers (`once q`, `q since r`; see temporal.ts) */
  past?: Hidden;
  /** a definition given relations: `reach(trusts, …)` is reach[trusts] (see generics.ts) */
  instance?: Instance;
}

/** Type names every program has. A declared type, class or interface can't reuse them. */
export const BUILTIN_TYPES = new Map<string, number>([["Number", 0], ["String", 0], ["Bool", 0], ["Any", 0], ["Fn", 0], ["Option", 1], ["Result", 2]]);

export interface RuleInfo {
  id: number;
  decl: Extract<Decl, { k: "rule" }>;
  head: Atom;
  plan: Plan;
  /** plan variants for semi-naive evaluation: body item index -> plan with that atom reading the delta */
  deltaPlans: Map<number, Plan>;
  /** positive atoms: body item index -> relation */
  posAtoms: { index: number; rel: string }[];
  /** relations used under negation or inside aggregates / expressions */
  nonPos: Set<string>;
  /** relations read inside expressions (aggregates, lookups, functions that read), not only by a plain `not` */
  exprReads: Set<string>;
  /** relations read inside `forall` or `not (...)` (also in exprReads) */
  formulaReads: Set<string>;
  /**
   * The rule before the relations it uses that have too many facts were replaced by their
   * rules (demand.ts), if there are any. The rest of this describes what the engine runs.
   */
  written?: { plan: Plan; posAtoms: RuleInfo["posAtoms"]; nonPos: Set<string> };
  src: string;
  /** A rule of a library definition: that rule as the library writes it. Its place is where the program uses it. */
  library?: string;
}

export interface Stratum {
  index: number;
  rels: string[];
  rules: RuleInfo[];
  inputs: Set<string>; // every relation read by the stratum's rules
  nonPosInputs: Set<string>; // inputs read under not / inside aggregates
  recursive: boolean;
  /** One relation with too many facts to list: they are worked out where they are used (demand.ts). */
  onDemand?: boolean;
  /**
   * The group depends on itself through a plain `not`, so it has no stratified answer.
   * It is evaluated with the well-founded semantics (Van Gelder, Ross and Schlipf 1991):
   * each fact is true, false, or undefined.
   */
  wellFounded?: boolean;
  /** The group reads, directly or not, a well-founded group, so its facts may be undefined too. */
  threeValued?: boolean;
}

export interface ActorClass {
  name: string;
  params: string[];
  implements: string[];
  state: { name: string; init: Expr; pub?: true }[];
  /** The parameters and state rules can read, as `Class.name`. The rest only the actor itself can. */
  shown: ReadonlySet<string>;
  /** The messages anyone can send. The rest only the actor itself can. */
  open: ReadonlySet<string>;
  handlers: Map<string, Handler>;
  loc: Loc;
}

export interface CheckInfo {
  level: "never" | "warn";
  /** A string expression, evaluated in each solution. */
  message: Expr;
  /** The message as written, for display. */
  text: string;
  body: BodyItem[];
  plan: Plan;
  loc: Loc;
  id: number;
  /** the relation holding the query's answers (its columns are plan.locals) */
  view?: string;
}

export interface WhenInfo {
  id: number;
  body: BodyItem[];
  plan: Plan;
  /** the relation holding the query's answers; absent if the query reads the clock as an expression */
  view?: string;
  block: Stmt[];
  loc: Loc;
  src: string;
}

export interface WatchInfo {
  id: number;
  body: BodyItem[];
  plan: Plan;
  /** the relation holding the query's answers; absent if the query reads the clock as an expression */
  view?: string;
  /** The query as written in the program's notation, for display. */
  src: string;
  loc: Loc;
}

export interface CheckOptions {
  /**
   * Definitions with relation parameters a program may use without writing them (Floor's
   * library of relations, src/lang/std/relations.ts). The program's own names come first.
   */
  library?: Program;
  /**
   * The built-in functions the program can name, by the name it has for each (default: all,
   * by their own). Linking (lang/modules.ts) works it out from the environment and the imports.
   */
  builtins?: ReadonlyMap<string, string>;
  /** For a name the program doesn't have: where it could import it from, if somewhere (lang/modules.ts). */
  offer?: (name: string, file?: string) => string | undefined;
  /** For tests: how many facts are too many to list (demand.ts). */
  most?: number;
  /** The effects the runtime offers (offers.ts), if it says. */
  offers?: ReadonlyMap<string, Offer>;
  /** They are only a tool's, which shows any effect: a program can name more in its front matter. */
  listed?: boolean;
  /** This is a program as one of its tests sees it (worlds.ts): `without` leaves out some of its facts. */
  inTest?: {
    /** Facts it leaves out. */
    without(rel: string, row: Value[], loc: Loc): boolean;
    /** Whether something is written in its setup. */
    own(loc: Loc): boolean;
    /** The names in it whose values come with each case, and the patterns of facts to leave out that depend on them. */
    uses: string[];
    cases: Atom[];
  };
}

export interface CompiledProgram {
  /** All queryable definitions, including graphs that are only computed on demand. */
  readonly catalog: Interp["catalog"];
  /** The program the semantics runs: aliases resolved, temporal operators compiled to rules, formulas to queries. */
  ast: Program;
  /** The program as written. */
  source: Program;
  /** Query items compiled from a formula (forall, or, not over and), by location: the formula as written. */
  shown: Map<Loc, BodyItem>;
  /** The notation the program was written in: parses console input, prints display text, spells messages. */
  frontend: Frontend | null;
  /** How many calls one call may make, if the program's front matter says (see RuntimeOptions.stepLimit). */
  steps?: number;
  interp: Interp;
  rels: Map<string, RelInfo>;
  strata: Stratum[];
  rules: RuleInfo[];
  facts: { rel: string; tuple: Value[]; loc: Loc }[];
  /** Something in it other than a test reads `received`, so each tick keeps the messages it handled as rows (events.ts). */
  logs: boolean;
  /** The effects of the runtime it was compiled for, if that said (offers.ts). */
  offers?: ReadonlyMap<string, Offer>;
  actors: Map<string, ActorClass>;
  interfaces: Map<string, { name: string; msgs: { name: string; params: string[] }[] }>;
  spawns: Extract<Decl, { k: "spawn" }>[];
  ats: Extract<Decl, { k: "at" }>[];
  whens: WhenInfo[];
  checks: CheckInfo[];
  watches: WatchInfo[];
  /** Values to show once, before tick 0. */
  shows: { e: Expr; loc: Loc }[];
  /** run by the test runner (testing.ts), not by the program */
  tests: Extract<Decl, { k: "test" }>[];
  fns: string[];
  /** Definitions the program makes public: what a host can call, and other files can import. */
  pubs: ReadonlySet<string>;
  types: Extract<Decl, { k: "type" }>[];
  /** Inferred types of relation columns, actor fields and function results. */
  typing: TypeInfo;
  /** Problems that don't stop the program, such as a match that misses a case. */
  warnings: FloorError[];
  /** Notes a tool may show that are not problems, such as a name of the program's own that the library also has. */
  hints: FloorError[];
  /** What each declaration can do besides compute a value (semantics/effects.ts). */
  effects: EffectResult;
  /** Definitions with relation parameters, and the instances the program uses (semantics/generics.ts). */
  generics: Generics;
  /** The library and built-in functions it was compiled with, to compile it again the same way. */
  library?: Program;
  builtins?: ReadonlyMap<string, string>;
  /** The program as some of a test's expectations see it: compiled again, with the test's setup (worlds.ts). */
  world(w: World): CompiledProgram;
  /** For a world whose setup has names from a query (`World.uses`): the program with values for them, in that order. Give them again before asking an earlier run anything. */
  cases?: (values: Value[]) => CompiledProgram;
  /** The program with a question from outside, as its only test (questions.ts). */
  asking(question: TestQuery[]): CompiledProgram;
  /** The same program with one more relation worked out where it is used: one of `interp.demand.candidates` (demand.ts). */
  unlist(rel: string): CompiledProgram;
}

/** A relation's name for people: a view is named after its check, reaction or watch. */
export function relLabel(prog: CompiledProgram, name: string): string {
  const info = prog.rels.get(name);
  if (info?.kind === "prev") return `${prog.frontend?.word("prev") ?? "prev"} ${relLabel(prog, info.of!)}`;
  if (info?.past) return pastLabel(prog, info.past);
  if (info?.instance) return `${info.instance.of}(${info.instance.shown.join(", ")})`;
  const v = info?.view;
  if (!v) return name;
  const word = (c: Concept) => prog.frontend?.word(c) ?? c;
  if (v.of === "check") { const c = prog.checks[v.id]; return `${word(c.level)} ${c.text || `#${v.id + 1}`}`; }
  if (v.of === "when") return `${word("when")} #${v.id + 1}`;
  const w = prog.watches[v.id];
  return `${word("show")} ${w.src || `#${v.id + 1}`}`;
}

/** A past-time operator as written: `once knows`. */
const pastLabel = (prog: Pick<CompiledProgram, "frontend">, h: Hidden) => `${prog.frontend?.word("once") ?? "once"} ${h.once}`;

/** The inferred type of each column of a relation, printed, e.g. ["string", "number"]. */
export function columnTypes(prog: CompiledProgram, rel: string): string[] {
  return columnTys(prog, rel).map((t) => printType(t, prog.typing.ctorOwner));
}

/** The inferred type of each column of a relation. */
export function columnTys(prog: CompiledProgram, rel: string): Ty[] {
  const info = prog.rels.get(rel);
  if (!info) return [];
  if (info.kind === "prev") return columnTys(prog, info.of!);
  let cols = prog.typing.rels.get(rel);
  if (info.kind === "clock") cols = [{ num: true }];
  if (info.kind === "event") cols = eventTys(info.arity);
  if (info.kind === "kind") {
    const impl = prog.actors.has(rel) ? [rel] : [...prog.actors.values()].filter((a) => a.implements.includes(rel)).map((a) => a.name);
    cols = [{ refs: new Set(impl) }];
  }
  if (info.kind === "state") cols = [{ refs: new Set([info.owner!]) }, prog.typing.fields.get(info.name) ?? {}];
  return cols ?? [];
}

export class CompileErrors extends Error {
  constructor(public errors: FloorError[]) {
    super(errors.map((e) => e.describe()).join("\n"));
  }
}

/**
 * Check a semantic model and prepare it to run. `frontend` is optional: it is only
 * used to spell keywords in messages and to print display text.
 */
export function compileProgram(ast: Program, frontend: Frontend | null = null, opts: CheckOptions = {}): CompiledProgram {
  const q = (c: Concept, fallback?: string) => quoteWord(frontend, c, fallback);
  const written = new Map<Decl, Decl>(); // a declaration as written, before its aliases were resolved
  const header = (d: Decl) => (frontend ? frontend.printHeader(written.get(d) ?? d) : d.k);
  const errors: FloorError[] = [];
  const attempt = (f: () => void) => {
    try { f(); } catch (e) {
      if (e instanceof FloorError) { e.phase = e.phase === "syntax" ? "syntax" : "check"; errors.push(e); } else throw e;
    }
  };
  const interp = new Interp();
  interp.frontend = frontend;
  interp.offer = opts.offer;
  if (opts.builtins) {
    for (const n of BUILTINS.keys()) if (!n.startsWith("%")) interp.globals.delete(n);
    for (const [n, of] of opts.builtins) interp.globals.set(n, BUILTINS.get(of)!);
  }
  // aliases are only other names: rewrite them away before anything reads the program
  const aliasError = (e: FloorError) => { e.phase = "check"; errors.push(e); };
  const source = ast;
  // An expectation that a test adds something for is checked in a world of its own (worlds.ts), at the end.
  let worlds: World[] = [];
  if (!opts.inTest) {
    attempt(() => { worlds = worldsOf(ast); });
    if (worlds.length) ast = { ...ast, decls: ast.decls.map((d) => (d.k === "test" ? { ...d, items: worlds.flatMap((w) => (w.test === d && !w.given.length && !w.asks ? w.expects : [])) } : d)) };
  }
  // An actor's own tables become relations that say whose each row is (owned.ts). Linking has done it already, if there was any.
  ast = writeOutTables(ast);
  // second names for types are written out (type-names.ts)
  const named = expandTypeNames(ast, BUILTIN_TYPES, aliasError);
  ast = named.ast;
  interp.typeNames = named.meaning;
  // shorter ways to write something else, written out
  const lowered = lower(ast, aliasError);
  ast = lowered.ast;
  interp.constants = lowered.constants;
  interp.events = lowered.events;
  // relation parameters: each use of a definition becomes an ordinary relation with its own rules
  const generic = expandGenerics(ast, aliasError, opts.library, opts.offer);
  const expanded = generic.ast;
  ast = expanded;
  interp.aliases = collectAliases(ast, aliasError);
  ast = resolveAliases(ast, interp.aliases, aliasError);
  const resolved = ast;
  // names of functions in queries, and calls of what a query's names hold
  const known = definedNames(ast);
  for (const d of ast.decls) if (d.k === "rule") known.add(d.head.rel); else if (d.k === "fact") d.atoms.forEach((a) => known.add(a.rel));
  interp.functions = functionNames(ast.decls);
  const naming = nameFunctions(ast, interp.functions, (n) => known.has(n) || interp.globals.has(n));
  ast = naming.ast;
  // the past-time operator `once` becomes a hidden relation computed by rules
  const temporal = desugarPast(ast, new Set(ast.decls.flatMap((d) => (d.k === "fn" ? [d.name] : []))), aliasError, frontend?.word("once"));
  ast = temporal.ast;
  // forall, and or / not over relations, become queries the engine already runs (Lloyd–Topor)
  const formulas = desugarFormulas(ast, new Set(interp.globals.keys()));
  ast = formulas.ast;
  // Function and handler clauses become one match on the arguments.
  const clauses = mergeClauses(ast, aliasError);
  ast = clauses.ast;
  if (errors.length) throw new CompileErrors(errors); // the rest would only repeat them
  resolved.decls.forEach((d, i) => {
    const e = expanded.decls[i];
    const w = generic.written.get(e) ?? e;
    if (d !== w) written.set(d, w);
  });
  for (const [d, w] of naming.written) written.set(d, written.get(w) ?? w);
  for (const [d, w] of temporal.written) written.set(d, written.get(w) ?? w);
  for (const [d, w] of formulas.written) written.set(d, written.get(w) ?? w);
  for (const [d, w] of clauses.written) written.set(d, written.get(w) ?? w);
  for (const d of ast.decls) { const w = lowered.written.get(written.get(d) ?? d); if (w) written.set(d, w); }
  for (const d of ast.decls) { const w = named.written.get(written.get(d) ?? d); if (w) written.set(d, w); }
  const rels = interp.catalog.tables;
  const actors = new Map<string, ActorClass>();
  const interfaces = new Map<string, { name: string; msgs: { name: string; params: string[] }[] }>();
  const fns: string[] = [];
  const types: Extract<Decl, { k: "type" }>[] = [];
  const globalEnv = new Env(new Map());

  const addRel = (info: RelInfo) => {
    const prev = rels.get(info.name);
    if (prev) {
      if (prev.arity !== info.arity) {
        throw new FloorError(`Relation '${info.name}' has ${prev.arity} column${prev.arity === 1 ? "" : "s"} but here it has ${info.arity}`, info.loc);
      }
      return prev;
    }
    // Each public field is a partial function from actor identity to value.
    if (info.kind === "state") info.keys = [0];
    rels.set(info.name, info);
    return info;
  };

  // ---- pass 1: types, functions, interfaces, actors, declared relations ----
  const given = givenRelations(ast);
  for (const [name, cols] of given) addRel({ name, arity: cols.length, cols: [...cols], kind: name === "now" ? "clock" : "event" });
  const events = eventUses(ast, new Set([...given.keys()].filter((n) => n !== "now")), aliasError);
  const kindNames = new Set(ast.decls.flatMap((d) => (d.k === "actor" || d.k === "interface" || (d.k === "type" && d.asRecord) ? [d.name] : [])));
  const isKind = (n: string) => BUILTIN_TYPES.has(n) || interp.typeNames.has(n) || kindNames.has(n);
  for (const d of ast.decls) {
    attempt(() => {
      switch (d.k) {
        case "import": throw new FloorError("Imports must be linked before a program is checked: compile it from its source", d.loc);
        case "type":
          if (types.some((t) => t.name === d.name)) throw new FloorError(`Type '${ownName(d.name)}' is defined twice`, d.loc);
          types.push(d);
          for (const c of d.ctors) {
            if (Object.hasOwn(BUILTIN_CTORS, c.name)) throw new FloorError(`${c.name} is built in: it is a constructor of ${BUILTIN_CTORS[c.name].type}. Use that type, or give this constructor another name.`, d.loc);
            // a type written where constructors go would quietly be a constructor of that name
            if (!c.fields.length && c.name !== d.name && isKind(c.name)) {
              throw new FloorError(`'${ownName(c.name)}' is a type already, and this would be a constructor called ${ownName(c.name)}. For a value of any of these types, write brackets: (${d.ctors.map((x) => ownName(x.name)).join(" | ")})`, d.loc);
            }
            if (interp.ctors.has(c.name)) throw new FloorError(`Constructor '${c.name}' is defined twice`, d.loc);
            interp.ctors.set(c.name, c.fields);
            interp.ctorPlaces.set(c.name, { type: d.name, at: d.ctors.indexOf(c) });
          }
          break;
        case "fn":
          if (rels.has(d.name)) throw new FloorError(`'${d.name}' is already a table, so it can't also be a function`, d.loc);
          if (interp.globals.has(d.name) && fns.includes(d.name)) throw new FloorError(`Function '${d.name}' is defined twice`, d.loc);
          interp.catalog.define(d);
          { const f = new Closure(d.name, d.params, d.body, globalEnv);
            if (d.constant) f.constant = {};
            if (d.constant && d.body.k === "lambda") interp.lambdaNames.set(d.body, d.name);
            interp.globals.set(d.name, f); }
          fns.push(d.name);
          break;
        case "interface":
          if (interfaces.has(d.name)) throw new FloorError(`Interface '${d.name}' is defined twice`, d.loc);
          interfaces.set(d.name, { name: d.name, msgs: d.msgs });
          interp.kinds.add(d.name);
          addRel({ name: d.name, arity: 1, cols: ["actor"], kind: "kind", loc: d.loc });
          break;
        case "actor": {
          if (actors.has(d.name)) throw new FloorError(`Actor class '${d.name}' is defined twice`, d.loc);
          const handlers = new Map<string, Handler>();
          for (const h of d.handlers) {
            if (handlers.has(h.name)) throw new FloorError(`${d.name} handles '${h.name}' twice`, h.loc);
            handlers.set(h.name, h);
          }
          const names = new Set<string>();
          for (const n of [...d.params, ...d.state.map((s) => s.name)]) {
            const table = ast.decls.find((x) => x.k === "rel" && x.owner === d.name && x.name === `${d.name}.${n}`);
            if (table) throw new FloorError(`${d.name} has a table and a field called '${n}'. Give one of them another name.`, table.loc);
            if (names.has(n)) throw new FloorError(`${d.name} has two fields called '${n}'`, d.loc);
            names.add(n);
          }
          const shown = new Set([...(d.pubs ?? []).map((i) => d.params[i]), ...d.state.filter((s) => s.pub).map((s) => s.name)]);
          // an interface is a promise to others, so its messages are public
          const open = new Set([...d.handlers.filter((h) => h.pub).map((h) => h.name), ...ast.decls.flatMap((x) => (x.k === "interface" && d.implements.includes(x.name) ? x.msgs.map((m) => m.name) : []))]);
          for (const n of names) if (!shown.has(n)) interp.hidden.set(`${d.name}.${n}`, d.params.includes(n) ? "parameter" : "state");
          actors.set(d.name, { name: d.name, params: d.params, implements: d.implements, state: d.state, shown, open, handlers, loc: d.loc });
          interp.kinds.add(d.name);
          addRel({ name: d.name, arity: 1, cols: ["self"], kind: "kind", loc: d.loc });
          for (const p of d.params) if (shown.has(p)) addRel({ name: `${d.name}.${p}`, arity: 2, cols: ["self", p], kind: "state", owner: d.name, loc: d.loc });
          for (const s of d.state) {
            if (s.pub) addRel({ name: `${d.name}.${s.name}`, arity: 2, cols: ["self", s.name], kind: "state", owner: d.name, loc: s.loc });
          }
          break;
        }
        case "rel": {
          if (interp.catalog.get(d.name)?.kind === "computed") throw new FloorError(`'${d.name}' is a function, so it can't also be a relation`, d.loc);
          if (rels.has(d.name)) throw new FloorError(`Relation '${d.name}' is declared twice`, d.loc);
          const seen = new Set<string>();
          for (const c of d.cols) {
            if (seen.has(c)) throw new FloorError(`Relation '${d.name}' has two columns called '${c}'`, d.loc);
            seen.add(c);
          }
          if (d.keys && d.keys.length === d.cols.length) {
            throw new FloorError(`Every column of '${d.name}' is a key, so a key says nothing. Leave at least one column out of the key.`, d.loc);
          }
          let keys = d.keys;
          if (d.lattice) {
            if (d.keys) throw new FloorError(`'${d.name}' has a ${d.lattice.fn} column, which already keeps one row per value of the other columns. Leave out ${q("key")}.`, d.loc);
            const group = d.cols.map((_, i) => i).filter((i) => i !== d.lattice!.col);
            if (group.length) keys = group;
          }
          addRel({ name: d.name, arity: d.cols.length, cols: d.cols, kind: "base", loc: d.loc, ...(d.owner ? { owner: d.owner } : {}), ...(d.types ? { types: d.types } : {}), ...(keys ? { keys } : {}), ...(d.lattice ? { lattice: d.lattice } : {}) });
          break;
        }
      }
    });
  }

  // interfaces implemented
  for (const a of actors.values()) {
    attempt(() => {
      for (const i of a.implements) {
        const iface = interfaces.get(i);
        if (!iface) throw new FloorError(interp.unknown("interface", i, a.loc), a.loc);
        for (const m of iface.msgs) {
          const h = a.handlers.get(m.name);
          if (!h) throw new FloorError(`${a.name} says it implements ${i} but has no handler for ${m.name}(${m.params.join(", ")})`, a.loc);
          if (h.params.length !== m.params.length) {
            throw new FloorError(`${a.name}.${m.name} takes ${h.params.length} parameters but ${i} says ${m.params.length}`, h.loc);
          }
        }
      }
    });
  }

  // annotations: every type name must exist, with the right number of arguments
  for (const d of ast.decls) {
    if ((d.k === "type" || d.k === "actor" || d.k === "interface") && BUILTIN_TYPES.has(d.name)) {
      errors.push(new FloorError(`'${d.name}' is a built-in type; give your ${d.k === "type" ? "type" : d.k === "actor" ? "actor class" : "interface"} another name`, d.loc, "check"));
    }
  }
  const typeNames = new Set([...types.map((t) => t.name), ...ast.decls.flatMap((d) => (d.k === "actor" ? [d.name] : [])), ...interfaces.keys()]);
  const unknownTypes = new Set<string>(); // in what a second name stands for: said there, not at each use
  const checkType = (t: TypeExpr | null | undefined) => {
    if (!t) return;
    attempt(() => {
      switch (t.k) {
        case "tname": {
          const n = BUILTIN_TYPES.get(t.name);
          if (n === undefined && !typeNames.has(t.name)) {
            if (unknownTypes.has(t.name)) return;
            throw new FloorError(interp.unknown("type", t.name, t.loc, ". Types are Number, String, Bool, Any, Fn, Option(T), Result(T, E), [T], [T, U], {field: T}, and the names of your types, actor classes and interfaces."), t.loc);
          }
          if ((n ?? 0) !== t.args.length) {
            throw new FloorError(n ? `${t.name} needs ${n} type argument${n === 1 ? "" : "s"}, like ${t.name}(${n === 1 ? "Number" : "Number, String"})` : `'${t.name}' takes no type arguments`, t.loc);
          }
          break;
        }
        case "tlist": checkType(t.elem); break;
        case "tfixed": t.items.forEach(checkType); break;
        case "trec": t.fields.forEach((f) => checkType(f.ty)); break;
        case "tunion": t.alts.forEach(checkType); break;
      }
      if (t.k !== "tname") return;
      t.args.forEach(checkType);
    });
  };
  for (const [name, t] of interp.typeNames) {
    const lone = t.k === "tname" && !BUILTIN_TYPES.has(t.name) && !typeNames.has(t.name) && !interp.offer?.(t.name, t.loc.file) ? t.name : undefined;
    if (!lone) checkType(t);
    else if (!unknownTypes.has(lone)) errors.push(new FloorError(`Unknown type '${ownName(lone)}'. With one thing after it, '${ownName(name)}' is another name for a type there is. A type with one constructor is a record: record ${ownName(lone)}()`, t.loc, "check"));
    for (const n of namesIn(t)) if (!BUILTIN_TYPES.has(n) && !typeNames.has(n)) unknownTypes.add(n);
  }
  for (const d of ast.decls) {
    if (d.k === "type") d.ctors.forEach((c) => c.types?.forEach(checkType));
    if (d.k === "fn") { d.types?.forEach(checkType); checkType(d.ret); }
    if (d.k === "rel") d.types?.forEach(checkType);
    if (d.k === "interface") d.msgs.forEach((m) => m.types?.forEach(checkType));
    if (d.k === "actor") {
      d.types?.forEach(checkType);
      d.state.forEach((f) => checkType(f.ty));
      d.handlers.forEach((h) => h.types?.forEach(checkType));
    }
  }
  // a handler and the interface it implements must not disagree about a parameter's type
  for (const d of ast.decls) {
    if (d.k !== "actor" || !frontend) continue;
    for (const i of d.implements) {
      for (const m of interfaces.get(i)?.msgs ?? []) {
        const h = d.handlers.find((x) => x.name === m.name);
        const mt = (m as { types?: Annotations }).types;
        if (!h?.types || !mt) continue;
        h.types.forEach((t, j) => {
          const it = mt[j];
          if (t && it && frontend.printType(t) !== frontend.printType(it)) {
            errors.push(new FloorError(`${d.name}.${m.name} says ${h.params[j]} is ${frontend.printType(t)}, but ${i} says ${frontend.printType(it)}`, h.loc, "check"));
          }
        });
      }
    }
  }

  // ---- pass 2: infer relations from facts, rule heads and inserts ----
  const colsFrom = (atom: Atom) => atom.args.map((a, i) => (a.k === "var" ? a.name : `c${i + 1}`));
  const implicit = (atom: Atom, kind: "base" | "derived") => {
    if (interp.globals.has(atom.rel) && fns.includes(atom.rel)) {
      throw new FloorError(`'${atom.rel}' is a function, so it can't also be a relation`, atom.loc);
    }
    // a class has the tables and the fields it says, so this can't be a new one
    if (/^(.*\/)?[A-Z]\w*\./.test(atom.rel) && !rels.has(atom.rel)) throw new FloorError(interp.unknownRel(atom.rel, atom.loc), atom.loc);
    const there = rels.get(atom.rel);
    if (there && there.arity !== atom.args.length) throw new FloorError(wrongColumns(atom.rel, there.arity, atom.args), atom.loc);
    const info = addRel({ name: atom.rel, arity: atom.args.length, cols: colsFrom(atom), kind, loc: atom.loc });
    if (info.kind === "state") throw new FloorError(`'${atom.rel}' is actor state; only ${info.owner}'s handlers can change it (with ${q("assign")})`, atom.loc);
    if (info.kind === "kind") throw new FloorError(`'${atom.rel}' lists actors of that kind; it changes only when actors are spawned`, atom.loc);
    if (info.kind === "clock") throw new FloorError(`${q("now")} is the clock; it changes only when time advances`, atom.loc);
    if (info.kind === "event") throw new FloorError(`'${atom.rel}' is what happened; the runtime writes it down`, atom.loc);
    return info;
  };
  const walkStmts = (stmts: Stmt[], f: (s: Stmt) => void) => {
    for (const s of stmts) {
      f(s);
      if (s.k === "if") { walkStmts(s.then, f); if (s.else) walkStmts(s.else, f); }
      if (s.k === "for") walkStmts(s.block, f);
      if (s.k === "match") s.arms.forEach((a) => walkStmts(a.body, f));
    }
  };
  for (const d of ast.decls) {
    attempt(() => {
      if (d.k === "rule") {
        const info = implicit(d.head, "derived");
        if (info.owner) throw new FloorError(`'${ownName(info.name)}' belongs to ${ownName(info.owner)}, whose handlers write it, so no rule can add to it. Give the rule a relation of its own, which can read this one.`, d.head.loc);
        if (info.kind === "base") info.kind = "derived"; // declared with rel, computed by rules
      }
    });
  }
  for (const d of ast.decls) {
    attempt(() => {
      if (d.k === "fact") for (const a of d.atoms) baseOnly(implicit(a, "base"), a.loc, "fact");
      const stmtsOf = d.k === "actor" ? d.handlers.flatMap((h) => h.body) : d.k === "at" ? d.block : [];
      walkStmts(stmtsOf, (s) => {
        if (s.k !== "insert" && s.k !== "retract") return;
        const info = implicit(s.atom, "base");
        baseOnly(info, s.atom.loc, s.k);
        // What an actor changes is its own: its state and its tables. The rest it asks for, with a message.
        if (d.k !== "actor" || (info.owner === d.name && s.atom.args[0]?.k === "self")) return;
        const name = ownName(info.name);
        if (info.owner === d.name) throw new FloorError(`${name}(…) can be another ${ownName(d.name)}'s row, and an actor changes only its own. Inside ${ownName(d.name)} those are '${name.slice(name.indexOf(".") + 1)}(…)', without saying whose.`, s.atom.loc);
        if (info.owner) throw new FloorError(`'${name}' belongs to ${ownName(info.owner)}, and only it can change it. Send it a message.`, s.atom.loc);
        throw new FloorError(`'${name}' belongs to the world, and no actor can change that. If it is for ${ownName(d.name)} to change, declare it inside: ${q("rel").replaceAll("'", "")} ${name}(…). Otherwise send a message to the actor it belongs to.`, s.atom.loc);
      });
    });
  }
  for (const info of rels.values()) {
    if (info.lattice && info.kind !== "derived") {
      errors.push(new FloorError(`'${info.name}' keeps the ${info.lattice.fn === "min" ? "smallest" : "largest"} ${info.cols[info.lattice.col]}, so rules must compute it: add a rule with '${info.name}' as its head`, info.loc!, "check"));
    }
  }
  for (const [name, h] of temporal.hidden) {
    const info = rels.get(name);
    if (info) info.past = h;
  }
  for (const inst of generic.instances.values()) {
    const info = rels.get(inst.name);
    if (info) info.instance = inst;
  }
  function baseOnly(info: RelInfo, loc: Loc, what: string) {
    if (info.kind === "derived") {
      throw new FloorError(
        `'${info.name}' is computed by rules, so you can't ${what === "fact" ? "state facts about" : what} it directly. Use a separate base relation and a rule that reads it.`,
        loc,
      );
    }
  }

  // a table without `pub` is only for the actor it belongs to
  const secret = ast.decls.flatMap((d) => (d.k === "rel" && d.owner && !d.shown ? [d.name] : []));
  secret.forEach((n) => interp.hidden.set(n, "table"));
  if (secret.length) for (const d of ast.decls) for (const { rel, loc } of privateReads(d, interp.hidden)) errors.push(new FloorError(interp.unknownRel(rel), loc, "check"));

  // `prev rel(...)` reads a hidden input, %prev.rel, that the runtime sets each tick
  for (const d of ast.decls) {
    for (const it of findAll(d, (x) => ((x.k as string) === "atom" || (x.k as string) === "not") && !!(x as unknown as { prev?: true }).prev) as unknown as { atom: Atom; prev: true }[]) {
      attempt(() => {
        const info = rels.get(it.atom.rel);
        if (!info) throw new FloorError(interp.unknownRel(it.atom.rel, it.atom.loc), it.atom.loc);
        if (info.view || info.kind === "prev") throw new FloorError(`'${it.atom.rel}' can't be read with ${q("prev")}`, it.atom.loc);
        if (!rels.has(prevRel(info.name))) addRel({ name: prevRel(info.name), arity: info.arity, cols: info.cols, kind: "prev", loc: it.atom.loc, of: info.name });
      });
    }
  }

  // lookups rel[k] need a relation with that many key columns
  for (const d of ast.decls) {
    for (const e of findAll(d, (x) => x.k === "lookup") as Extract<Expr, { k: "lookup" }>[]) {
      attempt(() => {
        const info = interp.catalog.get(e.rel);
        if (!info && interp.hidden.has(e.rel)) throw new FloorError(interp.unknownRel(e.rel), e.loc);
        if (!info) throw new FloorError(`'${e.rel}[…]' looks up a row by its key, but there is no relation '${e.rel}'. For the n-th element of a list, use nth(list, n).`, e.loc);
const { name, less } = asNamed(e.rel, e.keys);
                if (!info?.keys) throw new FloorError(`'${name}' has no key columns, so it can't be looked up with ${name}[…]. Mark its key columns with ${q("key")}, like ${name}(${info?.cols[less] ?? "id"} ${frontend ? frontend.word("key") : "key"}, …)`, e.loc);
        if (info.keys.length !== e.keys.length) {
          if (info.kind === "computed") throw new FloorError(`'${e.rel}' computes a result from ${info.keys.length} inputs, but this lookup supplies ${e.keys.length}`, e.loc);
          throw new FloorError(`'${name}' is keyed by ${info.keys.slice(less).map((i) => info.cols[i]).join(" and ")}, so ${name}[…] needs ${info.keys.length - less} value${info.keys.length - less === 1 ? "" : "s"}`, e.loc);
        }
      });
    }
  }

  // ---- pass 3: effects ----
  // One table says what each context may do (semantics/effects.ts): functions are
  // pure unless they declare otherwise, rules only read, reactions only request, and
  // only handlers change state. A declaration with an effect error is skipped below.
  const effectBad = new Set<Decl>();
  const effects = checkEffects(ast.decls, interp, frontend, (e, d) => {
    e.phase = "check";
    errors.push(e);
    effectBad.add(d);
  });
  for (const [name, effs] of effects.fnEffects) {
    const f = interp.globals.get(name);
    if (effs.length && f instanceof Closure) f.open = true; // reads facts or the clock (of whoever calls it)
  }
  interp.fnReads = effects.fnReads;

  // what a rule made for a past-time operator says, in explanations
  const generatedSrc = (g: { rel: string; step: "start" | "carry" }) => {
    const h = temporal.hidden.get(g.rel)!;
    return `${pastLabel({ frontend }, h)}: ${g.step === "start" ? "it holds now" : "it held at an earlier tick"}`;
  };

  // names that nothing defines, in what isn't a rule's own query (semantics/names.ts)
  const names = new Names(interp, (e) => { e.phase = "check"; errors.push(e); });

  // ---- pass 4: rules ----
  const rules: RuleInfo[] = [];
  const ruleDecls = ast.decls.filter((d): d is Extract<Decl, { k: "rule" }> => d.k === "rule" && !effectBad.has(d) && rels.get(d.head.rel)?.kind === "derived");
  // `show` takes a query, or a value. A value that reads facts or the clock is shown as a query is: `value = total()`.
  const values = new Map<Decl, Expr>();
  if (ast.decls.some((d) => d.k === "show")) ast = { ...ast, decls: ast.decls.map((d) => {
    if (d.k !== "show" || effectBad.has(d)) return d;
    const loc = d.loc, ground = (e: Expr) => ![...refs(e)].some((n) => !interp.globals.has(n));
    // `1 + 1 = 2`, `2 in [1, 2]` and `0 < 1 < 2` bind nothing, so they are true or false
    const conditions = d.body.map((x): Expr | null => {
      let it: BodyItem;
      try { it = interp.normalize(x); } catch { return null; /* reported with the query */ }
      if (it.k === "guard") return d.body.length === 1 || ground(it.e) ? it.e : null;
      if ((it.k !== "bind" && it.k !== "in") || !ground(it.pat) || !ground(it.e)) return null;
      return it.k === "in" ? { k: "call", fn: { k: "var", name: IN, loc: it.loc }, args: [it.pat, it.e], loc: it.loc } : { k: "binary", op: "==", l: it.pat, r: it.e, loc: it.loc };
    });
    if (!conditions.length || !conditions.every((e) => e !== null)) return d;
    const it = { e: conditions.reduce((l, r) => ({ k: "binary", op: "and", l, r, loc })) };
    if (!effects.rows.some((r) => r.context === "show" && r.loc === d.loc && r.effects.length)) { values.set(d, it.e); return d; }
    const out: Decl = { ...d, body: [{ k: "bind", pat: { k: "var", name: "value", loc: d.loc }, e: it.e, loc: d.loc }] };
    written.set(out, written.get(d) ?? d);
    return out;
  }) };
  interp.demand = findDemand(interp, ruleDecls, ast.decls.flatMap((d) => (d.k === "check" || d.k === "when" || (d.k === "show" && !values.has(d)) ? [d.body] : [])), rels, opts.most);
  const analyse = (d: Extract<Decl, { k: "rule" }>) => {
      const norm = d.body.map((it) => interp.normalize(it));
      const posAtoms: { index: number; rel: string }[] = [];
      const nonPos = new Set<string>();
      const exprReads = new Set<string>();
      const formulaReads = new Set<string>();
      const vars = boundBy(norm);
      norm.forEach((it, index) => {
        if (it.k === "atom") posAtoms.push({ index, rel: it.atom.rel });
        else if (it.k === "not") nonPos.add(it.atom.rel);
        const exprs = it.k === "atom" ? it.atom.args : it.k === "not" ? it.atom.args : it.k === "guard" ? [it.e] : it.k === "forall" ? [] : [it.pat, it.e];
        for (const e of exprs) {
          exprRelations(e, interp.isRel, exprReads, interp.fnReads, vars);
          // `forall` and `not (...)` compile to a guard `%empty(...)`: say so if one is in a cycle
          if (it.k === "guard" && (isEmptyCall(e) || (e.k === "unary" && e.op === "not" && isEmptyCall(e.e)))) {
            exprRelations(e, interp.isRel, formulaReads, interp.fnReads, vars);
          }
        }
      });
      for (const h of d.head.args) exprRelations(h, interp.isRel, exprReads, interp.fnReads, vars);
      exprReads.forEach((r) => nonPos.add(r));
      return { posAtoms, nonPos, exprReads, formulaReads };
  };
  /** What the engine runs for a rule, given its plan as it is written. */
  const linkRule = (d: Extract<Decl, { k: "rule" }>, asWritten: Plan, interp: Interp) => {
      const run = interp.demand!.rule(d);
      const plan = run === d ? asWritten : { ...interp.plan(run.body, new Set(), undefined, run.head.args), locals: asWritten.locals };
      const { posAtoms, nonPos, exprReads, formulaReads } = analyse(run);
      const deltaPlans = new Map<number, Plan>();
      for (const { index } of posAtoms) deltaPlans.set(index, interp.plan(run.body, new Set(), index, run.head.args));
      return { decl: run, head: run.head, plan, ...(run === d ? {} : { written: { plan: asWritten, ...analyse(d) } }), deltaPlans, posAtoms, nonPos, exprReads, formulaReads };
  };
  const compiled: { d: Extract<Decl, { k: "rule" }>; plan: Plan }[] = []; // for each rule, what it was made from
  const compileRule = (d: Extract<Decl, { k: "rule" }>) => {
      const asWritten = interp.plan(d.body, new Set(), undefined, d.head.args);
      const linked = linkRule(d, asWritten, interp);
      for (const h of d.head.args) {
        if (findExpr(h, (e) => e.k === "wild", true)) throw new FloorError(`${q("wild")} can't be used in a rule head: every column needs a value`, h.loc);
      }
      const gen = temporal.generated.get(d);
      const lib = libraryOf.get(written.get(d) ?? d);
      names.inside(d.body, asWritten.locals, d.head.args);
      compiled.push({ d, plan: asWritten });
      rules.push({ id: rules.length, ...linked, src: gen ? generatedSrc(gen) : header(d), ...(lib ? { library: libraryRule(lib, frontend) } : {}) });
  };
  // a rule written for an instance says which one, and where it was asked for
  const instanceOf = new Map([...generic.origin].map(([rule, inst]) => [generic.written.get(rule) ?? rule, inst]));
  const libraryOf = new Map([...generic.library].map(([rule, lib]) => [generic.written.get(rule) ?? rule, lib]));
  const inInstance = (d: Decl, f: () => void) => () => {
    const inst = instanceOf.get(written.get(d) ?? d);
    try { f(); } catch (e) {
      if (inst && e instanceof FloorError) {
        // a function given as a relation can test a value, not list them
        const fn = inst.args.find((a) => fns.includes(a));
        if (fn && /never bound|Unknown name/.test(e.message) && !e.message.includes(`'${fn}' is a function`)) e.message += ` '${fn}' is a function: it can test a value it is given, but not list the values it holds.`;
        e.message += ` (in ${inst.library ? "the library's " : ""}${inst.of}(${inst.shown.join(", ")}), used on ${lineOf(inst.loc)})`;
      }
      throw e;
    }
  };
  for (const d of ast.decls) {
    if (d.k !== "rule" || effectBad.has(d)) continue;
    attempt(inInstance(d, () => {
      if (rels.get(d.head.rel)?.kind !== "derived") return;
      compileRule(d);
    }));
  }

  // ---- pass 6: facts ----
  const facts: { rel: string; tuple: Value[]; loc: Loc }[] = [];
  type ByKey = Map<string, { tuple: Value[]; loc: Loc }>; // keyed relations: rel and key -> its fact
  const byKey: ByKey = new Map();
  /** Whether a fact is one more. Throws if another has its key. */
  const admit = (a: (typeof facts)[number], byKey: ByKey): boolean => {
    const keys = rels.get(a.rel)!.keys;
    if (!keys) return true;
    const k = a.rel + "\u0001" + keys.map((i) => key(a.tuple[i])).join("\u0001");
    const other = byKey.get(k);
    if (other) {
      if (tupleKey(other.tuple) === tupleKey(a.tuple)) return false; // the same row twice: a set holds it once
      throw new FloorError(`'${a.rel}' has one row per ${keys.map((i) => rels.get(a.rel)!.cols[i]).join(" and ")}, but this fact repeats the key of the fact on ${lineOf(other.loc)}`, a.loc);
    }
    byKey.set(k, a);
    return true;
  };
  const inCases: Atom[] = []; // facts whose values depend on the case
  const rowOf = (a: Atom) => a.args.map((x) => {
    const v = interp.eval(x, globalEnv, {});
    interp.storable([v], x.loc);
    return v;
  });
  for (const d of ast.decls) {
    if (d.k !== "fact" || effectBad.has(d)) continue;
    for (const a of d.atoms) {
      attempt(() => {
        if (rels.get(a.rel)?.kind !== "base") return;
        const wild = a.args.find((x) => x.k === "wild");
        if (wild) throw new FloorError(`Facts can't contain ${q("wild")}: every column needs a value`, wild.loc);
        if (opts.inTest && isCase(a, opts.inTest.uses)) { inCases.push(a); return; }
        const tuple = rowOf(a);
        if (opts.inTest?.without(a.rel, tuple, a.loc)) return;
        const f = { rel: a.rel, tuple, loc: a.loc };
        // whether two facts clash depends on the case, if there are any
        if (opts.inTest?.uses.length || admit(f, byKey)) facts.push(f);
      });
    }
  }

  // ---- tests: their queries must make sense ----
  for (const d of ast.decls) {
    if (d.k !== "test") continue;
    for (const it of d.items) {
      // one that asks about other worlds is planned with theirs, at the end
      if (it.k === "expect" && !asksOf(it.body).length) attempt(() => { if (timed(it.body)) planMoments(it.body, new Set(it.known), interp); else interp.plan(it.body as BodyItem[], new Set(it.known)); });
    }
  }
  // `without` must leave something out
  const atTicks = new Set(ast.decls.flatMap((d) => (d.k === "at" ? [d.tick] : [])));
  /** The program's facts that match a pattern. */
  const matching = (a: Atom): string[] => {
    const written = resolveAliases(lowerInput([{ k: "atom" as const, atom: a, loc: a.loc }], interp.constants, interp.events), interp.aliases);
    const { atom } = nameInput(written, interp.functions, () => true)[0];
    const info = rels.get(atom.rel);
    if (!info) throw new FloorError(interp.unknownRel(atom.rel), a.loc);
    if (info.arity !== atom.args.length) throw new FloorError(wrongColumns(atom.rel, info.arity, atom.args), a.loc);
    return facts.filter((f) => {
      if (f.rel !== atom.rel || opts.inTest?.own(f.loc)) return false;
      const row = new TupleSet(info.arity);
      row.add(f.tuple);
      return interp.solutions([{ k: "atom", atom, loc: a.loc }], globalEnv, { db: { get: () => row } }).length > 0;
    }).map((f) => rowKey(f.rel, f.tuple));
  };
  const rowKey = (rel: string, row: Value[]) => `${rel}\u0001${tupleKey(row)}`;
  const dropped = new Map<Atom, string[]>();
  for (const it of new Set(worlds.flatMap((w) => w.without))) {
    if (!it.facts) attempt(() => { if (!atTicks.has(it.tick!)) throw new FloorError(it.sceneName !== undefined ? `The program has no 'at' block called "${it.sceneName}" to leave out` : `There is no 'at ${it.tick}' block to leave out`, it.loc); });
    for (const a of it.facts ?? []) attempt(() => {
      const found = matching(a);
      if (!found.length) throw new FloorError(`The program has no fact like this one to leave out${rels.get(a.rel)?.kind === "derived" ? `: '${a.rel}' comes from rules` : ""}`, a.loc);
      dropped.set(a, found);
    });
  }
  if (!opts.inTest) {
    const names = new Map<string, Loc>();
    for (const d of ast.decls) {
      if (d.k !== "test") continue;
      const other = names.get(d.name);
      attempt(() => { if (other) throw new FloorError(`There are two tests called "${d.name}" (the other is on ${lineOf(other)})`, d.loc); });
      names.set(d.name, d.loc);
    }
  }

  // ---- pass 7: checks, whens, watches ----
  // Each query becomes a hidden derived relation, its view, which the engine keeps up
  // to date like any rule: a check's violations, a reaction's or a watch's answers. A
  // `when` then fires on the rows its view gained. Queries that use the clock as an
  // expression (`now`, or a function that reads it) can't be rules, so they are evaluated
  // each tick instead.
  const clocks = new Set(ast.decls.flatMap((d) => (d.k === "fn" && d.effects?.includes("time") ? [d.name] : [])));
  const makeView = (of: "check" | "when" | "show", id: number, body: BodyItem[], plan: Plan, loc: Loc): string | undefined => {
    if (readsClock(body, clocks)) return undefined;
    const name = `%${of}${id + 1}`;
    addRel({ name, arity: plan.locals.length, cols: [...plan.locals], kind: "derived", loc, view: { of, id } });
    compileRule({ k: "rule", head: { rel: name, args: plan.locals.map((n) => ({ k: "var", name: n, loc })), loc }, body, loc });
    return name;
  };
  const checks: CheckInfo[] = [];
  const whens: WhenInfo[] = [];
  const watches: WatchInfo[] = [];
  for (const d of ast.decls) {
    attempt(() => {
      if (d.k === "check") {
        const plan = interp.plan(d.body, new Set());
        const known = new Set(plan.locals);
        for (const n of refs(d.message)) {
          if (!known.has(n) && !interp.globals.has(n)) {
            throw new FloorError(`The message uses '${n}', but the query never binds it`, d.message.loc);
          }
        }
        const id = checks.length;
        checks.push({ level: d.level, message: d.message, text: frontend ? frontend.printExpr(d.message) : "", body: d.body, loc: d.loc, plan, id, view: makeView("check", id, d.body, plan, d.loc) });
      }
      if (d.k === "when") {
        const plan = interp.plan(d.body, new Set());
        checkStmts(d.block, { where: "when", vars: new Set(plan.locals) });
        names.stmts(d.block, new Set(plan.locals));
        const id = whens.length;
        whens.push({ id, body: d.body, plan, block: d.block, loc: d.loc, src: header(d), view: makeView("when", id, d.body, plan, d.loc) });
      }
      if (d.k === "show" && !values.has(d)) {
        const id = watches.length;
        const plan = interp.plan(d.body, new Set());
        watches.push({ id, body: d.body, plan, src: frontend ? frontend.printQuery((written.get(d) as typeof d | undefined ?? d).body) : "", loc: d.loc, view: makeView("show", id, d.body, plan, d.loc) });
      }
    });
  }

  // ---- pass 5 (after the views exist): stratification ----
  const strata: Stratum[] = [];
  const strataOf = (rules: RuleInfo[], interp: Interp) => stratify(rels, rules).map((s) => (s.rels.some((r) => interp.demand!.has(r)) ? { ...s, onDemand: true } : s));
  attempt(() => strata.push(...strataOf(rules, interp)));

  // ---- pass 8: statements in actors and at-blocks; spawns ----
  type SCtx = { where: "actor" | "at" | "when"; cls?: ActorClass; vars: Set<string> };
  function checkStmts(stmts: Stmt[], c: SCtx) {
    const vars = new Set(c.vars);
    for (const s of stmts) {
      switch (s.k) {
        case "assign": {
          if (c.where !== "actor") break; // an effect error: only handlers have state
          const field = c.cls!.state.find((f) => f.name === s.name);
          if (!field) {
            if (c.cls!.params.includes(s.name)) throw new FloorError(`'${s.name}' is a constructor parameter of ${c.cls!.name} and can't change. Make it a 'state' field instead.`, s.loc);
            throw new FloorError(`${c.cls!.name} has no state field '${s.name}'`, s.loc);
          }
          break;
        }
        case "insert": case "retract":
          if (s.k === "insert") s.atom.args.forEach((a) => { if (a.k === "wild") throw new FloorError(`An insert needs a value for every column; ${q("wild")} is only allowed when retracting`, a.loc); });
          break;
        case "spawn": {
          const cls = actors.get(s.cls);
          if (!cls) throw new FloorError(interp.unknown("actor class", s.cls, s.loc), s.loc);
          if (cls.params.length !== s.args.length) throw new FloorError(`${s.cls} takes ${cls.params.length} arguments but got ${s.args.length}`, s.loc);
          vars.add(s.name);
          break;
        }
        case "let": patVars(s.pat, vars); break;
        case "send": break;
        case "if": checkStmts(s.then, { ...c, vars }); if (s.else) checkStmts(s.else, { ...c, vars }); break;
        case "for": checkStmts(s.block, { ...c, vars: new Set([...vars, ...bodyVars(s.body)]) }); break;
        case "match": s.arms.forEach((a) => checkStmts(a.body, { ...c, vars: new Set([...vars, ...patVars(a.pat)]) })); break;
        case "emit": break;
      }
    }
  }
  for (const d of ast.decls) {
    attempt(() => {
      if (d.k === "actor") {
        const cls = actors.get(d.name)!;
        for (const h of d.handlers) checkStmts(h.body, { where: "actor", cls, vars: new Set([SENDER, ...h.params, ...d.params, ...d.state.map((s) => s.name)]) });
      }
      if (d.k === "at") checkStmts(d.block, { where: "at", vars: new Set() });
      if (d.k === "spawn") {
        const cls = actors.get(d.cls);
        if (!cls) throw new FloorError(interp.unknown("actor class", d.cls, d.loc), d.loc);
        if (cls.params.length !== d.args.length) throw new FloorError(`${d.cls} takes ${cls.params.length} arguments but got ${d.args.length}`, d.loc);
      }
    });
  }
  for (const d of ast.decls) if (!effectBad.has(d)) names.decl(d);
  const spawnNames = new Set<string>();
  for (const d of ast.decls) {
    if (d.k === "spawn") {
      attempt(() => {
        if (spawnNames.has(d.name)) throw new FloorError(`@${d.name} is spawned twice`, d.loc);
        spawnNames.add(d.name);
      });
    }
  }

  if (errors.length) {
    errors.sort((a, b) => byPlace(a.loc, b.loc));
    throw new CompileErrors(dedupe(errors));
  }

  // rules made for temporal operators are an implementation detail: list only what was written
  effects.rows = effects.rows.filter((r) => !r.label.startsWith("rule %"));
  // an instance's rules are its definition's, written once: one row for each, as written
  for (const r of effects.rows) {
    const inst = r.label.startsWith("rule ") ? generic.instances.get(r.label.slice(5)) : undefined;
    if (inst) r.label = `rule ${inst.of}`;
  }
  // a rule split at its `or` is still one rule: one row, with what either part does
  const byLoc = new Map<Loc, (typeof effects.rows)[number]>();
  effects.rows = effects.rows.filter((r) => {
    const first = r.label.startsWith("rule ") ? byLoc.get(r.loc) : undefined;
    if (!first) { byLoc.set(r.loc, r); return true; }
    first.effects = EFFECTS.filter((e) => first.effects.includes(e) || r.effects.includes(e));
    return false;
  });

  const byHead = new Map(ruleDecls.map((d) => [d.head.rel, d]));
  const allHints = (interp: Interp) => [
    ...generic.shadowed.map((x) => new FloorError(
      `'${x.name}' is also the name of a library definition, ${x.name}(${x.lib.head.args.map((a) => (a.k === "var" ? a.name : "…")).join(", ")}). ` +
        `Here '${x.name}' means this program's own; rename it to use the library's.`, x.loc, "check")),
    ...comprehensionHints(source, frontend),
    ...interp.demand!.names().map((rel) => new FloorError(
      `'${rels.get(rel)!.instance ? relLabel({ rels, generics: generic } as unknown as CompiledProgram, rel) : rel}' has too many facts to list (more than ${(opts.most ?? MAX_FACTS).toLocaleString("en-US")}), so they are worked out where they are used, together with the conditions there.`, byHead.get(rel)!.head.loc, "check")),
  ].sort((a, b) => byPlace(a.loc, b.loc));
  const unlist = (prog: CompiledProgram, rel: string): CompiledProgram => {
    const interp = prog.interp.variant(prog.interp.demand!.with([rel]));
    const rules = prog.rules.map((r, i) => {
      const { id, src, library } = r, { d, plan } = compiled[i];
      return { id, ...linkRule(d, plan, interp), src, ...(library ? { library } : {}) };
    });
    const next: CompiledProgram = { ...prog, interp, rules, strata: strataOf(rules, interp), hints: allHints(interp), unlist: (rel) => unlist(next, rel) };
    return next;
  };
  const compiledWorlds = new Map<string, CompiledProgram>();
  const world = (w: World): CompiledProgram => {
    if (plain(w)) return prog;
    const id = worldKey(w);
    let p = compiledWorlds.get(id);
    if (!p) {
      // tests that leave out the same see the same world
      const same = worlds.filter((x) => worldKey(x) === id);
      const [{ test, given, uses, without: out }] = same;
      const some = out.flatMap((x) => x.facts ?? []);
      const left = new Set(some.flatMap((a) => (isCase(a, uses) ? [] : dropped.get(a) ?? [])));
      // a fact the test adds stays, also if the program has the same one
      const own = (loc: Loc) => loc.file === test.loc.file && given.some((d) => loc.offset >= d.loc.offset && loc.offset < d.loc.end);
      const without = (rel: string, row: Value[], loc: Loc) => left.has(rowKey(rel, row)) && !own(loc);
      p = compileProgram(inWorld(source, same), frontend, { ...opts, inTest: { without, own, uses, cases: some.filter((a) => isCase(a, uses)) } });
      if (prog.steps !== undefined) p.steps = prog.steps;
      compiledWorlds.set(id, p);
    }
    return p;
  };
  const prog: CompiledProgram = {
    ast, source, shown: formulas.shown, frontend, interp, catalog: interp.catalog, logs: events.received, ...(opts.offers ? { offers: opts.offers } : {}), rels, strata, rules, facts, actors, interfaces,
    spawns: ast.decls.filter((d): d is Extract<Decl, { k: "spawn" }> => d.k === "spawn"),
    ats: ast.decls.filter((d): d is Extract<Decl, { k: "at" }> => d.k === "at").sort((a, b) => a.tick - b.tick),
    whens, checks, watches,
    shows: [...values].map(([d, e]) => ({ e, loc: d.loc })),
    tests: ast.decls.filter((d): d is Extract<Decl, { k: "test" }> => d.k === "test"),
    fns, types,
    pubs: new Set(source.decls.flatMap((d) => (d.pub && "name" in d ? [d.name] : []))),
    typing: { rels: new Map(), fields: new Map(), fns: new Map(), ctorOwner: new Map(), emits: new Map(), ctors: new Map() },
    warnings: [],
    hints: allHints(interp),
    world,
    asking: (question) => {
      const p = compileProgram(withQuestion(source, question, interp), frontend, opts);
      if (prog.steps !== undefined) p.steps = prog.steps;
      return p;
    },
    unlist: (rel) => unlist(prog, rel),
    effects,
    generics: { generics: generic.generics, instances: generic.instances },
    ...(opts.library ? { library: opts.library } : {}),
    ...(opts.builtins ? { builtins: opts.builtins } : {}),
  };

  if (opts.inTest?.uses.length) {
    const { uses, cases, own } = opts.inTest;
    const holes = uses.map((n) => interp.globals.get(`%${n}`) as Closure);
    prog.cases = (values) => {
      holes.forEach((f, i) => { f.constant = { value: interp.adopt(values[i]) }; });
      interp.allow();
      const left = new Set(cases.flatMap(matching)), byKey: ByKey = new Map();
      const all = [...facts.filter((f) => own(f.loc) || !left.has(rowKey(f.rel, f.tuple))), ...inCases.map((a) => ({ rel: a.rel, tuple: rowOf(a), loc: a.loc }))];
      return { ...prog, facts: all.filter((f) => admit(f, byKey)) };
    };
  }

  // ---- pass 9: types (reports only errors that will certainly happen) ----
  const typed = inferTypes(prog);
  if (typed.errors.length) throw new CompileErrors(dedupe(typed.errors.map((e) => inDefinition(e, generic))));
  prog.typing = typed.info;
  const declaredColumns = relationArgTypes(prog, generic);
  if (declaredColumns.length) throw new CompileErrors(declaredColumns);
  if (opts.offers) {
    const wrong = checkOffers(source.decls, opts.offers, !!opts.listed);
    if (wrong.length) throw new CompileErrors(wrong);
  }
  // what tests add has to make sense too, each in its own world
  const seen = new Set<string>(), inTests: FloorError[] = [], problems: FloorError[] = [];
  for (const w of worlds) {
    if ((!w.given.length && !w.asks) || seen.has(worldKey(w))) continue;
    seen.add(worldKey(w));
    const inside = (e: FloorError) => !!e.loc && e.loc.file === w.test.loc.file && e.loc.offset >= w.test.loc.offset && e.loc.offset < w.test.loc.end;
    try { inTests.push(...world(w).warnings.filter(inside)); } catch (e) {
      if (!(e instanceof CompileErrors)) throw e;
      problems.push(...e.errors.map((x) => (inside(x) ? x : new FloorError(`With what ${w.test.outside ? "the question" : "this test"} adds, the program doesn't compile: ${x.message}${x.loc ? ` (on ${lineOf(x.loc)})` : ""}`, w.test.loc, x.phase))));
    }
  }
  if (!problems.length) for (const w of worlds) {
    // a fact that neither the program nor the query knows of would change nothing: more likely, its name is misspelled
    const read = namesOutsideFacts(w.test);
    for (const a of new Set(w.given.flatMap((d) => (d.k === "fact" ? d.atoms : [])))) {
      if (!rels.has(a.rel) && !interp.aliases.has(a.rel) && !read.has(a.rel)) problems.push(new FloorError(`${interp.unknownRel(a.rel).replace(/ Declare it with .*$/, "")} Nothing reads '${a.rel}', so this fact would change nothing`, a.loc, "check"));
    }
  }
  if (problems.length) throw new CompileErrors(dedupe(problems.map((e) => {
    // a name that would have to be the query's
    const one = e.loc && worlds.some((w) => [w.asks, w.written[0]?.body[0]].some((x) => x?.k === "given" && x.setup.some((s) => e.loc!.offset >= s.loc.offset && e.loc!.offset < s.loc.end)));
    return one && /^Unknown name '\w+'$/.test(e.message) ? new FloorError(`${e.message}. In the setup of another world, a name needs a value from the rest of the query, like ${/'(\w+)'/.exec(e.message)![1]} in [1, 2, 3]`, e.loc, "check") : e;
  })));
  const timelines = timelinesOf(prog);
  for (const w of worlds) for (const it of w.expects) {
    if (!asksOf(it.body).length) continue;
    try { planMoments(compiledExpect(world(w), it).body, new Set(it.known), world(w).interp, timelines); } catch (e) { if (!(e instanceof FloorError)) throw e; problems.push(e); }
  }
  if (problems.length) throw new CompileErrors(dedupe(problems));
  prog.warnings = [...typed.warnings, ...inTests].sort((a, b) => byPlace(a.loc, b.loc));
  return prog;
}

/** A library rule as people read it, without a keyword: `closure(r, x, z) if closure(r, x, y), r(y, z)`. */
function libraryRule(lib: Extract<Decl, { k: "rule" }>, fe: Frontend | null): string {
  if (!fe) return lib.head.rel;
  const text = fe.printHeader({ ...lib, types: undefined } as Decl);
  const kw = `${fe.word("rule")} `;
  return text.startsWith(kw) ? text.slice(kw.length) : text;
}

/**
 * `edge: Relation(String, String)`: each relation given there must have columns of those
 * types, as far as types are known. Checked once the given relation's columns are inferred.
 */
function relationArgTypes(prog: CompiledProgram, g: Generics): FloorError[] {
  const out: FloorError[] = [];
  const show = (t: Ty) => printType(t, prog.typing.ctorOwner);
  for (const inst of g.instances.values()) {
    const def = g.generics.get(inst.of);
    def?.declared.forEach((cols, j) => {
      if (!cols?.length) return;
      const have = columnTys(prog, inst.args[j]);
      if (have.length !== cols.length) return;
      cols.forEach((t, k) => {
        const want = declaredTy(prog, t);
        if (within(have[k], want)) return;
        const never = !have[k].any && isEmpty(meet(have[k], want));
        out.push(new FloorError(`${inst.of}(…) declares '${def.names[j]}' as Relation(${cols.map((c) => show(declaredTy(prog, c))).join(", ")}), but the ${ordinalWord(k)} column of '${inst.shown[j]}' ${have[k].any ? "could be anything" : `${never ? "is" : "could be"} ${show(have[k])}`}`, inst.loc, "check"));
      });
    });
  }
  return out;
}

const ordinalWord = (i: number) => ["first", "second", "third", "fourth", "fifth", "sixth"][i] ?? `${i + 1}th`;

/**
 * An error inside a definition with relation parameters names the uses it could come
 * from: the definition is only checked as each use made it.
 */
function inDefinition(e: FloorError, g: { generics: Map<string, Generic>; instances: Map<string, Instance> }): FloorError {
  const at = e.loc;
  if (!at || USED_ON.test(e.message)) return e;
  // a library definition's rules have places in the library's text: its errors are placed where it is used
  const def = [...g.generics.values()].find((d) => !d.library && d.rules.some((r) => r.loc.file === at.file && r.loc.offset <= at.offset && at.offset < r.loc.end));
  if (!def) return e;
  const uses = [...g.instances.values()].filter((i) => i.of === def.name);
  if (uses.length === 1) e.message += ` (in ${def.name}(${uses[0].shown.join(", ")}), used on ${lineOf(uses[0].loc)})`;
  else if (uses.length) e.message += ` (in ${def.name}, as one of ${uses.map((i) => `${def.name}(${i.shown.join(", ")}) on ${lineOf(i.loc)}`).join(", ")})`;
  return e;
}

/** What `inDefinition` and the rules of an instance add to a message. */
const USED_ON = / \(in [^)]*\), used on line \d+(?: of [^)]*)?\)$/;

/** One error per message and place: a definition used twice can fail the same way twice. */
function dedupe(errors: FloorError[]): FloorError[] {
  const seen = new Set<string>();
  return errors.filter((e) => {
    const k = `${e.loc?.file ?? ""}\u0001${e.loc?.offset ?? -1}\u0001${e.message.replace(USED_ON, "")}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Whether a query uses `now` as an expression, itself or through one of `clocks`, the functions that say they do. */
function readsClock(x: unknown, clocks: ReadonlySet<string>): boolean {
  if (!x || typeof x !== "object") return false;
  if (Array.isArray(x)) return x.some((y) => readsClock(y, clocks));
  const o = x as { k?: string; name?: string; rel?: string };
  return o.k === "now" || (o.k === "var" && clocks.has(o.name!)) || clocks.has(o.rel ?? "") ||
    Object.entries(x).some(([k, y]) => k !== "loc" && readsClock(y, clocks));
}

function bodyVars(body: BodyItem[]): Set<string> {
  const out = new Set<string>();
  for (const it of body) {
    if (it.k === "atom") it.atom.args.forEach((a) => isPattern(a) && patVars(a, out));
    if (it.k === "bind" || it.k === "in") patVars(it.pat, out);
  }
  return out;
}

/** Every expression node anywhere inside a declaration that satisfies pred. */
function findAll(root: unknown, pred: (e: Expr) => boolean): Expr[] {
  const out: Expr[] = [];
  const visit = (x: unknown) => {
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) { x.forEach(visit); return; }
    const o = x as Record<string, unknown>;
    if (typeof o.k === "string" && "loc" in o && pred(o as unknown as Expr)) out.push(o as unknown as Expr);
    for (const [k, v] of Object.entries(o)) if (k !== "loc" && k !== "c") visit(v);
  };
  visit(root);
  return out;
}

/** The first expression in e that pred accepts; with skipComps, not looking inside comprehensions. */
export function findExpr(e: Expr, pred: (e: Expr) => boolean, skipComps = false): Expr | null {
  if (pred(e)) return e;
  if (skipComps && e.k === "comp") return null;
  let found: Expr | null = null;
  const visit = (x: unknown) => {
    if (found || !x || typeof x !== "object") return;
    if (Array.isArray(x)) { x.forEach(visit); return; }
    const o = x as Record<string, unknown>;
    if (typeof o.k === "string" && "loc" in o && o.k !== "atom" && o.k !== "not" && o.k !== "bind" && o.k !== "in" && o.k !== "guard") {
      found = findExpr(o as unknown as Expr, pred, skipComps);
      return;
    }
    for (const [k, v] of Object.entries(o)) if (k !== "loc") visit(v);
  };
  for (const [k, v] of Object.entries(e)) if (k !== "loc") visit(v);
  return found;
}

/** Tarjan's SCC over derived relations, ordered so dependencies come first. */
function stratify(rels: Map<string, RelInfo>, rules: RuleInfo[]): Stratum[] {
  const derived = [...rels.values()].filter((r) => r.kind === "derived").map((r) => r.name);
  const edges = new Map<string, { to: string; neg: boolean; expr: boolean; rule: RuleInfo }[]>();
  for (const r of derived) edges.set(r, []);
  for (const rule of rules) {
    const h = rule.head.rel;
    for (const { rel } of [...rule.posAtoms, ...(rule.written?.posAtoms ?? [])]) if (edges.has(rel)) edges.get(h)!.push({ to: rel, neg: false, expr: false, rule });
    for (const rel of rule.nonPos) if (edges.has(rel)) edges.get(h)!.push({ to: rel, neg: true, expr: rule.exprReads.has(rel), rule });
  }
  let index = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const sccs: string[][] = [];
  const strong = (v: string) => {
    idx.set(v, index); low.set(v, index); index++;
    stack.push(v); onStack.add(v);
    for (const { to } of edges.get(v)!) {
      if (!idx.has(to)) { strong(to); low.set(v, Math.min(low.get(v)!, low.get(to)!)); }
      else if (onStack.has(to)) low.set(v, Math.min(low.get(v)!, idx.get(to)!));
    }
    if (low.get(v) === idx.get(v)) {
      const scc: string[] = [];
      let w: string;
      do { w = stack.pop()!; onStack.delete(w); scc.push(w); } while (w !== v);
      sccs.push(scc.sort());
    }
  };
  for (const v of derived) if (!idx.has(v)) strong(v);

  const threeValued = new Set<string>(); // relations whose facts may be undefined
  return sccs.map((scc, i) => {
    const members = new Set(scc);
    let wellFounded = false;
    for (const v of scc) {
      for (const e of edges.get(v)!) {
        if (!e.neg || !members.has(e.to)) continue;
        if (e.expr && e.rule.formulaReads.has(e.to)) {
          // Inline, the double negation of `forall` would read as positive, and a positive
          // loop is false; through a relation of its own it is a negative loop, and undefined,
          // which is what the Lloyd–Topor transformation and the well-founded semantics give.
          throw new FloorError(
            `Rule for '${v}' uses '${e.to}' inside 'forall' or 'not (...)', but '${e.to}' depends on '${v}'. ` +
              `Through a cycle, give the formula a relation of its own and use a plain 'not': ` +
              `for 'forall q { r }', write 'rule counterexample(...) if q, not r' and 'not counterexample(...)'.`,
            e.rule.decl.loc,
          );
        }
        if (e.expr) {
          throw new FloorError(
            `Rule for '${v}' uses '${e.to}' inside an aggregate, a lookup or a function, but '${e.to}' depends on '${v}'. ` +
              `This cycle has no stable answer; restructure so aggregation only looks at relations that don't depend on the result. ` +
              `(A plain 'not ${e.to}(...)' through a cycle is allowed: its answers can be true, false or undefined.)`,
            e.rule.decl.loc,
          );
        }
        wellFounded = true;
      }
    }
    if (wellFounded) {
      const lat = scc.find((r) => rels.get(r)!.lattice);
      if (lat) {
        throw new FloorError(`'${lat}' has a ${rels.get(lat)!.lattice!.fn} column and depends on itself through 'not'. A min or max column can't be combined with negation through a cycle.`, rels.get(lat)!.loc);
      }
    }
    const lattice = scc.filter((r) => rels.get(r)!.lattice);
    const plain = scc.filter((r) => !rels.get(r)!.lattice);
    if (lattice.length && plain.length) {
      throw new FloorError(
        `'${plain[0]}' and '${lattice[0]}' depend on each other, but '${lattice[0]}' replaces rows as its ${rels.get(lattice[0])!.lattice!.fn} column improves, ` +
          `and '${plain[0]}' would keep facts derived from rows that are gone. Give '${plain[0]}' a min or max column too, or break the cycle.`,
        rels.get(plain[0])!.loc,
      );
    }
    const srules = rules.filter((r) => members.has(r.head.rel));
    const inputs = new Set<string>();
    const nonPosInputs = new Set<string>();
    let recursive = false;
    for (const r of srules) {
      for (const { rel } of r.posAtoms) { inputs.add(rel); if (members.has(rel)) recursive = true; }
      for (const rel of r.nonPos) { inputs.add(rel); nonPosInputs.add(rel); }
    }
    const tv = wellFounded || [...inputs].some((r) => threeValued.has(r));
    if (tv) scc.forEach((r) => threeValued.add(r));
    return { index: i, rels: scc, rules: srules, inputs, nonPosInputs, recursive, ...(wellFounded ? { wellFounded } : {}), ...(tv ? { threeValued: tv } : {}) };
  });
}

export function describeValue(v: Value) { return show(v); }
