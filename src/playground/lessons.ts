// The tutorial's lessons: what each one says, the code it starts from, and tasks that
// check themselves against the running program. No DOM here, so tests can run every
// lesson in every syntax (tests/tutorial.test.ts).
//
// Code is written in the default syntax and shown in whichever one is chosen. Checks
// read the program's model, not its text, so they work in any syntax too.

import { DEFAULT_SYNTAX, Runtime, compile, CompileErrors, FloorError, convert, key, runTests } from "../lang/index.ts";
import type { CompiledProgram, Concept, Effect, Syntax, TestResult, Value } from "../lang/index.ts";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------- text in the chosen syntax ----------

/** Helpers a lesson's text uses to show code in the chosen syntax. */
export interface Fmt {
  /** A keyword or operator, e.g. kw("rule") → <code>rule</code> (or <code>:-</code>…). */
  kw(c: Concept): string;
  /** A query, inline. */
  q(src: string): string;
  /** An expression, inline. */
  e(src: string): string;
  /** Statements (a message send, an assignment), inline. */
  s(src: string): string;
  /** Declarations, as a block. */
  code(src: string): string;
  /** A link that opens an inspector tab. */
  tab(id: string, label: string): string;
  /** A link that puts text in the console (written in the default syntax, shown in the chosen one). */
  console(src: string, kind?: "query" | "stmts" | "expr" | "why"): string;
  syntax: Syntax;
}

function tryConv(f: () => string, fallback: string): string {
  try { return f(); } catch { return fallback; }
}

/** Code written in the default syntax, printed in another. */
export function inSyntax(syntax: Syntax, src: string, kind: "program" | "query" | "expr" | "stmts" | "why"): string {
  if (syntax === DEFAULT_SYNTAX) return src;
  const D = DEFAULT_SYNTAX;
  switch (kind) {
    case "program": return tryConv(() => convert(src, D, syntax).trimEnd(), src);
    case "query": return tryConv(() => syntax.printQuery(D.parseQuery(src)), src);
    case "expr": return tryConv(() => syntax.printExpr(D.parseExpr(src)), src);
    case "stmts": return tryConv(() => syntax.printStmts(D.parseStmts(src)), src);
    case "why": {
      const m = /^why\s+(.*)$/.exec(src);
      return m ? `why ${inSyntax(syntax, m[1], "query")}` : src;
    }
  }
}

export function makeFmt(syntax: Syntax): Fmt {
  return {
    syntax,
    kw: (c) => `<code>${esc(syntax.word(c))}</code>`,
    q: (src) => `<code>${esc(inSyntax(syntax, src, "query"))}</code>`,
    e: (src) => `<code>${esc(inSyntax(syntax, src, "expr"))}</code>`,
    s: (src) => `<code>${esc(inSyntax(syntax, src, "stmts"))}</code>`,
    code: (src) => `<pre>${esc(inSyntax(syntax, src, "program"))}</pre>`,
    tab: (id, label) => `<a href="#" data-tab-link="${id}">${esc(label)}</a>`,
    console: (src, kind = "query") => {
      const text = inSyntax(syntax, src, kind);
      return `<button class="linkish mono" data-console="${esc(text)}" title="Put this in the console">${esc(text)}</button>`;
    },
  };
}

// ---------- checks ----------

/** What a task's check can ask about the program as it runs now. */
export interface Ctx {
  /** The program compiled and ran without errors. */
  ok: boolean;
  /** The query (default syntax) has an answer at the last tick, or at `tick`. */
  has(q: string, tick?: number): boolean;
  /** The query has an answer at some tick. */
  ever(q: string): boolean;
  /** An expression's value at the last tick, or undefined if it fails. */
  value(expr: string): Value | undefined;
  /** Some `show` printed exactly this. */
  shown(text: string): boolean;
  effects: Effect[];
  /** Some tick was rolled back by a `never`. */
  rejected: boolean;
  /** Some tick reported a `warn`. */
  warned: boolean;
  watches: number;
  whens: number;
  /** The program's test results (run on demand), or null if it has none. */
  tests(): TestResult[] | null;
  /** Lines typed into the console. */
  typed: string[];
  lookedUp(rel: string): boolean;
  /** The id of the chosen syntax preset ("custom" for a mix). */
  syntaxName: string;
}

export function makeCtx(prog: CompiledProgram | null, rt: Runtime | null, ok: boolean, typed: string[], syntax: Syntax): Ctx {
  const last = rt ? rt.history.length - 1 : -1;
  const has = (q: string, tick = last): boolean => {
    if (!rt || tick < 0) return false;
    try { return rt.queryItems(DEFAULT_SYNTAX.parseQuery(q), tick).rows.length > 0; } catch { return false; }
  };
  let tests: TestResult[] | null | undefined;
  return {
    ok: ok && !!rt,
    has,
    ever: (q) => !!rt && rt.history.some((r) => has(q, r.tick)),
    value: (expr) => {
      if (!rt || last < 0) return undefined;
      try { return rt.evalItem(DEFAULT_SYNTAX.parseExpr(expr), last); } catch { return undefined; }
    },
    shown: (text) => !!rt && rt.shows.some((s) => !s.error && s.text === text),
    effects: rt ? rt.history.flatMap((r) => r.effects) : [],
    rejected: !!rt && rt.history.some((r) => r.rejected),
    warned: !!rt && rt.history.some((r) => r.violations.some((v) => v.level === "warn")),
    watches: prog?.watches.length ?? 0,
    whens: prog?.whens.length ?? 0,
    tests: () => {
      if (tests === undefined) {
        try { tests = prog && prog.tests.length ? runTests(prog) : null; } catch { tests = null; }
      }
      return tests;
    },
    typed,
    lookedUp: (rel) => typed.some((line) => {
      try {
        const e = syntax.parseExpr(line);
        return e.k === "lookup" && e.rel === rel;
      } catch { return false; }
    }),
    syntaxName: syntax.name,
  };
}

