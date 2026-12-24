// The semantic model of a Floor program.
//
// This is what a program *means*, independent of how it is written. Every surface
// syntax (see src/lang/syntax/) parses into this model and prints from it, and the
// checker, interpreter, engine and runtime (src/lang/semantics/) only ever see this.
//
// Rules for what belongs here:
//   - Only distinctions that change meaning. Notation is desugared by the parser and
//     re-sugared by the printer: `x |> f(a)` is just f(x, a); `a <= b` is not (a > b);
//     `a != b` is not (a == b); keywords, operators and block delimiters don't exist.
//   - Spans (`loc`) and comments (`c`) are metadata: they never change meaning, and
//     model comparisons ignore them (see compare.ts).
//
// Each declaration belongs to one paradigm, which the playground colours accordingly:
//   functional: type, fn (and let, a constant), show
//   logic:      rel, alias, fact, rule, check (never/warn), watch
//   objects:    interface, actor, spawn
//   reactive:   when, at   (plus the tick-by-tick evaluation of everything above)
// `import` belongs to none: it names definitions in another file, and is gone once linked.

import type { Loc } from "./errors.ts";

export type { Loc };

/**
 * Comments and blank lines around a node. Comment text excludes its delimiters,
 * so it survives a change of comment style. `null` in a list is a blank line.
 */
export interface Trivia {
  /** Own-line comments (and blank lines) before the node. */
  before?: (string | null)[];
  /** A comment at the end of the node's last line. */
  after?: string;
  /** Own-line comments after the node, before the end of its enclosing block. */
  trailing?: (string | null)[];
}

// ---------- expressions ----------

/** Binary operators of the core. `!=`, `<=`, `>=` and `|>` are notation for these. */
export type BinOp = "or" | "and" | "==" | "<" | ">" | "++" | "+" | "-" | "*" | "/" | "%";

export interface Arm<B> {
  pat: Expr;
  guard?: Expr;
  body: B;
  c?: Trivia;
}

export type Expr =
  | { k: "num"; v: number; loc: Loc }
  | { k: "str"; parts: (string | Expr)[]; loc: Loc } // "total: {t}"
  | { k: "bool"; v: boolean; loc: Loc }
  | { k: "ref"; name: string; loc: Loc } // an actor identity, @ana
  /** `implied`: the owner of a row in an actor's own table, which nobody wrote (semantics/owned.ts). */
  | { k: "self"; implied?: true; loc: Loc }
  | { k: "now"; loc: Loc }
  | { k: "wild"; loc: Loc } // matches anything (patterns only)
  /** `1 | 2`: one of several patterns that bind the same names. Only in a match arm or a clause (semantics/lower.ts). */
  | { k: "alt"; alts: Expr[]; loc: Loc }
  /** `fn`: written by the compiler, where a query names one of the program's functions: that function, not a variable (semantics/functions.ts). */
  | { k: "var"; name: string; fn?: true; loc: Loc }
  | { k: "ctor"; name: string; args: Expr[]; loc: Loc } // Angry(@ben), Calm
  | { k: "list"; items: Expr[]; rest?: Expr; loc: Loc } // [a, b], [h, ...t]
  | { k: "record"; spread?: Expr; fields: { name: string; value: Expr }[]; loc: Loc }
  | { k: "field"; obj: Expr; name: string; loc: Loc }
  /** `bare`: print hint, a constant read by its name: `limit` is limit(). */
  | { k: "call"; fn: Expr; args: Expr[]; bare?: true; loc: Loc }
  | { k: "qcall"; cls: string; name: string; args: Expr[]; loc: Loc } // Character.mood(c, m): an actor-state query
  | { k: "unary"; op: "-" | "not"; e: Expr; loc: Loc }
  /** `chain`: print hint, `a < b and b < c` written as `a < b < c`. In a query its links are items of their own (semantics/formulas.ts). */
  | { k: "binary"; op: BinOp; l: Expr; r: Expr; chain?: true; loc: Loc }
  | { k: "if"; cond: Expr; t: Expr; e: Expr; loc: Loc }
  | { k: "let"; pat: Expr; value: Expr; body: Expr; loc: Loc }
  | { k: "match"; e: Expr; arms: Arm<Expr>[]; loc: Loc }
  /** `pats`: as for a clause, when not every parameter is a plain name: `([x, y]) => x * y`. */
  | { k: "lambda"; params: string[]; pats?: Expr[]; body: Expr; loc: Loc }
  /** A list built from a query's solutions. `once`: written by the compiler, where one solution is enough. */
  | { k: "comp"; head: Expr; body: BodyItem[]; once?: true; loc: Loc }
  | { k: "lookup"; rel: string; keys: Expr[]; loc: Loc }; // in_cart[item]: Some(the other columns) or None, for a relation with key columns

