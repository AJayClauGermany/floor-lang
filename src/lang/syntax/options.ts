// Syntax options: every way Floor's notation can vary, and named presets.
//
// Floor has one notation, RECOMMENDED. It is what the documentation teaches and where a new
// form is designed. The other presets keep what they have. A new option or word gets its
// default in CLASSIC, which they all start from, so they write it the same way.
//
// Each option changes only how a concept is written, never what it means: any
// combination parses to the same semantic model and prints back from it. The
// catalog below says, for every choice, which languages it is borrowed from (see
// docs/syntax-survey.md for the survey behind them).

import type { Concept } from "../core/frontend.ts";

/** Keyword concepts whose spelling can change. */
export type Word =
  | "type" | "fn" | "let" | "then" | "else" | "match" | "case" | "true" | "false" | "show"
  | "rel" | "fact" | "rule" | "never" | "warn" | "for"
  | "actor" | "interface" | "implements" | "state" | "on" | "spawn" | "self"
  | "insert" | "retract" | "emit" | "when" | "now" | "key"
  // contextual: only keywords where nothing else could go, so they can still be names
  | "prev" | "test" | "expect" | "without" | "given" | "once" | "forall"
  // contextual, inside an expectation
  | "always" | "eventually"
  // contextual, at the start of an import
  | "from" | "use"
  // contextual, before a declaration, a member of an actor or one of its parameters
  | "pub"
  | OlderWord;

/** Words only older versions have (older.ts). `leads_to` and `only_after` may be phrases of up to three words. */
export type OlderWord = "watch" | "historically" | "since" | "leads_to" | "within" | "only_after";
export const OLDER_WORDS: readonly OlderWord[] = ["watch", "historically", "since", "leads_to", "within", "only_after"];

/** The last version of the default syntax that reads the forms in older.ts. */
export const LAST_OLDER = 3;

export interface SyntaxOptions {
  /** Alternative grammar, not a spelling override. */
  lisp?: boolean;
  /** Also read what versions up to LAST_OLDER could write besides (older.ts). Printing never writes it. */
  older?: true;
  // general
  blocks: "braces" | "indent" | "end";
  comments: "slash" | "hash" | "dash";
  interpolation: "brace" | "dollar" | "hash";
  sigils: "current" | "minimal" | "explicit";
  imports: "from" | "names";
  // functional
  lambda: "arrow" | "backslash" | "python" | "bars";
  conditional: "then" | "ternary" | "python";
  match: "rust" | "haskell" | "python" | "if";
  chains: "nested" | "pipe" | "method";
  logicOps: "words" | "c" | "single";
  definition: "is" | "equals";
  equality: "double" | "single";
  comparisons: "full" | "minimal";
  concat: "plusplus" | "caret";
  spread: "dots" | "star";
  // logic
  rules: "neck" | "if";
  clauseKeywords: boolean;
  subjectFirst: boolean;
  comprehension: "bar" | "for";
  // objects
  send: "arrow" | "dot" | "bang";
  assign: "walrus" | "equals" | "self";
  implements: "colon" | "keyword";
  spawn: "decl" | "assign";
  updates: "words" | "signs";
  // vocabulary
  words: Record<Word, string>;
}

export type OptionKey = Exclude<keyof SyntaxOptions, "words" | "lisp" | "older">;

export const recordWord = (o: SyntaxOptions) => o.comparisons === "minimal" || o.words.actor === "record" ? "rc" : "record";

// Minimal's `>` after `if` would be a rule comparison. Use its match-arm separator instead.
/** The arrow of `relation area(s) => …`, which only older versions have. */
export const computedArrow = (o: SyntaxOptions, guarded: boolean) => o.comparisons === "minimal" ? (guarded ? ":" : ">") : "=>";