/** Did the user type a console line of this kind into the console? */
function typedQuery(c: Ctx, rel: string, why = false): boolean {
  return c.typed.some((t) => {
    const line = t.trim();
    const m = /^why(\s+not)?\s+(.*)$/.exec(line);
    if (why !== !!m) return false;
    return new RegExp(`\\b${rel}\\b`).test(m ? m[2] : line);
  });
}

// ---------- lessons ----------

/** Code that solves a task: added to the end of the program, typed into the console, or replacing a declaration. */
export type Answer =
  | { add: string }
  | { console: string; kind?: "query" | "stmts" | "expr" | "why" }
  | { replace: string; with: string };

export interface Task {
  text: (f: Fmt) => string;
  /** Without a check, a task is a suggestion to try, not something to tick off. */
  check?: (c: Ctx) => boolean;
  hint?: (f: Fmt) => string;
  answer?: Answer[];
}

export type Part = "start" | "fun" | "logic" | "obj" | "react" | "more";
export const PARTS: Record<Part, string> = {
  start: "Getting started", fun: "Functional", logic: "Logic", obj: "Objects", react: "Reactive", more: "More",
};

export interface Lesson {
  id: string;
  part: Part;
  title: string;
  /** The lesson's explanation, as HTML. */
  body: (f: Fmt) => string;
  /** Starting code, in the default syntax. */
  code: string;
  tasks: Task[];
  /** Inspector tab to show when the lesson opens. */
  tab?: string;
  /** The starter code has an error on purpose. */
  broken?: boolean;
  /** Shown under the tasks: what to take away. */
  recap?: (f: Fmt) => string;
}

const n = (v: Value | undefined) => (typeof v === "number" ? v : NaN);