/**
 * What `x in xs` is as a condition: a call of this built-in function, which no program can
 * name. As an item of a query it is one of its own (BodyItem's `in`), which can also find x.
 */
export const IN = "%in";
export const isIn = (e: Expr): e is Extract<Expr, { k: "call" }> & { fn: { k: "var"; name: typeof IN } } => e.k === "call" && e.fn.k === "var" && e.fn.name === IN;

// ---------- type annotations ----------

/**
 * A type written in the program. Annotations are optional and never change what a
 * program means: the checker uses them to check more strictly, nothing dispatches on them.
 */
export type TypeExpr =
  | { k: "tname"; name: string; args: TypeExpr[]; loc: Loc } // Number, String, Bool, Any, Fn, Option(T), a type, class or interface name
  | { k: "tlist"; elem: TypeExpr; loc: Loc } // [T]
  | { k: "tfixed"; items: TypeExpr[]; loc: Loc } // [A, B]: a list of exactly these, at least two
  | { k: "trec"; fields: { name: string; ty: TypeExpr }[]; open: boolean; loc: Loc } // {name: String, ...}
  | { k: "tunion"; alts: TypeExpr[]; loc: Loc }; // A | B

/** Annotations of a parameter list, by position; absent when nothing is annotated. */
export type Annotations = (TypeExpr | null)[];

/**
 * `Relation`, or `Relation(T, …)` with its columns' types: the annotation of a column that
 * takes a relation, not a value. It has no meaning as the type of a value.
 */
export const isRelationType = (t: TypeExpr | null | undefined): t is Extract<TypeExpr, { k: "tname" }> =>
  !!t && t.k === "tname" && t.name === "Relation";

// ---------- effects ----------

/**
 * What code can do besides compute a value (see semantics/effects.ts). Functions and
 * handlers may declare theirs, `fn f(p) ! reads = ...`; everything else is inferred.
 */
export type EffectKind = "reads" | "time" | "state" | "writes" | "spawns" | "sends" | "emits";
export const EFFECTS: readonly EffectKind[] = ["reads", "time", "state", "writes", "spawns", "sends", "emits"];

// ---------- queries (rule bodies, comprehensions, for, when, checks, show) ----------

export interface Atom {
  rel: string; // relation name, e.g. "knows" or "Character.mood"
  args: Expr[];
  /** Print hint: written subject-first, `a.knows(b)` for knows(a, b). Never changes meaning. */
  dot?: true;
  /** The arguments in the order they were written, where an alias reordered them; only orders a query's columns. */
  written?: Expr[];
  loc: Loc;
}

/**
 * One item of a query. Items are a set: their order never changes the answer.
 * The parser reads `name(args)` as an atom; the checker turns it into a function
 * call if `name` is a function (name resolution is semantic, not syntactic).
 */
/**
 * `prev`: the atom reads the relation as it was at the end of the previous tick.
 * `once`: at some tick so far, this one included (see semantics/temporal.ts). One or the other.
 */
export type BodyItem =
  | { k: "atom"; atom: Atom; prev?: true; once?: true; loc: Loc }
  | { k: "not"; atom: Atom; prev?: true; once?: true; loc: Loc }
  /** `forall cond { then }`: every solution of `cond` is also a solution of `then` (see semantics/formulas.ts). */
  | { k: "forall"; cond: BodyItem[]; then: BodyItem[]; loc: Loc }
  | { k: "bind"; pat: Expr; e: Expr; loc: Loc } // unify a pattern with a value
  /** One solution per list element. `once`: written by the compiler for an `or`, so equal elements are one solution everywhere. */
  | { k: "in"; pat: Expr; e: Expr; once?: true; loc: Loc }
  | { k: "guard"; e: Expr; loc: Loc }; // a condition

/**
 * An item of a test's query, which can also say when: `items at t` held at a tick of the
 * run. `t` is a tick, or a name that stands for any of them. `sceneName`: the tick was
 * written as the name of an `at` block. And it can say in which world: `item given { setup }`
 * is asked of another run of the program, with that setup too. A comprehension in a test's
 * query has these items as well.
 */
export type TestQuery =
  | BodyItem
  | { k: "forall"; cond: TestQuery[]; then: TestQuery[]; loc: Loc }
  | { k: "at"; items: TestQuery[]; tick: Expr; sceneName?: string; loc: Loc }
  | { k: "given"; items: TestQuery[]; setup: Setup[]; loc: Loc }
  | Prepared;