export const CLASSIC_WORDS: Record<Word, string> = {
  type: "type", fn: "fn", let: "let", then: "then", else: "else", match: "match", case: "case",
  true: "true", false: "false", show: "show", rel: "rel", fact: "fact", rule: "rule", never: "never",
  warn: "warn", watch: "watch", for: "for", actor: "actor", interface: "interface", implements: "implements",
  state: "state", pub: "pub", on: "on", spawn: "spawn", self: "self", insert: "insert",
  retract: "retract", emit: "emit", when: "when", now: "now", key: "key",
  prev: "prev", test: "test", expect: "expect", without: "without", given: "given",
  once: "once", historically: "historically", since: "since", forall: "forall",
  always: "always", eventually: "eventually", leads_to: "leads to", within: "within", only_after: "only after",
  from: "from", use: "use",
};

export const CLASSIC: SyntaxOptions = {
  blocks: "braces", comments: "slash", interpolation: "brace", sigils: "current", imports: "from",
  lambda: "arrow", conditional: "then", match: "rust", chains: "pipe",
  logicOps: "words", definition: "equals", equality: "double", comparisons: "full", concat: "plusplus", spread: "dots",
  rules: "neck", clauseKeywords: true, subjectFirst: false, comprehension: "bar",
  send: "arrow", assign: "walrus", implements: "colon", spawn: "decl", updates: "words",
  words: CLASSIC_WORDS,
};

const w = (over: Partial<Record<Word, string>>) => ({ ...CLASSIC_WORDS, ...over });

/** Floor's default notation: classic Floor with the changes the language survey found most familiar. */
export const RECOMMENDED: SyntaxOptions = {
  ...CLASSIC, chains: "method", rules: "if", comprehension: "for", definition: "is", equality: "single",
  words: w({ rel: "relation", retract: "delete" }),
};

export interface Preset {
  id: string;
  label: string;
  blurb: string;
  options: SyntaxOptions;
}

/** Floor's notation, and then the others. */
export const PRESETS: Preset[] = [
  {
    id: "recommended",
    label: "Floor",
    blurb: "Floor's notation. Define with 'is', compare with '=' or '==', update state with ':='. Rules read 'if', comprehensions read 'for'.",
    options: RECOMMENDED,
  },
  {
    id: "subject-first",
    label: "Subject-first",
    blurb: "Start with the name: square(x) is x * x, point(3), result(y) if point(y). Relation is for columns and reordered aliases.",
    options: {
      ...RECOMMENDED, clauseKeywords: false, subjectFirst: true,
      words: { ...RECOMMENDED.words, fn: "" },
    },
  },
  {
    id: "classic",
    label: "Classic Floor",
    blurb: "Floor as it was first designed: Prolog-style rules, ML-style functions, pipes, arrows for messages.",
    options: CLASSIC,
  },
  {
    id: "python",
    label: "Python-like",
    blurb: "Indentation, # comments, def and class, lambda, x if c else y, [x for ...], self.field = value.",
    options: {
      ...CLASSIC, blocks: "indent", comments: "hash", lambda: "python", conditional: "python", match: "python",
      chains: "method", rules: "if", comprehension: "for", send: "dot", assign: "self", implements: "keyword",
      words: w({ fn: "def", on: "def", actor: "class", interface: "protocol", state: "", use: "import", pub: "public" }),
    },
  },
  {
    id: "javascript",
    label: "JavaScript-like",
    blurb: "Braces, function and class, arrow functions, c ? a : b, &&, ${} templates, this.x = v, new.",
    options: {
      ...CLASSIC, interpolation: "dollar", imports: "names", conditional: "ternary", chains: "method", logicOps: "c",
      rules: "if", comprehension: "for", send: "dot", assign: "self", implements: "keyword", spawn: "assign",
      words: w({ fn: "function", actor: "class", state: "", on: "", self: "this", spawn: "new", use: "import", pub: "public" }),
    },
  },
  {
    id: "ruby",
    label: "Ruby/Elixir-like",
    blurb: "do ... end blocks, # comments, #{} interpolation, |x| blocks, case ... of with ->, def and class.",
    options: {
      ...CLASSIC, blocks: "end", comments: "hash", interpolation: "hash", lambda: "bars", match: "haskell",
      chains: "method", rules: "if", comprehension: "for", send: "dot", assign: "equals", spawn: "assign",
      words: w({ fn: "def", on: "def", actor: "class", state: "attr", spawn: "new", pub: "public" }),
    },
  },
  {
    id: "haskell",
    label: "Haskell/ML-like",
    blurb: "Indentation, -- comments, \\x -> lambdas, case ... of, data types, functions without a keyword.",
    options: {
      ...CLASSIC, blocks: "indent", comments: "dash", lambda: "backslash", match: "haskell",
      words: w({ fn: "", type: "data" }),
    },
  },
  {
    id: "minimal",
    label: "Two-letter",
    blurb: "The challenge: every keyword is two ASCII letters and every operator is one ASCII symbol.",
    options: {
      blocks: "braces", comments: "hash", interpolation: "brace", sigils: "current", imports: "from",
      lambda: "bars", conditional: "ternary", match: "python", chains: "method",
      logicOps: "single", definition: "equals", equality: "single", comparisons: "minimal", concat: "caret", spread: "star",
      rules: "if", clauseKeywords: false, subjectFirst: false, comprehension: "bar",
      send: "bang", assign: "equals", implements: "colon", spawn: "decl", updates: "signs",
      words: w({
        type: "ty", fn: "fn", let: "my", then: "th", else: "el", match: "mt", case: "", true: "tt", false: "ff",
        show: "sh", rel: "rl", fact: "ft", rule: "ru", never: "no", warn: "nb", watch: "lo", for: "ea",
        actor: "ac", interface: "tr", implements: "is", state: "st", on: "on", spawn: "mk",
        self: "me", insert: "ad", retract: "rm", emit: "io", when: "on", now: "nw", key: "ky",
        prev: "pv", test: "ts", expect: "ex", without: "wo", once: "oc", historically: "hs", since: "sn", given: "gv", forall: "fa",
        always: "al", eventually: "ev", leads_to: "to", within: "wi", only_after: "af",
        from: "fr", use: "us", pub: "pb",
      }),
    },
  },
  {
    id: "lisp",
    label: "Lisp",
    blurb: "Prefix forms, [parameters] and ; comments. Try (fn square [x] (* x x)).",
    options: { ...CLASSIC, lisp: true, equality: "single" },
  },
];