export const LESSONS: Lesson[] = [
  // ───────────────────────── getting started ─────────────────────────
  {
    id: "welcome",
    part: "start",
    title: "Welcome to Floor",
    tab: "tick",
    body: (f) => `
<p>Floor mixes four ways of programming, and gives each one the job it is best at:</p>
<ul class="paradigms">
  <li><span class="p-fun">Functional</span> for computing values: pure functions, no changes.</li>
  <li><span class="p-logic">Logic</span> for knowledge: facts in tables, and rules that derive more facts.</li>
  <li><span class="p-obj">Objects</span> include immutable records and actors that own state and receive messages.</li>
  <li><span class="p-react">Reactive</span> for time: the program moves in steps called <em>ticks</em>, and keeps everything up to date.</li>
</ul>
<p>The code in the editor is a working program. It runs again as you type, so there is no Run button.
${f.kw("show")} prints a value in the <strong>Output</strong> panel under the editor when the program loads.</p>
<p>The panels can be resized: drag the bars between them, or use <strong>Write</strong>, <strong>Balanced</strong> and <strong>Run</strong> at the top to switch between a big editor and a big inspector.</p>`,
    code: `// Lesson 1. These first two lines are comments.
// show prints a value in the Output panel.
show "Hello, Floor"
show 1 + 2 * 3
show "1 + 2 is {1 + 2}"     // The result is filled in for us
`,
    tasks: [
      {
        text: (f) => `Add a line that shows the number <code>42</code>, computed any way you like, e.g. ${f.e("6 * 7")}.`,
        check: (c) => c.shown("42"),
        answer: [{ add: "show 6 * 7" }],
      },
      {
        text: () => `Break something on purpose: delete a closing <code>"</code>. The line turns red and the error appears above the inspector, with a button that jumps to the line. Put it back when you're done.`,
      },
    ],
    recap: () => `A program is a list of declarations, in any order. Each one starts with a keyword that says what it is.`,
  },

  // ───────────────────────── functional ─────────────────────────
  {
    id: "functions",
    part: "fun",
    title: "Values and pure functions",
    body: (f) => `
<p>Values in Floor never change: numbers, strings, lists ${f.e("[1, 2, 3]")}, records ${f.e(`{name: "Ana", age: 31}`)}. To "change" a value you make a new one.</p>
<p>${f.kw("fn")} declares a function. A function is <em>pure</em>: it only computes its result from its arguments. It can't read the facts, the clock or any actor, so the same arguments always give the same answer.</p>
<p>${f.e("x => x * 2")} is a function with no name (a lambda). ${f.syntax.options.lisp ? `${f.e("map(xs, f)")} applies the function ${f.e("f")} to each element of ${f.e("xs")}.` : `${f.e("xs.map(f)")} is just another way to write ${f.e("map(xs, f)")}, so calls chain from left to right.`}</p>`,
    code: `fn square(x) is x * x
fn hypot(a, b) is sqrt(square(a) + square(b))
show hypot(3, 4)

// Lists, and functions as values
show [1, 2, 3].map(x => x * 2)
show [1, 2, 3, 4, 5].filter(x => x % 2 = 1).sum()

// A list comprehension: every x * x, for x from 1 to 5, where x > 2
show [x * x for x in range(1, 6) if x > 2]

// Records are values too. ... copies one with some fields changed.
fn ana() is {name: "Ana", age: 31}
show {...ana(), age: 32}
`,
    tasks: [
      {
        text: (f) => `Write a function <code>double</code> that doubles a number, and show ${f.e("double(21)")}.`,
        check: (c) => n(c.value("double(21)")) === 42 && c.shown("42"),
        answer: [{ add: "fn double(x) is x * 2\nshow double(21)" }],
      },
      {
        text: (f) => `Show the sum of the squares of the numbers 1 to 10 (it's <code>385</code>). Hint: ${f.e("range(1, 11)")} counts from 1 up to, but not including, 11.`,
        check: (c) => c.shown("385"),
        answer: [{ add: "show range(1, 11).map(square).sum()" }],
      },
    ],
    recap: () => `Functions are the maths of a Floor program. Everything that changes over time lives somewhere else, which is what the next lessons are about.`,
  },
  {
    id: "types",
    part: "fun",
    title: "Types and pattern matching",
    body: (f) => `
<p>${f.kw("type")} declares a value that is one of several shapes. Each shape has a capitalised name and can carry values: ${f.e("Circle(1)")}, ${f.e("Rect(2, 3)")}.</p>
<p>${f.kw("match")} looks at a value, picks the first case whose pattern fits, and names its parts. ${f.kw("wild")} fits anything.</p>
<p>The type below has a <code>Square</code> shape that <code>area</code> doesn't handle yet. The program still runs, but Floor shows a <strong>warning</strong> above the inspector.</p>`,
    code: `type Shape is Circle(r) | Rect(w, h) | Square(side)

fn area(s) is match s {
  Circle(r) => 3.14 * r * r,
  Rect(w, h) => w * h,
}

show [Circle(1), Rect(2, 3)].map(area)

// The built-in Option type: Some(value) or None
fn describe(o) is match o {
  Some(x) => "found {x}",
  None => "nothing",
}
show describe([5, 7].first())
show describe([].first())
`,
    tasks: [
      {
        text: (f) => `Add the missing case to <code>area</code>, so ${f.e("area(Square(3))")} is <code>9</code>. The warning goes away.`,
        check: (c) => n(c.value("area(Square(3))")) === 9,
        answer: [{
          replace: `fn area(s) is match s {
  Circle(r) => 3.14 * r * r,
  Rect(w, h) => w * h,
}`,
          with: `fn area(s) is match s {
  Circle(r) => 3.14 * r * r,
  Rect(w, h) => w * h,
  Square(side) => side * side,
}`,
        }],
      },
      {
        text: (f) => `Show the total area of ${f.e("[Circle(1), Rect(2, 3), Square(3)]")}.`,
        check: (c) => c.shown("18.14"),
        answer: [{ add: "show [Circle(1), Rect(2, 3), Square(3)].map(area).sum()" }],
      },
    ],
  },

  // ───────────────────────── logic ─────────────────────────
  {
    id: "facts",
    part: "logic",
    title: "Facts and rules",
    tab: "state",
    body: (f) => `
<p>This is where Floor keeps what it knows. A <em>relation</em> is a table, and each row is a <em>fact</em>. ${f.q(`parent("Ada", "Ben")`)} is one row of the table <code>parent</code>. Open the ${f.tab("state", "State")} tab to see the tables.</p>
<p>A ${f.kw("rule")} says how to derive new facts from others. Read</p>
${f.code(`rule grandparent(g, c) if parent(g, p), parent(p, c)`)}
<p>as "<em>g</em> is a grandparent of <em>c</em> if <em>g</em> is a parent of some <em>p</em>, and that <em>p</em> is a parent of <em>c</em>". Lowercase names are variables. A variable that appears twice must have the same value both times, which joins the two rows.</p>
<p>You never update <code>grandparent</code> yourself. Add a ${f.kw("fact")} and every rule that depends on it follows.</p>`,
    code: `fact parent("Ada", "Ben"), parent("Ada", "Cleo")
fact parent("Ben", "Dan"), parent("Cleo", "Eve")

rule grandparent(g, c) if parent(g, p), parent(p, c)
`,
    tasks: [
      {
        text: (f) => `Give Dan a child called Finn. Then check the State tab: ${f.q(`grandparent("Ben", "Finn")`)} appears without you writing it.`,
        check: (c) => c.has(`grandparent("Ben", "Finn")`),
        answer: [{ add: `fact parent("Dan", "Finn")` }],
      },
      {
        text: (f) => `Write a rule ${f.q("sibling(a, b)")}: two people with the same parent. Make sure nobody is their own sibling (${f.e("a != b")}).`,
        check: (c) => c.has(`sibling("Ben", "Cleo")`) && !c.has("sibling(x, x)"),
        hint: (f) => `Join two ${f.q("parent(p, _)")} rows on the same <code>p</code>.`,
        answer: [{ add: `rule sibling(a, b) if parent(p, a), parent(p, b), a != b` }],
      },
    ],
    recap: () => `Facts are what is true; rules are what follows from them. The order of rules, and of the parts of a rule, never matters.`,
  },
  {
    id: "queries",
    part: "logic",
    title: "Recursion, queries and why",
    tab: "watches",
    body: (f) => `
<p>A relation can be defined by more than one rule, and a rule can use its own relation. These two rules say an ancestor is a parent, or a parent of an ancestor:</p>
${f.code(`rule ancestor(a, d) if parent(a, d)
rule ancestor(a, d) if parent(a, m), ancestor(m, d)`)}
<p>Floor keeps applying them until nothing new appears, and this always finishes.</p>
<p>A rule's body is a <em>query</em>, like ${f.q("parent(a, m), ancestor(m, d)")}. It asks for every combination of values that makes it true. Put a constant in any position, and a variable in the others, so one relation answers questions in every direction: ${f.q(`ancestor("Ada", d)`)} or ${f.q(`ancestor(a, "Eve")`)}.</p>
<p>${f.kw("show")} keeps a query's answer in the ${f.tab("watches", "Shown")} tab. The <strong>console</strong> under the Output runs a query once.</p>`,
    code: `fact parent("Ada", "Ben"), parent("Ada", "Cleo")
fact parent("Ben", "Dan"), parent("Cleo", "Eve"), parent("Eve", "Finn")

rule ancestor(a, d) if parent(a, d)
rule ancestor(a, d) if parent(a, m), ancestor(m, d)

show ancestor("Ada", descendant)
`,
    tasks: [
      {
        text: (f) => `In the console, ask who Finn's ancestors are: ${f.console(`ancestor(who, "Finn")`)}. (Click it to fill the console, then press Enter.)`,
        check: (c) => typedQuery(c, "ancestor"),
        answer: [{ console: `ancestor(who, "Finn")` }],
      },
      {
        text: (f) => `Add a second ${f.kw("show")}, for every pair of ancestor and descendant.`,
        check: (c) => c.watches >= 2,
        answer: [{ add: `show ancestor(a, d)` }],
      },
      {
        text: (f) => `Ask <em>why</em> Ada is Finn's ancestor: type ${f.console(`why ancestor("Ada", "Finn")`, "why")}, or click a row in the Shown tab. The ${f.tab("why", "Why")} tab shows the rule, the values of its variables, and the facts it used, all the way down.`,
        check: (c) => typedQuery(c, "ancestor", true),
        answer: [{ console: `why ancestor("Ada", "Finn")`, kind: "why" }],
      },
    ],
  },
  {
    id: "negation",
    part: "logic",
    title: "Not, and counting",
    tab: "state",
    body: (f) => `
<p>${f.q(`not parent(p, _)`)} holds when there is <em>no</em> matching row: <code>p</code> has no children. The ${f.kw("wild")} means "any value, I don't need it". Every other variable in a ${f.kw("not")} must get its value from the rest of the rule.</p>
<p>To count or add up, collect a list with a comprehension and apply a function to it. ${f.e(`[c for parent(p, c)]`)} is "every <code>c</code> such that ${f.q("parent(p, c)")}". So</p>
${f.code(`rule kids(p, n) if person(p), n = len([c for parent(p, c)])`)}
<p>counts each person's children.</p>
<p>Floor makes sure a rule never depends on the absence or the count of its own result, so answers can't flip back and forth.</p>`,
    code: `fact parent("Ada", "Ben"), parent("Ada", "Cleo")
fact parent("Ben", "Dan"), parent("Cleo", "Eve"), parent("Eve", "Finn")

rule person(p) if parent(p, _)
rule person(p) if parent(_, p)

rule childless(p) if person(p), not parent(p, _)
rule kids(p, n) if person(p), n = len([c for parent(p, c)])

rule ancestor(a, d) if parent(a, d)
rule ancestor(a, d) if parent(a, m), ancestor(m, d)
`,
    tasks: [
      {
        text: (f) => `Write a rule ${f.q("family_size(p, n)")}: how many descendants each person has. Ada has 5.`,
        check: (c) => c.has(`family_size("Ada", 5)`) && c.has(`family_size("Finn", 0)`),
        hint: (f) => `Like <code>kids</code>, but count ${f.q("ancestor(p, d)")}.`,
        answer: [{ add: `rule family_size(p, n) if person(p), n = len([d for ancestor(p, d)])` }],
      },
      {
        text: (f) => `Write a rule ${f.q("founder(p)")}: a person with no parent. Only Ada is one.`,
        check: (c) => c.has(`founder("Ada")`) && !c.has(`founder("Ben")`),
        answer: [{ add: `rule founder(p) if person(p), not parent(_, p)` }],
      },
    ],
  },

  // ───────────────────────── objects ─────────────────────────
  {
    id: "actors",
    part: "obj",
    title: "Actors and messages",
    tab: "state",
    body: (f) => `
<p>Facts and functions don't change. Things that do change are <em>actors</em>. An ${f.kw("actor")} declaration is like a class: it lists the actor's ${f.kw("state")} and how it handles each message (${f.kw("on")}).</p>
<p>${f.kw("spawn")} creates one, with a name that starts with <code>@</code>. ${f.s(`@clicks <- add(5)`)} sends it a message. Only the actor itself can change its state, with ${f.kw("assign")}; everyone else has to ask.</p>
<p><code>at</code> <code>N</code> is input from the outside world at <em>tick</em> N: a step in time. Use the <strong>timeline</strong> above the inspector (or the arrow keys) to step through the ticks and watch <code>count</code> in the State tab.</p>
<p>Everything in an actor is private until ${f.kw("pub")} makes it public. Public state can be read by rules, never changed: ${f.q(`Counter.count(c, n)`)} is a relation with one row per counter. A public message can be sent by anyone, a private one only by the actor to itself.</p>`,
    code: `actor Counter(name) {
  pub state count is 0
  pub on add(n) { count := count + n }
  pub on reset() { count := 0 }
}

spawn @clicks is Counter("clicks")

at 1 { @clicks <- add(1) }
at 2 { @clicks <- add(5) }

rule big(c) if Counter.count(c, n), n >= 10
`,
    tasks: [
      {
        text: () => `Add a third tick that adds 10. <code>count</code> ends at 16, and <code>big</code> gets a row.`,
        check: (c) => c.ever(`Counter.count(@clicks, 16)`) && c.ever("big(@clicks)"),
        answer: [{ add: `at 3 { @clicks <- add(10) }` }],
      },
      {
        text: (f) => `Send a message from the console: ${f.console(`@clicks <- reset()`, "stmts")}. It runs one more tick, and the console keeps it: when you edit the code, it is sent again.`,
        check: (c) => c.typed.some((t) => /reset/.test(t)) && c.has(`Counter.count(@clicks, 0)`),
        answer: [{ console: `@clicks <- reset()`, kind: "stmts" }],
      },
      {
        text: () => `Spawn a second counter, <code>@taps</code>, and send it a message at tick 2. Both appear in the State tab.`,
        check: (c) => c.has(`Counter.count(@taps, n), n > 0`),
        answer: [{ add: `spawn @taps is Counter("taps")\nat 2 { @taps <- add(2) }` }],
      },
    ],
  },
  {
    id: "ticks",
    part: "obj",
    title: "Ticks: how time moves",
    tab: "tick",
    body: (f) => `
<p>Everything that happens, happens in a tick. In each one:</p>
<ol class="steps">
  <li><code>at</code> blocks for this tick run.</li>
  <li>Messages are delivered. Each handler sees the world as it was at the start of the tick, and what is its actor's own as the last message left it.</li>
  <li>All the changes are applied together: state, ${f.kw("insert")}ed and ${f.kw("retract")}d facts.</li>
  <li>Rules are brought up to date.</li>
  <li>Messages sent during the tick wait for the <em>next</em> one.</li>
</ol>
<p>So two players hitting a ball back and forth take one tick per hit. ${f.kw("insert")} adds a row to a table of the actor's own (here, each player's hits, and when: ${f.kw("now")} is the current tick). Rules read it as ${f.q("Player.hit(p, t)")}, with the player first. ${f.kw("emit")} sends something to the outside world; the playground prints it in the Output.</p>
<p>Click a tick in the timeline: the ${f.tab("tick", "Tick")} tab lists the messages it delivered and what changed.</p>`,
    code: `actor Player(name) {
  pub state hits is 0
  pub relation hit(tick)
  pub on ball(from, n) {
    hits := hits + 1
    insert hit(now)
    emit print("{name} hits the ball ({n})")
    if n < 5 { from <- ball(self, n + 1) }
  }
}

spawn @ana is Player("Ana")
spawn @ben is Player("Ben")

at 1 "Serve" { @ben <- ball(@ana, 1) }
`,
    tasks: [
      { text: () => `Step through ticks 1 to 5. Each tick delivers one message, and each message sends the next one.` },
      {
        text: (f) => `Serve again at tick 10, this time from Ben to Ana. ${f.e("len([t for Player.hit(p, t)])")} becomes 10.`,
        check: (c) => n(c.value("len([t for Player.hit(p, t)])")) === 10,
        answer: [{ add: `at 10 "Second serve" { @ana <- ball(@ben, 1) }` }],
      },
      {
        text: (f) => `Write a rule ${f.q("leading(p)")} for the player with the most hits. ${f.e("max(xs)")} gives the largest number in a list.`,
        check: (c) => c.has("leading(p)") && !c.has("leading(p), Player.hits(p, h), Player.hits(_, h2), h2 > h"),
        answer: [{ add: `rule leading(p) if Player.hits(p, h), h = max([x for Player.hits(_, x)])` }],
      },
    ],
  },

  // ───────────────────────── reactive ─────────────────────────
  {
    id: "when",
    part: "react",
    title: "Reacting to change",
    tab: "tick",
    body: (f) => `
<p>A rule always describes the present. To <em>do</em> something when a rule becomes true, use ${f.kw("when")}:</p>
${f.code(`when full(t) { emit print("{t} is full") }`)}
<p>It fires once, at the tick its query <em>becomes</em> true, not again while it stays true. If it stops being true and later becomes true again, it fires again.</p>
<p>A reaction can read facts, send messages and emit, but it can't change facts or state itself. To change something, it asks the actor that owns it, with a message that arrives next tick.</p>`,
    code: `actor Tank(name) {
  pub state level is 0
  pub on fill(n) { level := level + n }
  pub on drain() { level := 0 }
}
spawn @tank is Tank("tank")

rule full(t) if Tank.level(t, l), l >= 10
when full(t) { emit print("{t} is full") }

at 1 { @tank <- fill(5) }
at 2 { @tank <- fill(5) }
at 3 { @tank <- fill(5) }
at 4 { @tank <- fill(5) }
at 5 { @tank <- fill(5) }
`,
    tasks: [
      { text: () => `Look at the Output: the tank is full from tick 2 on, but the message appears only once.` },
      {
        text: (f) => `Make the tank empty itself: add a ${f.kw("when")} that sends ${f.e("drain()")} to a full tank. It should be full twice, and print twice.`,
        check: (c) => c.effects.filter((e) => e.name === "print").length === 2 && c.ever("full(@tank)") && !c.has("full(@tank)"),
        hint: (f) => `The message is ${f.s("t <- drain()")}.`,
        answer: [{ add: `when full(t) { t <- drain() }` }],
      },
    ],
    recap: (f) => `Rules keep facts up to date; ${f.kw("when")} turns a change into an action; actors make the change. Those are the three parts of every reactive Floor program.`,
  },
  {
    id: "checks",
    part: "react",
    title: "Rules that must hold",
    tab: "tick",
    body: (f) => `
<p>${f.kw("never")} names something that must not happen. If a tick would make its query true, the whole tick is <em>rolled back</em>: its state changes, facts, messages and effects are all undone, as if it never happened. Time still moves on.</p>
<p>${f.kw("warn")} only reports. Both fill in <code>{names}</code> in the message from the query's variables.</p>
<p>Here, the withdrawal at tick 2 would leave the account below zero. Click tick 2 in the timeline: it is marked <em>rejected</em>.</p>`,
    code: `actor Account(owner) {
  pub state balance is 0
  pub on deposit(n) { balance := balance + n }
  pub on withdraw(n) { balance := balance - n }
}
spawn @acct is Account("Ana")

never "{who} would be overdrawn ({b})" if Account.balance(who, b), b < 0

at 1 { @acct <- deposit(10) }
at 2 { @acct <- withdraw(25) }
at 3 { @acct <- withdraw(5) }
`,
    tasks: [
      {
        text: (f) => `Add a ${f.kw("warn")} for an account whose balance is below 6. It appears at tick 3, and the timeline marks it.`,
        check: (c) => c.warned,
        answer: [{ add: `warn "{who} is running low ({b})" if Account.balance(who, b), b < 6` }],
      },
      {
        text: (f) => `Ask why the balance is 5 at the end: ${f.console("why Account.balance(@acct, 5)", "why")}. The Why tab names the messages that changed it.`,
        check: (c) => typedQuery(c, "balance", true),
        answer: [{ console: "why Account.balance(@acct, 5)", kind: "why" }],
      },
    ],
  },

  // ───────────────────────── more ─────────────────────────
  {
    id: "keys",
    part: "more",
    title: "Keys, lookups and types",
    tab: "state",
    body: (f) => `
<p>A ${f.kw("rel")} declaration names a relation's columns, and can say what each one holds:</p>
${f.code("relation price(item: String key, cents: Number)")}
<p>Inside an actor it is a table of the actor's own, as <code>stock</code> is here. Only the shop can change it, and rules read it as ${f.q("Shop.stock(s, item, qty)")}, with the shop first. Facts outside actors are the <em>world</em>: every actor can read them, and none can change them.</p>
<p>Types are optional. Floor infers them anyway (the State tab shows them under the column names), but a declared one is checked strictly.</p>
<p>${f.kw("key")} means one row per item. Inserting a row for an item that is already there replaces it, so the table works like a dictionary. ${f.e(`Shop.stock[@shop, "apple"]`)} looks a row up: ${f.e("Some(3)")}, or ${f.e("None")} if there is none. Use ${f.e(`Shop.stock[@shop, "apple"].getOr(0)`)} to give a default.</p>`,
    code: `fact Shop.stock(@shop, "apple", 3), Shop.stock(@shop, "pear", 1)

actor Shop() {
  pub relation stock(item: String key, qty: Number)
  pub on sell(item: String) {
    let q is stock[item].getOr(0)
    if q > 0 { insert stock(item, q - 1) } else { emit print("Out of {item}") }
  }
}
spawn @shop is Shop()

at 1 { @shop <- sell("pear") }
at 2 { @shop <- sell("pear") }
`,
    tasks: [
      {
        text: (f) => `Look up the apples in the console: ${f.console(`Shop.stock[@shop, "apple"]`, "expr")}.`,
        check: (c) => c.lookedUp("Shop.stock"),
        answer: [{ console: `Shop.stock[@shop, "apple"]`, kind: "expr" }],
      },
      {
        text: () => `Sell two apples, at ticks 3 and 4. The apple row is replaced each time: <code>3</code>, then <code>2</code>, then <code>1</code>.`,
        check: (c) => c.has(`Shop.stock(@shop, "apple", 1)`),
        answer: [{ add: `at 3 { @shop <- sell("apple") }\nat 4 { @shop <- sell("apple") }` }],
      },
      { text: (f) => `Try sending a number instead of a name: ${f.s("@shop <- sell(5)")}. The message is <em>refused</em>, because the handler says <code>item: String</code>.` },
    ],
  },
  {
    id: "effects",
    part: "more",
    title: "Effects: who may do what",
    broken: true,
    tab: "tick",
    body: (f) => `
<p>An <em>effect</em> is anything code does besides compute a value. Each place in a program allows some effects and not others, so you can always see where a program goes from computing to changing things:</p>
<table class="effects">
  <tr><th>Place</th><th>May</th></tr>
  <tr><td>${f.kw("fn")}</td><td>compute a value, nothing else</td></tr>
  <tr><td>${f.kw("rule")}, ${f.kw("never")}, ${f.kw("show")}</td><td>+ read facts</td></tr>
  <tr><td>${f.kw("when")}, the console</td><td>+ send messages and emit</td></tr>
  <tr><td>${f.kw("on")} (handlers), <code>at</code></td><td>+ change the actor's own state and tables (<code>at</code>: any facts)</td></tr>
</table>
<p>This program doesn't run: <code>loans_of</code> reads a relation, and functions are pure unless they say otherwise. Read the error above the inspector.</p>`,
    code: `relation loan(title, who)
fact loan("Dune", "Ana"), loan("Emma", "Ana"), loan("Ubik", "Ben")

fn loans_of(who) is len([t for loan(t, who)])

rule busy(who) if loan(_, who), loans_of(who) >= 2
`,
    tasks: [
      {
        text: (f) => `Fix it: write <code>${f.syntax.options.lisp ? "(! reads)" : "! reads"}</code> after the function's parameters, to declare that it reads facts. Then <code>busy</code> holds for Ana.`,
        check: (c) => c.ok && c.has(`busy("Ana")`),
        answer: [{ replace: "fn loans_of(who) is len([t for loan(t, who)])", with: "fn loans_of(who) ! reads is len([t for loan(t, who)])" }],
      },
      { text: (f) => `Now try to use <code>loans_of</code> in a pure function, e.g. ${f.code(`fn total() is loans_of("Ana") + loans_of("Ben")`)} Floor refuses, and says why.` },
    ],
  },
  {
    id: "tests",
    part: "more",
    title: "Tests about time",
    tab: "tests",
    body: (f) => `
<p>A ${f.kw("test")} block makes claims about the program's timeline, and the ${f.tab("tests", "Tests")} tab checks them as you type.</p>
<ul>
  <li>${f.kw("expect")} checks that a query holds at the last tick. Add ${f.kw("not")} to check that it has no answer there.</li>
  <li>Add <code>at 3</code> to check tick 3, or <code>at t</code> to ask <em>when</em>: <code>t</code> is a name like any other.</li>
  <li>${f.kw("without")} runs the program without the input at a given tick: "what if this never happened?"</li>
  <li>A test can also have a setup of its own: facts, actors and <code>at</code> blocks inside it are there for that test only.</li>
</ul>`,
    code: `actor Counter(name) {
  pub state count is 0
  pub on add(n) { count := count + n }
}
spawn @clicks is Counter("clicks")

at 1 { @clicks <- add(1) }
at 2 { @clicks <- add(5) }

test "the clicks add up" {
  expect Counter.count(@clicks, 6)
}
`,
    tasks: [
      {
        text: () => `In the same test, expect the count to be <code>1</code> at tick 1.`,
        check: (c) => !!c.tests()?.every((t) => t.passed) && (c.tests() ?? []).some((t) => t.expects.length >= 2),
        answer: [{
          replace: `test "the clicks add up" {
  expect Counter.count(@clicks, 6)
}`,
          with: `test "the clicks add up" {
  expect Counter.count(@clicks, 6)
  expect Counter.count(@clicks, 1) at 1
}`,
        }],
      },
      {
        text: (f) => `Add a test that uses ${f.kw("without")}: without tick 2, the count ends at 1.`,
        check: (c) => !!c.tests()?.every((t) => t.passed) && (c.tests() ?? []).some((t) => t.expects.some((e) => e.without.length > 0)),
        answer: [{ add: `test "tick 2 matters" {
  without at 2 {
    expect Counter.count(@clicks, 1)
  }
}` }],
      },
      {
        text: (f) => `Now one with its own setup: inside a test, ${f.kw("spawn")} a counter called <code>@taps</code>, send it <code>add(3)</code> at tick 1, and expect <code>3</code>. The program itself stays as it was.`,
        check: (c) => !!c.tests()?.every((t) => t.passed) && (c.tests() ?? []).some((t) => t.expects.some((e) => e.src.includes("@taps"))) && !c.has(`Counter.count(@taps, n)`),
        answer: [{ add: `test "a counter of its own" {
  spawn @taps is Counter("taps")
  at 1 { @taps <- add(3) }
  expect Counter.count(@taps, 3)
}` }],
      },
    ],
  },
  {
    id: "syntax",
    part: "more",
    title: "Syntax is a choice",
    tab: "syntax",
    body: (f) => `
<p>What a Floor program means is kept apart from how it is written. The ${f.tab("syntax", "Syntax")} tab rewrites your code in another notation: like Lisp, Python, JavaScript, Ruby, Haskell, or the original Floor with Prolog-style rules. Lisp uses fixed notation; the other presets let you change one feature at a time. Floor checks the rewritten program is the same program.</p>
<p>The tutorial follows your choice: every code sample in it, and every lesson's code, is shown in the syntax you pick. You are reading the <strong>${esc(f.syntax.name === "custom" ? "custom" : f.syntax.name)}</strong> syntax now.</p>`,
    code: `type Mood is Calm | Angry(at)

actor Person(name) {
  pub state mood is Calm
  pub on insult(by) { mood := Angry(by) }
}
spawn @ana is Person("Ana")
spawn @ben is Person("Ben")

rule angry_at(a, b) if Person.mood(a, Angry(b))
when angry_at(a, b) { emit print("{a} is angry at {b}") }

at 1 { @ana <- insult(@ben) }
`,
    tasks: [
      {
        text: () => `Pick another starting point in the Syntax tab, and see how the code and this lesson change.`,
        check: (c) => c.syntaxName !== "recommended",
      },
      { text: () => `Go back to any earlier lesson: it is shown in the new syntax too. Switch back to <strong>Recommended</strong> whenever you like.` },
    ],
  },
  {
    id: "together",
    part: "more",
    title: "All four together",
    tab: "state",
    body: (f) => `
<p>Here is a small story that uses every part: a ${f.kw("type")} and a pure function for moods, actors for characters, rules for who is together, and a ${f.kw("when")} that spreads a rumour whenever two people meet.</p>
<p>Each <code>at</code> block is a scene. Consequences ripple forward: delete a scene and the later ticks change on their own. The timeline marks them with a dot.</p>
<p>Next: the full <a href="#story" data-example="story">Lighthouse story</a>, the other examples in the menu at the top, or the ${f.tab("guide", "Guide")} tab, which has the whole language on one page.</p>`,
    code: `type Mood is Calm | Worried
fn hear(mood, news) is if news = "storm" then Worried else mood

actor Villager(name) {
  pub state place is "{name}'s house"
  pub state mood is Calm
  pub relation knows(news)
  pub on go(to) { place := to }
  pub on learn(news) {
    insert knows(news)
    mood := hear(mood, news)
  }
}
spawn @ana is Villager("Ana")
spawn @ben is Villager("Ben")
spawn @cy is Villager("Cy")

rule together(a, b) if Villager.place(a, p), Villager.place(b, p), a != b

when together(a, b), Villager.knows(a, news), not Villager.knows(b, news) { b <- learn(news) }

at 1 "Ana hears the forecast" { @ana <- learn("storm") }
at 2 "Market day" { @ana <- go("market")  @ben <- go("market") }
at 4 "Ben visits Cy" { @ben <- go("Cy's house") }

show Villager.mood(who, Worried)
`,
    tasks: [
      {
        text: () => `Watch the rumour spread in the Shown tab: Ana at tick 1, Ben at tick 3, Cy at tick 5.`,
      },
      {
        text: () => `Delete the market scene (tick 2). Neither Ben nor Cy ever hears, and the timeline shows which ticks your edit changed.`,
        check: (c) => c.ok && !c.has("Villager.mood(@cy, Worried)") && c.has("Villager.mood(@ana, Worried)"),
        answer: [{ replace: `at 2 "Market day" { @ana <- go("market")  @ben <- go("market") }\n`, with: "" }],
      },
    ],
    recap: () => `That's the core of Floor: values and functions compute, facts and rules know, actors change, and ticks and reactions move time forward. The rest of the language builds on those.`,
  },
];

