# Floor

Floor is a small prototype language that combines **functional**, **logic**, **object-oriented** and **reactive** programming. It's meant as a teaching tool, and as a core you can embed in another program.

Each paradigm gets the one job it does best, and they all share one model of state: **immutable facts that change only in discrete steps (ticks)**.

| Paradigm | Its job in Floor | What Floor takes | What Floor leaves out |
|---|---|---|---|
| Functional | The maths, and the glue | Immutable values, pure functions, algebraic data types, pattern matching, pipes, closures | Laziness; functions that read state or time |
| Logic | State and knowledge | Facts in relations, Datalog-style rules, negation and aggregation (stratified), queries in any direction | Prolog's cut, clause order, assert/retract during search |
| Object-oriented | Boundaries and side effects | Actors with encapsulated state, message passing, interfaces, polymorphism | Shared mutable fields, inheritance, object graphs as the data model |
| Reactive | Time | Ticks, incremental re-derivation, edge-triggered `when` reactions, watches as signals | Callbacks and observers that run mid-update |

```
 Outside world ──events──▶  Objects / actors  ──effects──▶ Outside world
                               │        ▲
                          new facts   actions (when)
                               ▼        │
        ┌───── Reactive core: recomputes only what changed, once per tick ─────┐
        │   Facts ──▶ Rules ──▶ Derived facts          (all pure)              │
        │               └──▶ Pure functions                                    │
        └──────────────────────────────────────────────────────────────────────┘
```

## A taste

The headline example is a story world. Characters are actors, plot events are messages, rules keep the facts straight, and consequences ripple into later scenes by themselves ([full program](examples/05-story.floor)).

```floor
type Mood = Calm | Afraid | Angry(at) | Grieving(whom)
type Event = Storm | Threat(by) | Kindness(by) | Loss(of)

// Functional: a plot event is a pure function from one mood to the next.
fn feel(mood, event) = match event {
  Storm => if mood == Calm then Afraid else mood,
  Threat(by) => Angry(by),
  Kindness(_) => Calm,
  Loss(of) => Grieving(of),
}

// Objects: a character owns its state and reacts to events.
actor Character(name) {
  state mood = Calm
  state place = "village"
  on go(to) { place := to  insert went(self, to, now) }
  on experience(event) { mood := feel(mood, event) }
  on learn(secret, teller) { insert knows(self, secret) }
}

// Logic: derived facts. Actor state is visible to rules, read-only.
rule together(a, b) :- Character.place(a, p), Character.place(b, p), a != b

// Logic: the story must not contradict itself (rolls the scene back).
never "{who} walks after dying" :- died(c, t1), went(c, _, t2), t2 > t1, Character.name(c, who)

// Reactive: secrets spread whenever people meet, scene after scene.
when together(a, b), knows(a, s), not knows(b, s), Character.name(a, teller) {
  b <- learn(s, teller)
}

at 3 "Ben comes to help" { @ben <- go("lighthouse") }
```

Delete scene 3 in the playground and six later ticks change: Ben never learns the secret, so he never passes it to Dov, so Dov never threatens him.

## Playground

```bash
npm install
```

```bash
npm run dev
```

The playground has an editor coloured by paradigm, a timeline of ticks you can scrub or play, and an inspector with five tabs:

- **Tick**: messages delivered, effects emitted, checks, reactions that fired, what changed, and how much of the reactive core ran.
- **State**: every actor and relation at that tick, with additions and removals highlighted.
- **Watches**: live queries (signals), with rows that became true or stopped being true.
- **Dataflow**: relations as a graph, coloured by which rule groups were skipped, extended incrementally or recomputed.
- **Guide**: the whole language on one page.

The console under the editor runs queries (`knows(who, s)`) and expressions against the selected tick, or sends a message (`@ana <- go("cave")`) that runs one more tick. When you edit the code, the program re-runs, your console messages are replayed, and ticks whose outcome changed are marked.

To build a static site run `npm run build` (output in `dist/`). For one self-contained HTML file run `npm run build:single` (output in `dist-single/index.html`). `.github/workflows/pages.yml` deploys `dist/` to GitHub Pages.

## Command line

```bash
npm run floor -- examples/05-story.floor --ticks
```

## Embedding

```ts
import { Floor } from "./src/lang/index.ts";

const rt = Floor.start(source, {
  effects: { print: ([msg]) => console.log(msg) }, // effects run after each tick commits
});
rt.watch("total(t)", ({ rows }) => render(rows));  // a signal: called when the answer changes
rt.send("@me", "add", ["apple", 3]);              // an event from the outside world
rt.step();                                         // advance one tick
rt.query("line(item, cost)");                      // query any tick: rt.query(q, tick)
rt.history;                                        // every tick: messages, effects, changes, state
```

## Tests

```bash
npm test
```

The suite covers each paradigm, the tick semantics (snapshot reads, next-tick delivery, rollback, edge-triggered reactions) and the checker's errors. For every example it also checks, at every tick, that incremental evaluation gives exactly the same result as evaluating from scratch.

## Layout

| Path | What it is |
|---|---|
| `src/lang/lexer.ts`, `parser.ts`, `ast.ts` | Syntax |
| `src/lang/values.ts`, `builtins.ts` | Immutable values and the pure standard library |
| `src/lang/interp.ts` | Expressions, patterns, and the query planner/solver shared by every part of the language |
| `src/lang/program.ts` | Checker: names, arities, purity, safety, stratification |
| `src/lang/engine.ts` | Reactive core: semi-naive, incremental Datalog evaluation |
| `src/lang/runtime.ts` | Ticks, actors, messages, checks, reactions, effects, history |
| `src/playground/` | The web playground |
| `examples/` | Five tutorial programs, one per paradigm, then all four together |
| `docs/language.md` | Language reference |
| `docs/design.md` | Design notes: semantics, trade-offs, prior art, open questions |

## Status

Floor is a prototype for exploring the design, not a production language. It's dynamically typed, interpreted, and keeps every tick in memory. See [docs/design.md](docs/design.md) for the known limits and what could come next.