export function preset(id: string): SyntaxOptions {
  return (PRESETS.find((p) => p.id === id) ?? PRESETS[0]).options;
}

// ---------- catalog for tools and the playground ----------

export type Group = "general" | "functional" | "logic" | "objects" | "reactive";

export interface Choice<V> {
  value: V;
  label: string;
  /** Languages this notation comes from. */
  like: string;
}

export interface Feature {
  key: OptionKey;
  group: Group;
  title: string;
  help: string;
  choices: Choice<string | boolean>[];
}

export const FEATURES: Feature[] = [
  {
    key: "sigils", group: "general", title: "Binding sigils",
    help: "Mark query variables, function references and optionally actor state. @ana always names a specific actor.",
    choices: [
      { value: "current", label: "Current: x, square, mood", like: "Floor" },
      { value: "minimal", label: "Minimal: ?x, &square, mood", like: "SPARQL variables and Elixir captures" },
      { value: "explicit", label: "Explicit: ?x, &square, $mood", like: "SPARQL, Elixir and Ruby-style field markers" },
    ],
  },
  {
    key: "blocks", group: "general", title: "Blocks", help: "How the body of an actor, handler, match or reaction is delimited.",
    choices: [
      { value: "braces", label: "{ … }", like: "JavaScript, Java, C#, Rust, Swift, Kotlin" },
      { value: "indent", label: "indentation", like: "Python, Haskell, F#, Scala 3" },
      { value: "end", label: "do … end", like: "Ruby, Elixir, Lua, Eiffel" },
    ],
  },
  {
    key: "comments", group: "general", title: "Comments", help: "Line comments.",
    choices: [
      { value: "slash", label: "// note", like: "C, JavaScript, Java, Rust" },
      { value: "hash", label: "# note", like: "Python, Ruby, Elixir, shell" },
      { value: "dash", label: "-- note", like: "SQL, Haskell, Lua, Eiffel" },
    ],
  },
  {
    key: "interpolation", group: "general", title: "String interpolation", help: "Putting a value inside a string.",
    choices: [
      { value: "brace", label: '"{x}"', like: "Python f-strings, C#, Rust" },
      { value: "dollar", label: '"${x}"', like: "JavaScript, Kotlin, Scala, Groovy" },
      { value: "hash", label: '"#{x}"', like: "Ruby, Elixir, CoffeeScript" },
    ],
  },
  {
    key: "imports", group: "general", title: "Imports", help: "Which comes first: the file or the names. Both orders can always be read.",
    choices: [
      { value: "from", label: 'from "dice.floor" use roll', like: "Python" },
      { value: "names", label: 'use roll from "dice.floor"', like: "JavaScript, TypeScript" },
    ],
  },
  {
    key: "lambda", group: "functional", title: "Anonymous functions", help: "A function without a name.",
    choices: [
      { value: "arrow", label: "x => x + 1", like: "JavaScript, C#, Scala" },
      { value: "backslash", label: "\\x -> x + 1", like: "Haskell, Elm" },
      { value: "python", label: "lambda x: x + 1", like: "Python" },
      { value: "bars", label: "|x| x + 1", like: "Rust, Ruby blocks, Smalltalk" },
    ],
  },
  {
    key: "conditional", group: "functional", title: "Conditional expression", help: "An if that produces a value.",
    choices: [
      { value: "then", label: "if c then a else b", like: "Haskell, OCaml, Elm, Lua" },
      { value: "ternary", label: "c ? a : b", like: "JavaScript, C, Java, Swift" },
      { value: "python", label: "a if c else b", like: "Python" },
    ],
  },
  {
    key: "match", group: "functional", title: "Pattern matching", help: "Choosing a branch by the shape of a value.",
    choices: [
      { value: "rust", label: "match e { P => a }", like: "Rust, Scala, Swift, Gleam" },
      { value: "if", label: "if e is: { P => a }", like: "Floor" },
      { value: "haskell", label: "case e of P -> a", like: "Haskell, Elm, OCaml, Elixir" },
      { value: "python", label: "match e { case P: a }", like: "Python, Scala 3, Java switch" },
    ],
  },
  {
    key: "chains", group: "functional", title: "Chained calls", help: "How a value flows through several functions. The meaning is always an ordinary call.",
    choices: [
      { value: "nested", label: "sum(map(xs, f))", like: "Lisp, Python, math" },
      { value: "pipe", label: "xs |> map(f) |> sum", like: "F#, Elixir, Elm, Gleam" },
      { value: "method", label: "xs.map(f).sum()", like: "JavaScript, Ruby, Kotlin, Koka" },
    ],
  },
  {
    key: "logicOps", group: "functional", title: "Boolean operators", help: "and, or, not.",
    choices: [
      { value: "words", label: "and or not", like: "Python, SQL, Ruby, Lua" },
      { value: "c", label: "&& || !", like: "JavaScript, Java, C, Swift" },
      { value: "single", label: "& | !", like: "Two-letter challenge; R, MATLAB element-wise" },
    ],
  },
  {
    key: "definition", group: "functional", title: "Definitions", help: "Naming a value, function, type, relation or actor. Legacy '=' definitions remain valid.",
    choices: [
      { value: "is", label: "fn square(x) is x * x", like: "Floor" },
      { value: "equals", label: "fn square(x) = x * x", like: "ML, Haskell" },
    ],
  },
  {
    key: "equality", group: "functional", title: "Equality", help: "Testing two values for equality. Single '=' also accepts '=='.",
    choices: [
      { value: "double", label: "a == b", like: "C family, Python, Haskell" },
      { value: "single", label: "a = b", like: "SQL, Pascal, Excel, ML" },
    ],
  },
  {
    key: "comparisons", group: "functional", title: "Compound comparisons", help: "Whether ≠, ≤ and ≥ get their own operators; without them they are written with not.",
    choices: [
      { value: "full", label: "a != b, a <= b", like: "Almost every language" },
      { value: "minimal", label: "!(a = b), !(a > b)", like: "Two-letter challenge" },
    ],
  },
  {
    key: "concat", group: "functional", title: "Joining lists and strings", help: "Concatenation.",
    choices: [
      { value: "plusplus", label: "a ++ b", like: "Haskell, Elm, Erlang" },
      { value: "caret", label: "a ^ b", like: "OCaml, Standard ML (strings)" },
    ],
  },
  {
    key: "spread", group: "functional", title: "Rest and spread", help: "The rest of a list, or a record copied with changes.",
    choices: [
      { value: "dots", label: "[h, ...t]", like: "JavaScript, TypeScript" },
      { value: "star", label: "[h, *t]", like: "Python, Ruby" },
    ],
  },
  {
    key: "rules", group: "logic", title: "Rules", help: "What separates a rule's head from its body (also used by never and warn).",
    choices: [
      { value: "neck", label: "a(x) :- b(x)", like: "Prolog, Datalog, Soufflé, clingo" },
      { value: "if", label: "a(x) if b(x)", like: "Rego, Verse, Mercury, plain English" },
    ],
  },
  {
    key: "subjectFirst", group: "logic", title: "Subject-first definitions", help: "Omit prefixes on types, simple relation aliases and named actor instances.",
    choices: [
      { value: false, label: "relation friends is knows", like: "Floor" },
      { value: true, label: "friends is knows", like: "Subject-first" },
    ],
  },
  {
    key: "clauseKeywords", group: "logic", title: "fact and rule keywords", help: "Whether facts and rules start with a keyword.",
    choices: [
      { value: true, label: "rule a(x) …", like: "Flix, LogiQL, readability" },
      { value: false, label: "a(x) …", like: "Prolog, Datalog, Soufflé" },
    ],
  },
  {
    key: "comprehension", group: "logic", title: "Comprehensions", help: "A list built from the solutions of a query.",
    choices: [
      { value: "bar", label: "[x | p(x)]", like: "Haskell, Erlang, set-builder notation" },
      { value: "for", label: "[x for p(x)]", like: "Python, Scala, Elixir" },
    ],
  },
  {
    key: "send", group: "objects", title: "Sending a message", help: "Asynchronous: the message arrives next tick.",
    choices: [
      { value: "arrow", label: "@ana <- go(x)", like: "Floor, Go channels, Occam" },
      { value: "dot", label: "@ana.go(x)", like: "Java, Python, Ruby, Pony, Swift actors" },
      { value: "bang", label: "@ana ! go(x)", like: "Erlang, Elixir, Akka" },
    ],
  },
  {
    key: "assign", group: "objects", title: "Updating state", help: "An actor changing its own state.",
    choices: [
      { value: "walrus", label: "n := n + 1", like: "Smalltalk, Eiffel, Pascal, Go" },
      { value: "equals", label: "n = n + 1", like: "Ruby, Java, C#" },
      { value: "self", label: "self.n = self.n + 1", like: "Python, JavaScript (this), Swift" },
    ],
  },
  {
    key: "implements", group: "objects", title: "Implementing an interface", help: "",
    choices: [
      { value: "colon", label: "actor A : Account", like: "Swift, Kotlin, C#, Rust" },
      { value: "keyword", label: "actor A implements Account", like: "Java, TypeScript, PHP" },
    ],
  },
  {
    key: "spawn", group: "objects", title: "Creating named actors", help: "Top-level actors.",
    choices: [
      { value: "decl", label: "spawn @bob = Acct()", like: "Floor, Erlang spawn" },
      { value: "assign", label: "@bob = spawn Acct()", like: "Java, JavaScript, C# (new)" },
    ],
  },
  {
    key: "updates", group: "objects", title: "Adding and removing facts", help: "",
    choices: [
      { value: "words", label: "insert p(x), retract p(x)", like: "SQL, Prolog" },
      { value: "signs", label: "+p(x), -p(x)", like: "LogiQL, Datomic, diff notation" },
    ],
  },
];