export const lessonIndex = (id: string) => LESSONS.findIndex((l) => l.id === id);

/** The answer's code as it should be shown, in the chosen syntax. */
export function answerText(a: Answer, syntax: Syntax): { kind: "add" | "console" | "replace"; text: string } {
  if ("add" in a) return { kind: "add", text: inSyntax(syntax, a.add, "program") };
  if ("console" in a) return { kind: "console", text: inSyntax(syntax, a.console, a.kind ?? "query") };
  return { kind: "replace", text: a.with ? inSyntax(syntax, a.with, "program") : "" };
}

// ---------- running a lesson outside the playground (for tests) ----------

/** Compile and run source the way the playground does, then replay console lines. */
export function runSource(src: string, syntax: Syntax, typed: string[] = []): Ctx {
  let prog: CompiledProgram | null = null, rt: Runtime | null = null, ok = true;
  try {
    prog = compile(src, { syntax, effects: "listed" });
    rt = new Runtime(prog);
    rt.run(200);
    if (rt.history.some((r) => r.errors.length)) ok = false;
    for (const line of typed) {
      if (/^why\b/.test(line)) continue;
      let stmts = null;
      try { stmts = syntax.parseStmts(line); } catch { /* a query or an expression */ }
      if (stmts && stmts.some((x) => x.k !== "let")) rt.performStmts(stmts);
    }
  } catch (e) {
    if (!(e instanceof CompileErrors) && !(e instanceof FloorError)) throw e;
    ok = false;
  }
  return makeCtx(prog, rt, ok, typed, syntax);
}

/** Apply every task's answers to a lesson's code (in the default syntax). */
export function solve(lesson: Lesson): { src: string; typed: string[] } {
  let src = lesson.code;
  const typed: string[] = [];
  for (const t of lesson.tasks) {
    for (const a of t.answer ?? []) {
      if ("add" in a) src = src.trimEnd() + "\n" + a.add + "\n";
      else if ("console" in a) typed.push(a.console);
      else {
        if (!src.includes(a.replace)) throw new Error(`lesson ${lesson.id}: answer replaces text that isn't in the code`);
        src = src.replace(a.replace, a.with);
      }
    }
  }
  return { src, typed };
}

/** A stable key for a value, for comparing check results. */
export const valueKey = (v: Value | undefined) => (v === undefined ? "undefined" : key(v));
