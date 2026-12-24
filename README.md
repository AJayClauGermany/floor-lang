# Floor

Floor is a small prototype language for describing a world by its rules, checking what follows and exploring what changes when you vary an assumption. It's meant as a teaching tool, and as a core you can embed in another program. See [what Floor is for](docs/purpose.md) for the motivating examples and design priorities.

Floor combines **functional**, **logic**, **object-oriented** and **reactive** programming. Each paradigm gets the one job it does best, and they all share one model of state: **immutable facts that change only in discrete steps (ticks)**.

| Paradigm | Its job in Floor | What Floor takes | What Floor leaves out |
|---|---|---|---|
| Functional | The maths, and the glue | Immutable values, pure functions, algebraic data types, pattern matching, method-style call chains, closures | Laziness; functions that read state or time |
| Logic | State and knowledge | Facts in relations, Datalog-style rules, aggregation (stratified), negation (well-founded through cycles), queries in any direction, functions as relations that run backwards ([equations](docs/equations.md)), rules that take relations, and a library of them ([relations](docs/language.md#relations-that-take-relations)) | Prolog's cut, clause order, assert/retract during search |
| Object-oriented | Boundaries and side effects | Actors with encapsulated state, message passing, interfaces, polymorphism | Shared mutable fields, inheritance, object graphs as the data model |
| Reactive | Time | Ticks, automatic re-derivation, edge-triggered `when` reactions, live queries as signals | Callbacks and observers that run mid-update |

[Floor defines observable behaviour, not a runtime architecture](docs/purpose.md#language-and-runtime). A runtime chooses how to store tables, schedule actors and track dependencies. The prototype uses an incremental reactive core.

```
  Outside world ──events──▶      Actors       ──effects──▶ Outside world
                               │        ▲
                          new facts   actions (when)
                               ▼        │
        ┌───── Reactive core: derives the consequences of each tick ──────────┐
        │   Facts ──▶ Rules ──▶ Derived facts          (all pure)              │
        │               └──▶ Pure functions                                    │
        └──────────────────────────────────────────────────────────────────────┘
```

## A taste

Floor has two kinds of objects: **records** are immutable values, and **actors** own state that can change between ticks. In the [story example](examples/05-story.floor), characters are actors and their eyewitness reports are records.

In **Recommended**, the default syntax, `is` introduces a definition, `=` tests equality or asks a query to find matching values, and `:=` updates an actor's state. Older code still works: `=` is accepted in definitions and `==` is an alias for `=` in expressions and queries.

<!--
```floor
spawn @ben is Character("Ben")
```
-->

```floor more
type Mood is Calm | Afraid | Angry(at) | Grieving(whom)
type Event is Storm | Threat(by) | Kindness(by) | Loss(of)
record Report(weight: Number, heard: Number)
fn fade(p: Number, age: Number): Number is p / (1 + age / 64)

// Functional: a plot event is a pure function from one mood to the next.
fn feel(mood, event) is match event {
  Storm => if mood = Calm then Afraid else mood,
  Threat(by) => Angry(by),
  Kindness(_) => Calm,
  Loss(of) => Grieving(of),
}

// Actors own their state and their tables. Reports are immutable values.
actor Character(pub name) {
  pub state mood is Calm
  pub state place is "village"
  pub relation went(place, tick)
  pub relation died(tick)
  pub relation evidence(secret, account)
  pub on go(to) { place := to  insert went(to, now) }
  pub on experience(event) { mood := feel(mood, event) }
  pub on learn(secret, teller, p: Number) { insert evidence(secret, Report(p, now)) }
}

// Logic: derived facts. Actor state is visible to rules, read-only.
relation confidence(who, secret, p: max)
rule confidence(c, s, p) if Character.evidence(c, s, Report(initial, heard)), now(t), fade(initial, t - heard, p)
rule knows(c, s) if confidence(c, s, p), p >= 0.5
rule together(a, b) if Character.place(a, p), Character.place(b, p), a != b

// Logic: the story must not contradict itself (rolls the scene back).
never "{who} walks after dying" if Character.died(c, t1), Character.went(c, _, t2), t2 > t1, Character.name(c, who)

// Reactive: secrets spread whenever people meet, scene after scene.
when together(a, b), knows(a, s), not Character.evidence(b, s, _), confidence(a, s, p), Some(teller) = Character.name[a] {
  b <- learn(s, teller, p * 0.75)
}

at "Ben comes to help" { @ben <- go("lighthouse") }
```

Cara witnesses the event with confidence 1. Ben hears it from Ana (0.5625) and Cara (about 0.7385). The strongest report wins. As time passes, confidence falls even though neither report changes. Remove Ben's message in "Ben comes to help" and Dov never learns the secret or threatens him.

Named `at` blocks run in order. The story tests refer to scenes by name, including a second run `without "Ben comes to help"`:

```bash
npm run floor -- examples/05-story.floor --test
```

The [round-trip side story](examples/10-roundtrip.floor) uses `sender <- acknowledged(...)` to reply without passing a return address. Ana changes how she tells the story after Ben replies. Ben counts Dov's retelling as the same evidence, but Cara's independent account raises his confidence. Run `npm run floor -- examples/10-roundtrip.floor --ticks` to follow the messages.

**An actor changes only what is its own**: its `state`, and the relations inside it. Facts outside actors are the world, which no actor changes. Anything else it asks for, with a message. It sees its own changes at once, and everyone else when the tick ends. So you can tell how far a change can reach by looking at where it is written ([who may change what](docs/language.md#who-may-change-what)).

Definitions can come [from other files, and from a standard library](docs/language.md#imports-and-libraries) [Every program has a small prelude; the host decides which libraries are in scope without an import.](docs/language.md#the-standard-library) A definition is private to its file, and an actor's state and messages to the actor, until `pub` makes them public. `unstable_` marks a library that may still change:

```floor sketch
from "players.floor" use Player, standing
from unstable_random use roll

show roll(6, "a seed")    // the same seed always gives the same roll
```

```bash
npm run floor -- examples/14-imports/main.floor
```

Run a program with nothing in scope but the prelude, so that it must import the rest:

```bash
npm run floor -- examples/14-imports/main.floor --env none
```

To see the whole language at a glance, read **[Learn X in Y minutes, where X = Floor](docs/learn.md)**: every part of Floor in one commented program that runs, and the same program in every other syntax.

## Playground

```bash
npm install
```

```bash
npm run dev
```

New to Floor? Click **Tutorial** at the top of the playground. It's a walkthrough of fifteen short lessons, from values and functions through facts and rules, actors and ticks, reactions and checks, to keys, effects, tests and syntax. Each lesson puts runnable code in the editor and gives you tasks that tick themselves off as your program starts doing the right thing, with a hint and an answer for each. Lessons are shown in whichever syntax you choose. It opens on your first visit, and `#learn-<lesson>` links to a lesson (e.g. `#learn-facts`).

You can resize the panels by dragging the bars between them, or with the arrow keys once a bar has focus. Double-click a bar to put it back. **Write** gives you a big editor, **Run** a big inspector and output, and **Balanced** splits them evenly. The playground remembers your sizes.

**A program can have several files.** They are the tabs above the editor: `main.floor` is the program, and **+ File** adds one for it to import from. **Prelude only** runs it without the libraries that are otherwise in scope. An error in another file links to its line there. Start with the **Imports** and **Random** examples.

The playground has an editor coloured by paradigm, a timeline of ticks you can scrub or play, and an inspector with eight tabs:

- **Tick**: messages delivered, effects emitted, checks, reactions that fired, what changed, and how much of the reactive core ran.
- **State**: every actor and relation at that tick, with additions and removals highlighted.
- **Shown**: the queries the program shows (signals), with rows that became true or stopped being true.
- **Why**: why a fact holds at the selected tick, as a tree: the rule, its bindings, and the facts it used, down to the facts the program declared and the messages that inserted or changed them. If the fact doesn't hold, each rule that could give it shows the first part of its body that ruled it out, and why. Click any row in State, Watches or Tick to open it here, or type a fact or a query.
- **Dataflow**: relations as a graph, coloured by which rule groups were skipped, extended incrementally or recomputed.
- **Tests**: the program's `test` blocks, passed or failed, with the reason for each failed `expect` and a link to its line.
- **Syntax**: how the language looks. Pick a preset (Recommended, which is the default, [Subject-first](docs/learn/subject-first.floor), Classic, Python-like, JavaScript-like, Ruby/Elixir-like, Haskell/ML-like, Two-letter, [Lisp](docs/learn/lisp.floor)). Floor rewrites the editor and checks it is still the same program. Lisp uses fixed prefix notation, e.g. `(fn square [x] (* x x))`. The other presets let you customize individual features and keywords.
- **Guide**: the whole language on one page, in the chosen syntax.

The console under the editor runs queries (`knows(who, s)`) and expressions against the selected tick, explains them (`why knows(@ana, s)`), or sends a message (`@ana <- go("cave")`) that runs one more tick. When you edit the code, the program re-runs, your console messages are replayed, and ticks whose outcome changed are marked.

To build a static site run `npm run build` (output in `dist/`). For one self-contained HTML file run `npm run build:single` (output in `dist-single/index.html`). `.github/workflows/pages.yml` deploys `dist/` to GitHub Pages.

## Command line

```bash
npm run floor -- examples/05-story.floor --ticks
```

A file can say which syntax it is written in with front matter at the top, and Floor reads it in that syntax. Without front matter a file is in the latest default syntax; a number pins a version of the default, so the file reads the same if the default changes (see [Front matter](docs/learn.md#front-matter)):

```floor
---
syntax: python      # a preset, or a version of the default syntax: syntax: 3
blocks: braces      # then any single option
---
```

Print a program in another syntax, with front matter naming it, with `--convert <preset>` (`--pin` names the default syntax by its version, `--bare` leaves the front matter out). `--syntax <preset>` reads a file without front matter in another syntax:

```bash
npm run floor -- examples/05-story.floor --convert python
```

Try **Syntax > Binding sigils** in the playground to rewrite a program without changing its meaning. This option is independent of the two-letter `minimal` syntax preset. Set `sigils: minimal` or `sigils: explicit` in front matter, or preview a conversion without changing the source file:

```bash
npm run floor -- examples/10-roundtrip.floor --convert recommended --sigils explicit
```

| `sigils` | Query | Passing a function | Actor state |
|---|---|---|---|
| `current` (default) | `point(x)` | `xs.map(square)` | `n := n + 1` |
| `minimal` | `point(?x)` | `xs.map(&square)` | `n := n + 1` |
| `explicit` | `point(?x)` | `xs.map(&square)` | `$n := $n + 1` |

The two opt-in profiles still accept unmarked names. The printer marks query variables throughout their scope, not parameters or local bindings. `&` marks a named function used as a value, including a computed relation, not a direct call or a stored table. `$` marks actor-owned state, including transition fields, not public queries such as `Counter.n(@ana, ?value)`. Concrete actor identities always use `@`. Use `--sigils` without `--convert` to run a file without front matter in that profile.

Ask why a fact holds, or why nothing matches it, at the last tick:

```bash
npm run floor -- examples/02-logic.floor --why 'generation("Finn", g)'
```

List what each declaration can do besides compute a value, from *pure* through *reads* and *requests* to *changes* (see [Effects](docs/effects.md)):

```bash
npm run floor -- examples/05-story.floor --effects
```

See what the program needs from the program that embeds it (ticks, effect handlers) and what it offers it (messages, shown queries, functions), or the same as a WIT world for WebAssembly components (see [Embedding](docs/embedding.md)):

```bash
npm run floor -- examples/07-embedding.floor --host
```

Compile the functions it can to WebAssembly, see what each imports (a pure function imports nothing), and run with them (`--wasm-out file.wasm` writes the module):

```bash
npm run floor -- examples/06-effects.floor --wasm
```

Run the program's `test` blocks (the exit code is 1 if one fails):

```bash
npm run floor -- examples/05-story.floor --test
```

## Checking and editors

`npm run check` checks files without running them: everything has to compile, and every `test` has to pass. It takes `.floor` files, and Markdown pages with ```` ```floor ```` blocks, so an example in the docs can't go out of date unnoticed. With no paths it checks this README, `docs/` and `examples/`.

```sh
npm run check
npm run check -- docs/language.md examples
```

The same checks run as you type in VSCodium, or any editor with a language server client, along with hover, go to definition, references, outline and completion. `npm run extension` builds the VSCodium extension, and `npm run lsp -- --stdio` starts the server for other editors. See [tooling](docs/tooling.md).

## Embedding

```ts
import { Floor } from "./src/lang/index.ts";

const rt = Floor.start(source, {
  effects: { print: ([msg]) => console.log(msg) }, // effects run after each tick commits
});
rt.watch("total(t)", ({ rows }, tick, { added, removed }) => render(rows)); // called when the answer changes
rt.send("@me", "add", ["apple", 3]);              // an event from the outside world
rt.step();                                         // advance one tick
rt.query("line(item, cost)");                      // query any tick: rt.query(q, tick)
rt.select("line", ["apple", null]);               // match a row without parsing source; null leaves a column open
rt.why("line(item, cost)");                        // why each answer holds; rt.whyNot(q) when there is none
rt.runUntil("total(t), t > 100");                  // run ticks until it has an answer, and say how it ended
rt.history;                                        // every tick: messages, effects, changes, state
```

Time moves only when the host says so. A host can step by hand, or let a driver decide: `onInput` runs a tick when input arrives (inputs sent together share a tick, and the ticks they cause run until quiet), `every` runs one on a timer:

```ts
import { Floor, onInput, hostContract, formatContract, useWasm } from "./src/lang/index.ts";

const rt = Floor.start(source, { effects: { heater: ([room, pct]) => setHeater(room, pct) } }); // an emit of anything else is an error
const host = onInput(rt);
sensor.on("reading", (room, c) => host.send(`@${room}`, "reading", [c]));  // a tick per burst of input
console.log(formatContract(hostContract(rt.prog)));  // what this program needs from its host
useWasm(rt.prog);                                    // run its functions as WebAssembly
```

`npm run component` builds the whole runtime as a WebAssembly component (`component/wit/runtime.wit`) for hosts in other languages. `npm run component -- examples/07-embedding.floor` builds one program as a typed component, whose world is the one `--wit` prints and whose only imports are the program's effects; `component/hosts/thermostat.py` drives it from Python. Add `--check` to either to compare the component with the runtime run directly. [docs/embedding.md](docs/embedding.md) has the research behind all of this.

Programs can be written in any syntax. A program's front matter says which; otherwise pass one to `Floor.start`, `Floor.run` or `compile`. The runtime then reads queries and messages in it too:

```ts
import { Floor, Syntax, preset, convert, readSource, DEFAULT_SYNTAX } from "./src/lang/index.ts";

const python = new Syntax(preset("python"));
const rt = Floor.start(pythonSource, { syntax: python });  // front matter in the source wins
const text = convert(source, DEFAULT_SYNTAX, python, { frontMatter: true });  // same program, other notation
readSource(text).syntax;                                   // the syntax its front matter names
```

## Tests

```bash
npm test
```

`npm run bench` reports how much work the reactive core does on the examples and on a larger synthetic program.

`tests/laws.test.ts` states the properties Floor promises (determinism, atomic ticks, messages to different actors commute, termination, and more; see [docs/foundations.md](docs/foundations.md#part-5-laws)) and checks each one. The suite also covers each paradigm, the tick semantics (snapshot reads, next-tick delivery, rollback, edge-triggered reactions) and the checker's errors. For every example it also checks, at every tick, that incremental evaluation gives exactly the same result as evaluating from scratch. `tests/wasm.test.ts` checks that functions compiled to WebAssembly give every example the same history, that their imports are exactly their effects, and, on random functions, awkward numbers (NaN, -0, infinities) and random strings, lists, records, constructors and closures, that they give exactly the interpreter's answers. `tests/host.test.ts` covers the host contract and the tick drivers. `tests/tutorial.test.ts` runs every tutorial lesson in every syntax preset. It checks that the starter code runs, that no task starts out done, and that each task's answer completes it, so a language change that breaks a lesson fails the suite. `tests/frontmatter.test.ts` covers front matter and the versions of the default syntax. `tests/learn.test.ts` checks that the Learn page runs, that its copies in every syntax read back from their front matter alone as the same program with the same history, and that they are up to date (`npm run learn` writes them). `tests/tools.test.ts` checks every program in the docs and examples as `npm run check` does, and `tests/lsp.test.ts` drives the language server as an editor would. `tests/syntax.test.ts` checks that the semantic layers never import the syntax layer, and that every example, written in every preset and in random combinations of options, reads back as the same program, keeps its comments, prints stably and runs with the same history.

## Layout

| Path | What it is |
|---|---|
| `src/lang/core/` | The semantic model (`model.ts`), errors, the `Frontend` interface the semantics uses to read and print code, and structural comparison |
| `src/lang/semantics/values.ts`, `builtins.ts` | Immutable values and the pure standard library |
| `src/lang/semantics/relations.ts` | The relation catalog shared by tables, derived views, actor fields and computed graphs |
| `src/lang/semantics/generics.ts`, `src/lang/std/relations.ts` | Rules that take relations, each use expanded into an ordinary relation before checking; and Floor's library of relations (closure, inverse, transitivity_gap, reflexive, sets, integer spans, possible worlds, evidence and weights), written that way in Floor |
| `src/lang/semantics/interp.ts` | Expressions, patterns, and the query planner/solver shared by every part of the language |
| `src/lang/semantics/search.ts` | Narrows a search over whole numbers before values are tried |
| `src/lang/semantics/demand.ts` | Relations with too many facts to list, such as a joint distribution, worked out where they are used together with the conditions there |
| `src/lang/semantics/eliminate.ts` | Large sums of products and counts, worked out one variable at a time |
| `src/lang/semantics/solve.ts` | Running functions backwards in queries: `square(x) = 16` gives x = -4 and x = 4, checked forwards; what can't be solved is a planning error |
| `src/lang/semantics/checker.ts` | Checker: names, arities, safety, stratification |
| `src/lang/semantics/temporal.ts`, `formulas.ts`, `clauses.ts` | Compiled away before checking: `once` to rules over `prev`; `forall`, `or` and `not (…)` to ordinary queries; handler clauses to one handler with a `match` |
| `src/lang/semantics/effects.ts` | Effects: what each declaration does, checked against one table of what each context allows |
| `src/lang/semantics/engine.ts` | Reactive core: semi-naive, incremental Datalog evaluation |
| `src/lang/semantics/runtime.ts` | Ticks, actors, messages, checks, reactions, effects, history |
| `src/lang/syntax/` | Notations: options and presets, front matter and the versions of the default syntax (`frontmatter.ts`), lexer, parser (desugars), printer (re-sugars, keeps comments) |
| `src/lang/modules.ts`, `src/lang/std/` | Imports: definitions from other files and from the standard library, linked into one program before checking; and those libraries, the prelude and the environment (`std/index.ts`) |
| `src/lang/host/` | Embedding: the host contract (`contract.ts`: what a program needs and offers, as text or a WIT world), its implementation for a typed component (`typed.ts`), and tick drivers (`drive.ts`) |
| `src/lang/wasm/` | Functions compiled to WebAssembly: a binary encoder, and a compiler whose imports are the functions' effects |
| `component/` | The whole runtime as a WebAssembly component (its WIT world and glue), and a Python host for a program's typed component; built by `scripts/component.ts` |
| `src/tools/` | What every tool shares, in terms of the semantic model rather than any syntax: programs in Markdown (`literate.ts`), parsing past errors (`parse.ts`), what each name refers to (`symbols.ts`), and checking a file with its tests (`check.ts`) |
| `src/check.ts`, `src/lsp/`, `editors/vscodium/` | The tools: the checker on the command line, the language server, and the VSCodium extension that starts it ([tooling](docs/tooling.md)) |
| `src/playground/` | The web playground (`lessons.ts` is the tutorial's content and checks, `tutorial.ts` its pane, `layout.ts` the resizable panels) |
| `examples/` | The whole language in one program (`00-learn.floor`), then tutorial programs, one per paradigm, then all four together, then effects, then a program driven by its host, then other logics written in Floor's rules, equations, a round-trip story, and rules that take relations (`11-relations.floor`), replayable randomness (`13-random.floor`), a game in three files (`14-imports/`), and probability models (`15-probability.floor`) |
| `examples/exercism/`, [docs/exercism.md](docs/exercism.md) | 74 [Exercism](https://github.com/exercism/problem-specifications) exercises solved in Floor, to see how ordinary programs read, and what that showed about the language: what reads well, what gets in the way, and idioms to decide on |
| `docs/learn.md`, `docs/learn/` | Learn X in Y minutes, where X = Floor: the whole language at a glance, the same program in every syntax, and front matter. `scripts/learn.ts` (`npm run learn`) writes them from `examples/00-learn.floor` |
| `docs/language.md` | Language reference |
| `docs/design.md` | Design notes: semantics, trade-offs, prior art, open questions |
| `docs/design-next.md` | Second design pass: gradual types, incremental updates, and other ideas, with measurements and a suggested order |
| `docs/effects.md` | Effects: how other languages track and handle them, and Floor's prototype |
| `docs/syntax-survey.md` | How 40 other languages write Floor's concepts, what Floor took from them, and the two-letter challenge |
| `docs/embedding.md` | Embedding: what the host brings and what the language keeps, host-driven ticks, and WebAssembly as a target, with the prototype and next steps |
| `docs/equations.md` | Functions are relations: how definitions, equality and updates differ, and how queries run functions backwards. `tests/equations.test.ts` pins it down |
| [Solvers and the runtime](docs/solvers.md) | The solver contract, why correct answers can be incomplete, and how narrowing a search keeps to it |
| `docs/logics.md` | Other logics (modal, deontic, fuzzy, probabilistic, epistemic, three-valued, argumentation, future-time temporal logic in tests, ASP and more) written in Floor: which run, and where Floor breaks down. `tests/logics.test.ts` pins each verdict |
| [Trying relations that take relations](docs/relations-guide.md) | A hands-on walkthrough of rules over relations and the relation library, step by step, with what to look for while trying it |
| [Relation research and roadmap](docs/relation-roadmap.md) | The unifying goal (ordinary, possible, constrained, weighted and probabilistic values as relations), the decisions taken and their reasons, runnable experiments on relations as data, finite models and alternative worlds, a staged implementation and testing plan, and the open questions |
| [Parallel values](docs/parallel-values.md), [Relations as values](docs/first-class.md) | Research for the roadmap: three ways to carry alternatives through expressions, compared on the same behaviours, and what storing a relation, function, expression or constraint as a value would mean. Prototypes in `experiments/`, checked by `tests/alternatives.test.ts`; nothing in `src/` uses them |
| [List comprehensions](docs/list-comprehensions.md) | A proposal, not in the language: going through a list keeps its order and repeats. What that would change, the alternatives, and what else the Exercism solutions suggest. `npx vite experiments/preview` shows it in the editor |
| [Open questions](docs/questions.md) | Everything that waits for a decision, with a suggestion for each |
| [Who owns what](docs/ownership.md) | Why tables belong to actors, so that you can see how far a change can reach, and what could come next |
| [A smaller core](docs/core.md) | What the motivating examples still lack, and what could be cut to make room |
| [What the design examples showed](docs/experiments.md) | Counterexamples, varying one input, counting ballots, scenarios as rows and late news, with programs and measurements |
| `docs/foundations.md` | The theory under each paradigm (lambda calculus, first-order and higher-order logic, synchronous languages and temporal logic, actors and Erlang), what Floor has of it, and what to bring in |

## Status

Floor is a prototype for exploring the design, not a production language. It's interpreted and keeps every tick in memory. Type annotations are optional: types are inferred, mistakes that will certainly fail (or joins that can never match) are reported before the program runs, and annotated code is checked strictly. See [docs/design.md](docs/design.md) for the known limits and what could come next.