/** Vocabulary: alternative spellings worth trying, per concept, with where they come from. */
export const VOCABULARY: { word: Word; group: Group; choices: Choice<string>[] }[] = [
  { word: "use", group: "general", choices: [
    { value: "use", label: "use", like: "Rust, PHP, Perl" }, { value: "import", label: "import", like: "Python, JavaScript, Java, Haskell" }] },
  { word: "pub", group: "general", choices: [
    { value: "pub", label: "pub", like: "Rust, Zig, Gleam" }, { value: "public", label: "public", like: "Java, C#, Swift, TypeScript" },
    { value: "export", label: "export", like: "JavaScript modules" }] },
  { word: "fn", group: "functional", choices: [
    { value: "fn", label: "fn", like: "Rust, Gleam" }, { value: "def", label: "def", like: "Python, Scala, Ruby, Elixir" },
    { value: "fun", label: "fun", like: "Kotlin, Koka, OCaml" }, { value: "function", label: "function", like: "JavaScript, Lua" },
    { value: "", label: "(none)", like: "Haskell, Elm" }] },
  { word: "type", group: "functional", choices: [
    { value: "type", label: "type", like: "OCaml, Elm, TypeScript" }, { value: "data", label: "data", like: "Haskell" },
    { value: "enum", label: "enum", like: "Rust, Swift, Java" }] },
  { word: "rel", group: "logic", choices: [
    { value: "rel", label: "rel", like: "Flix" }, { value: "relation", label: "relation", like: "DDlog, plain English" },
    { value: "table", label: "table", like: "SQL" }] },
  { word: "never", group: "logic", choices: [
    { value: "never", label: "never", like: "Floor" }, { value: "invariant", label: "invariant", like: "Eiffel" },
    { value: "constraint", label: "constraint", like: "SQL, MiniZinc" }] },
  { word: "show", group: "reactive", choices: [
    { value: "show", label: "show", like: "Haskell, Floor" }, { value: "watch", label: "watch", like: "Vue, debuggers" },
    { value: "observe", label: "observe", like: "Swift, MobX" }] },
  { word: "when", group: "reactive", choices: [
    { value: "when", label: "when", like: "Drools, Kotlin" }, { value: "whenever", label: "whenever", like: "Lucid, Raku" },
    { value: "upon", label: "upon", like: "Distributed-algorithm pseudocode" }] },
  { word: "actor", group: "objects", choices: [
    { value: "actor", label: "actor", like: "Swift, Pony, Akka" }, { value: "class", label: "class", like: "Java, Python, Ruby, JS" },
    { value: "object", label: "object", like: "Scala, Logtalk" }, { value: "reactor", label: "reactor", like: "Lingua Franca" }] },
  { word: "interface", group: "objects", choices: [
    { value: "interface", label: "interface", like: "Java, TypeScript, Go" }, { value: "protocol", label: "protocol", like: "Swift, Python, Clojure" },
    { value: "trait", label: "trait", like: "Rust, Scala" }] },
  { word: "state", group: "objects", choices: [
    { value: "state", label: "state", like: "Lingua Franca, Floor" }, { value: "var", label: "var", like: "Swift, Kotlin, Scala" },
    { value: "attr", label: "attr", like: "Ruby, Oz" }, { value: "", label: "(none)", like: "TypeScript, Python class fields" }] },
  { word: "on", group: "objects", choices: [
    { value: "on", label: "on", like: "QML, JavaScript events" }, { value: "def", label: "def", like: "Python, Ruby" },
    { value: "receive", label: "receive", like: "Erlang, Akka" }, { value: "", label: "(none)", like: "Java, TypeScript methods" }] },
  { word: "spawn", group: "objects", choices: [
    { value: "spawn", label: "spawn", like: "Erlang, Elixir, Verse" }, { value: "new", label: "new", like: "Java, JavaScript, C#" }] },
  { word: "self", group: "objects", choices: [
    { value: "self", label: "self", like: "Python, Ruby, Smalltalk, Swift" }, { value: "this", label: "this", like: "Java, JavaScript, C#" },
    { value: "me", label: "me", like: "Visual Basic" }] },
  { word: "insert", group: "logic", choices: [
    { value: "insert", label: "insert", like: "SQL, Drools" }, { value: "assert", label: "assert", like: "Prolog" }] },
  { word: "retract", group: "logic", choices: [
    { value: "retract", label: "retract", like: "Prolog, Drools" }, { value: "delete", label: "delete", like: "SQL" }] },
  { word: "always", group: "reactive", choices: [
    { value: "always", label: "always", like: "LTL (G), TLA+ ([]), Floor" }, { value: "globally", label: "globally", like: "LTL (G), CTL" },
    { value: "henceforth", label: "henceforth", like: "Temporal logic texts" }] },
  { word: "eventually", group: "reactive", choices: [
    { value: "eventually", label: "eventually", like: "LTL (F), TLA+ (<>), Floor" }, { value: "finally", label: "finally", like: "LTL (F)" },
    { value: "sometime", label: "sometime", like: "Temporal logic texts" }] },
  { word: "emit", group: "reactive", choices: [
    { value: "emit", label: "emit", like: "Esterel, Node events" }, { value: "effect", label: "effect", like: "Svelte, React" },
    { value: "output", label: "output", like: "Lingua Franca" }] },
];