/** What the checker makes of `given` and of comprehensions that say when (semantics/worlds.ts). Nothing writes or prints them. */
export type Prepared =
  /** A query that is asked in the world with the key `world`. `uses`: the names its setup takes from the rest of the query. `names`: those it may give a value. */
  | { k: "asked"; world: string; query: string; uses: string[]; names: string[]; loc: Loc }
  /** `name` is the list of what `head` is, for each answer to `body`. */
  | { k: "gather"; name: string; head: Expr; body: TestQuery[]; loc: Loc };

// ---------- statements (actor handlers, `at` blocks, `when` blocks) ----------

export type Stmt = (
  | { k: "assign"; name: string; e: Expr; loc: Loc } // update the actor's own state
  | { k: "let"; pat: Expr; e: Expr; loc: Loc }
  | { k: "spawn"; name: string; cls: string; args: Expr[]; loc: Loc } // create an actor, bind its reference
  | { k: "insert"; atom: Atom; loc: Loc }
  | { k: "retract"; atom: Atom; loc: Loc }
  | { k: "send"; target: Expr; msg: string; args: Expr[]; loc: Loc } // asynchronous: delivered next tick
  | { k: "emit"; name: string; args: Expr[]; loc: Loc } // an effect for the host
  | { k: "if"; cond: Expr; then: Stmt[]; else?: Stmt[]; loc: Loc }
  | { k: "for"; body: BodyItem[]; block: Stmt[]; loc: Loc }
  | { k: "match"; e: Expr; arms: Arm<Stmt[]>[]; loc: Loc }
) & { c?: Trivia };

// ---------- declarations ----------

/**
 * A message handler, or one clause of one. Handlers that share a name are clauses, tried
 * in order (as in Erlang): the first whose patterns match the arguments and whose guard
 * holds runs. The checker merges them into one handler (semantics/clauses.ts).
 */
export interface Handler {
  /** Anyone can send it. Without it, only the actor itself can, unless an interface it implements lists it. */
  pub?: true;
  name: string;
  /** Parameter names; with `pats`, the names of the plain-name parameters and `_` for the others. */
  params: string[];
  types?: Annotations;
  /** Declared effects (`on go(to) ! state, writes`); absent when not declared. */
  effects?: EffectKind[];
  /** A clause's argument patterns (`on go(Place(p), _)`), when not every parameter is a plain name. */
  pats?: Expr[];
  /** A clause's guard (`on go(to) if to != "cave"`). */
  guard?: Expr;
  body: Stmt[];
  loc: Loc;
  c?: Trivia;
}

export interface StateField {
  name: string;
  ty?: TypeExpr;
  init: Expr;
  /** Rules, watches and queries can read it, as `Class.name(actor, value)`. Without it only the actor can. */
  pub?: true;
  loc: Loc;
  c?: Trivia;
}

/** A table that belongs to an actor: only it can change its rows. Others read it, if it is public, as `Class.table(actor, …)`. */
export interface Table {
  name: string;
  cols: string[];
  types?: Annotations;
  keys?: number[];
  pub?: true;
  loc: Loc;
  c?: Trivia;
}

export interface MessageSig {
  name: string;
  params: string[];
  types?: Annotations;
  c?: Trivia;
}

/** A lattice column: rules may derive many values, and the relation keeps the smallest or largest. */
export interface Lattice { col: number; fn: "min" | "max" }