// ---------- validation ----------

/** Concepts that may share a spelling because they never appear in the same place. */
const SHARED_OK: [Word, Word][] = [["when", "on"], ["fn", "on"], ["fn", "state"]];

/** Words with a fixed spelling in every syntax. */
export const FIXED_WORDS = ["in", "if", "at", "of", "do", "end", "pass", "lambda"];

/** The keywords a set of options actually uses, mapped to their concepts. */
export function activeWords(o: SyntaxOptions): Map<string, (Concept | OlderWord)[]> {
  const out = new Map<string, (Concept | OlderWord)[]>();
  const add = (word: string, c: Concept | OlderWord) => {
    if (!word) return;
    out.set(word, [...(out.get(word) ?? []), c]);
  };
  const used: Word[] = [
    "type", "fn", "let", "else", "match", "true", "false", "show", "rel", "never", "warn", "for",
    "actor", "interface", "state", "on", "spawn", "self", "emit", "when", "now",
  ];
  if (o.older) used.push("watch");
  if (o.conditional === "then") used.push("then");
  if (o.match === "python" || o.match === "haskell") used.push("case");
  if (o.clauseKeywords) used.push("fact", "rule");
  if (o.implements === "keyword") used.push("implements");
  if (o.updates === "words") used.push("insert", "retract");
  for (const k of used) add(o.words[k], k);
  if (o.logicOps === "words") { add("not", "not"); add("and", "and"); add("or", "or"); }
  if (o.rules === "if") add("if", "neck");
  return out;
}

/** Problems with a set of options, e.g. two concepts spelled the same way. Empty if fine. */
export function validate(o: SyntaxOptions): string[] {
  const errs: string[] = [];
  const shared = (a: string, b: string) => SHARED_OK.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
  for (const [word, cs] of activeWords(o)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(word) || /^[A-Z]/.test(word)) errs.push(`'${word}' is not a lowercase word`);
    for (let i = 0; i < cs.length; i++) {
      for (let j = i + 1; j < cs.length; j++) {
        if (!shared(cs[i], cs[j])) errs.push(`'${word}' spells both ${cs[i]} and ${cs[j]}`);
      }
    }
    if (FIXED_WORDS.includes(word) && !(word === "if" && cs.every((c) => c === "neck"))) {
      errs.push(`'${word}' is already a keyword`);
    }
  }
  const mustHave: Word[] = ["type", "let", "else", "match", "true", "false", "show", "rel", "never", "warn", "for",
    "actor", "interface", "spawn", "self", "emit", "when", "now"];
  if (o.older) mustHave.push("watch");
  for (const k of mustHave) if (!o.words[k]) errs.push(`${k} needs a keyword`);
  if (o.conditional === "then" && !o.words.then) errs.push("then needs a keyword");
  if (o.match === "haskell" && !o.words.case) errs.push("case needs a keyword in case ... of matches");
  if (o.clauseKeywords && (!o.words.fact || !o.words.rule)) errs.push("fact and rule need keywords");
  if (o.updates === "words" && (!o.words.insert || !o.words.retract)) errs.push("insert and retract need keywords");
  if (o.implements === "keyword" && !o.words.implements) errs.push("implements needs a keyword");
  // contextual words (key after a column, prev and once before an atom, forall at the start
  // of a query item, test at the start of a declaration, expect and without inside a test, given after a test's query)
  // may share a spelling with names
  const contextual: Word[] = ["key", "prev", "test", "expect", "without", "given", "once", "forall", "always", "eventually", "from", "use", "pub"];
  if (o.older) contextual.push("historically", "since", "within");
  for (const k of contextual) {
    if (!o.words[k]) errs.push(`${k} needs a keyword`);
    else if (!/^[a-z_][A-Za-z0-9_]*$/.test(o.words[k])) errs.push(`'${o.words[k]}' is not a lowercase word`);
  }
  // in an expectation: `expect always q`, `expect p leads to q within 2`, `expect q only after p`.
  // The two phrases come after a query, so they can't start with a word that continues one.
  const phrases = o.older ? ["leads_to", "only_after"] as const : [];
  for (const k of phrases) {
    if (!o.words[k]) errs.push(`${k} needs a keyword`);
    else if (!/^[a-z_][A-Za-z0-9_]*( [a-z_][A-Za-z0-9_]*){0,2}$/.test(o.words[k])) errs.push(`'${o.words[k]}' is not one to three lowercase words`);
  }
  const after = ["and", "or", "not", "by", ...FIXED_WORDS];
  for (const k of o.older ? [...phrases, "within"] as const : []) {
    const first = o.words[k]?.split(" ")[0];
    if (first && after.includes(first)) errs.push(`'${o.words[k]}' can't spell ${k}: '${first}' could continue the query before it`);
  }
  const ltl = (["always", "eventually", ...(o.older ? [...phrases, "within"] as const : [])] as const).map((k) => [k, o.words[k]?.split(" ")[0]] as const);
  for (let i = 0; i < ltl.length; i++) {
    for (let j = i + 1; j < ltl.length; j++) {
      if (ltl[i][1] && ltl[i][1] === ltl[j][1]) errs.push(`'${ltl[i][1]}' starts both ${ltl[i][0]} and ${ltl[j][0]}`);
    }
  }
  // these start a declaration, so they can't be spelled like another one's keyword
  for (const k of ["from", "use", "pub"] as const) {
    const other = activeWords(o).get(o.words[k])?.[0] ?? (o.words[k] === o.words.test ? "test" : undefined);
    if (other) errs.push(`'${o.words[k]}' spells both ${k} and ${other}`);
    if (FIXED_WORDS.includes(o.words[k]) || o.words[k] === "as") errs.push(`'${o.words[k]}' is already a keyword`);
  }
  for (const [a, b] of [["from", "use"], ["from", "pub"], ["use", "pub"]] as const) {
    if (o.words[a] === o.words[b]) errs.push(`'${o.words[a]}' spells both ${a} and ${b}`);
  }
  // state, on and fn may all be empty: members are told apart by their shape.
  if (o.lambda === "bars" && o.logicOps === "c") errs.push("|x| lambdas clash with || for or");
  // p(n) if n = f(x): a function p with the guard n, or a rule that gives n a value
  if (!o.words.fn && !o.clauseKeywords && o.equality === "double") errs.push("without a word for functions or rules, 'p(n) if n = 1' could be either; compare with a single = or give one of them a keyword");
  if (o.chains === "pipe" && o.comparisons === "minimal") errs.push("|> pipes need two-character operators; use nested calls or methods");
  return errs;
}

export function sameOptions(a: SyntaxOptions, b: SyntaxOptions): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