export type Decl = (
  | { k: "type"; name: string; ctors: { name: string; fields: string[]; types?: Annotations }[]; loc: Loc; asRecord?: true }
  /** `type Load(T) is Result(T, Fault)`: a second name for a type (semantics/type-names.ts). */
  | { k: "typealias"; name: string; params: string[]; of: TypeExpr; loc: Loc }
  /**
   * `effects`: declared with `!`; a function without them is pure. `constant`: `let limit is 5`,
   * a function without parameters that is called by naming it (semantics/lower.ts).
   * `lib`: linked in from the library, so its name is free for a query's variables.
   */
  | { k: "fn"; name: string; params: string[]; pats?: Expr[]; guard?: Expr; types?: Annotations; ret?: TypeExpr; effects?: EffectKind[]; body: Expr; loc: Loc; constant?: true; lib?: true }
  /** `keys`: the indexes of the key columns: at most one row per key, and inserting replaces. */
  /** `lattice`: a `min`/`max` column: one row per value of the other columns, keeping the best. */
  /** `owner`: the actor class a table belongs to, once it is written out (semantics/owned.ts); `shown`: others can read it. */
  | { k: "rel"; name: string; cols: string[]; types?: Annotations; keys?: number[]; lattice?: Lattice; owner?: string; shown?: true; loc: Loc }
  /**
   * `relation friends_with = friends`: a second name for a relation, with the same rows.
   * With columns, `relation child_of(c, p) = parent(p, c)`, it may put them in another
   * order: `args` are `cols` rearranged, giving the relation's columns in its own order.
   */
  | { k: "alias"; name: string; of: string; cols?: string[]; args?: string[]; loc: Loc }
  | { k: "fact"; atoms: Atom[]; loc: Loc }
  /**
   * `types`: only `Relation` (or `Relation(T, …)`):
   * `rule reach(edge: Relation, x, y) if edge(x, y)` declares a relation parameter
   * that would otherwise be inferred from the body (semantics/generics.ts).
   */
  | { k: "rule"; head: Atom; body: BodyItem[]; loc: Loc; types?: Annotations }
  /** A check. `message` is a string expression evaluated in each solution. */
  | { k: "check"; level: "never" | "warn"; message: Expr; body: BodyItem[]; loc: Loc }
  | { k: "when"; body: BodyItem[]; block: Stmt[]; loc: Loc }
  | { k: "interface"; name: string; msgs: MessageSig[]; loc: Loc }
  | {
      k: "actor";
      name: string;
      params: string[];
      /** The indexes of the public parameters, which can be read like public state. */
      pubs?: number[];
      types?: Annotations;
      implements: string[];
      state: StateField[];
      tables?: Table[];
      handlers: Handler[];
      /** Source order of members, for printing: "s" state, "t" table, "h" handler. */
      order?: ("s" | "t" | "h")[];
      loc: Loc;
    }
  | { k: "spawn"; name: string; cls: string; args: Expr[]; loc: Loc }
  /** `scene`: written with a name in place of a tick, `at "The storm" { … }`. Those run in the order they are written, one a tick (core/scenes.ts). */
  | { k: "at"; tick: number; label?: string; scene?: true; block: Stmt[]; loc: Loc }
  /** A query's answer at every tick, or a value: which of the two, the checker finds out (`area(3)` may be either). */
  | { k: "show"; body: BodyItem[]; loc: Loc }
  /**
   * `from unstable_random use roll`: definitions from the standard library (`lib`), or from
   * another file, whose path is written in quotes. Linking (lang/modules.ts) replaces it
   * with the definitions, so the checker never sees one.
   */
  | { k: "import"; from: string; lib?: true; items: ImportItem[]; loc: Loc }
  /** Assertions about the program's timeline, run by the test runner, not by the program. */
  /** `outside`: not a test of the program, but a question about it (semantics/questions.ts). */
  | { k: "test"; name: string; items: TestItem[]; outside?: true; loc: Loc }
  /** `pub`: other files can import it, and a host can use it. One of a relation's facts or rules is enough. */
) & { c?: Trivia; pub?: true };

/** One name an import brings in: `roll`, or `roll as throw_die`. */
export interface ImportItem { name: string; as?: string; loc: Loc }

/**
 * `expect q` holds at the last tick; `expect q at 3` at tick 3. `neg`: q has no answers.
 * `over`: `expect always q` at every tick, `expect eventually q` at some tick (LTL on a
 * finite trace). Parts of a query may hold at ticks of their own (TestQuery's `at`):
 *   `expect knows(@dov, _) at t, t <= 6`                    by tick 6
 *   `expect forall asked(c) at t { told(c) at u, u >= t }`  who asks is told, then or later
 *
 * `given` and `without` are the test's own setup: the program is run again from the start,
 * with more facts, actors and input, or without some. They count for the whole test,
 * wherever they stand in it. One query can have more, for itself: TestQuery's `given`.
 */
export type TestItem = (
  /** `known`, made by the checker: names that have a value already where the query is asked. */
  | { k: "expect"; neg: boolean; body: TestQuery[]; at?: number; sceneName?: string; over?: "always" | "eventually"; known?: string[]; loc: Loc }
  | { k: "given"; decl: Given; loc: Loc }
  /** What is left out: the `at` blocks of a tick, or the facts that match one of the patterns. */
  | { k: "without"; tick?: number; sceneName?: string; facts?: Atom[]; loc: Loc }
) & { c?: Trivia };

/** What makes a world different from the program's own. */
export type Setup = Extract<TestItem, { k: "given" | "without" }>;

/** What a test can add to the program. */
export type Given = Extract<Decl, { k: "fact" | "spawn" | "at" }>;

export interface Program {
  decls: Decl[];
  /** Comments after the last declaration. */
  c?: Trivia;
}
