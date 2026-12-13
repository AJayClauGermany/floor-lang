# Floor design notes

## The question

Each paradigm answers "what is a program made of, and what does running it mean?" differently. Functional and logic programming are about *what* computation is (evaluating versus searching). Reactive programming is about *when* it happens. Object orientation is about *where* code and state live. Because they sit on different axes, they combine more easily than you might expect. The real conflict is between OOP's hidden mutable state and the paradigms that avoid mutable state.

Floor resolves that conflict by giving every paradigm one job, and making them share one model of state: **a database of immutable facts that changes only between ticks**. This follows Clojure's idea that an object is a stable identity referring to a series of immutable values over time:

- the values are functional;
- the series is reactive;
- the identity is an object;
- the state at any moment is a set of facts that logic can query.

## Three layers

The language is split so that its meaning doesn't depend on how it's written:

| Layer | Path | Contains | May import |
|---|---|---|---|
| core | `src/lang/core/` | The semantic model (`model.ts`), source locations and errors, the `Frontend` interface, structural comparison | nothing else |
| semantics | `src/lang/semantics/` | Checker, interpreter, incremental engine, runtime, values | core |
| syntax | `src/lang/syntax/` | Options and presets, lexer, parser, printer | core |

The semantics never parses or prints text itself. When it needs to (the runtime reads a query typed into the console, or the checker quotes a keyword in an error message), it goes through the `Frontend` interface, which the `Syntax` class implements. A test enforces that `core/` and `semantics/` never import `syntax/`.

The model keeps only what a program *means*. Notation is desugared by the parser and re-sugared by the printer:

- `x |> f(a)` and `x.f(a)` are both the call `f(x, a)`;
- `a != b`, `a <= b` and `a >= b` are `not (a == b)`, `not (a > b)` and `not (a < b)` (comparison is total, NaN included, so these always agree);
- `self.balance` inside an actor is the state field `balance`.

Comments are kept as trivia on the nearest node, so a program can be printed in another syntax without losing them. `samePrograms(a, b)` compares two models while ignoring locations, comments and member order. The round-trip tests use it: every example, printed in every preset and read back, must be the same program and must run with the same history.

Programs are written in the **Recommended** syntax unless another is chosen. [syntax-survey.md](syntax-survey.md) describes the options, where they come from, and why Recommended is the default.

## How each paradigm fits

**Functional is the glue.** Values are immutable; functions are pure and checked to be so (no relations, no `now`, no `self`). So a function behaves the same whether it's called from a rule, a handler, a reaction or the console. Floor is strict, not lazy: laziness makes timing hard to predict once time matters.

**Logic holds state and knowledge.** All shared state lives in relations, never in a web of object fields. Rules are Datalog-style: order-independent, stratified, and (without arithmetic in heads) terminating. Floor leaves out Prolog's procedural machinery: cut, clause order, assert/retract during search.

One query language is used everywhere: rule bodies, checks, reactions, watches, `for` loops and list comprehensions. A comprehension `[x for body]` is where the functional and logic halves meet: a query that returns a list, and so the way to aggregate (`len`, `sum`, `min` over a comprehension).

**Objects draw the boundaries.** Actors encapsulate state and talk by asynchronous messages, in Alan Kay's sense of objects, close to actors. Interfaces give polymorphism, and are relations too (`Account(a)`), so logic can range over "everything that behaves like an account". There's no inheritance and no shared mutable fields.

Rules need to see across objects, so encapsulation is **read-public, write-private**: an actor's public state is exposed to rules as read-only facts (`Character.mood(@ana, Calm)`), only the actor's own handlers can change it, and `private state` hides a field from rules altogether. Reading `@ana.mood` directly is an error that points you at both options.

**Reactive handles time**, as the evaluation strategy rather than a library. A "signal" is just a query whose answer changes (`watch`); a reaction is a query whose answer *becomes* true (`when`). Time advances in ticks, so everything derived within a tick is consistent, and nothing observes a half-finished update.

## The tick

```
at-blocks → deliver messages → apply changes → re-derive → checks → reactions → effects
```

Decisions behind it:

- **Snapshot reads.** Handlers read the database as of the start of the tick. Writes (`:=`, `insert`, `delete`, `spawn`) are buffered and applied together. This is what makes the order of messages within a tick mostly irrelevant, and what lets rules see a consistent world.
- **An actor sees its own updates.** Messages to one actor are processed one at a time, actor-style, so the second message sees the state left by the first. Only *shared* reads go through the snapshot. This keeps `n := n + 1; n := n + 1` meaning what it says.
- **Messages arrive next tick.** A send is a request about the future, never a synchronous call: you can see cause and effect on the timeline. Inputs from `at` blocks and the host arrive in the tick they're given for.
- **Side effects run at the edge.** `emit` produces effect values; the host runs them after the tick commits. A recomputation can't repeat them, and a rolled-back tick never produces them.
- **Ticks are transactions.** A `never` check that fails rolls back all of the tick's changes, messages and effects; the clock still advances. A failing handler is skipped as a whole. A rule error rolls back the tick too.
- **Reactions are edge-triggered**, and they can only send messages and emit effects. They can't change facts themselves: rules request actions, objects make changes. This keeps a single owner for every change and makes feedback loops visible as messages on the timeline. A loop that never settles is stopped after a cap on ticks.

## The reactive core

Rules are grouped into strata: strongly connected components of the dependency graph, ordered so each group's inputs are complete before it runs. For each group, each tick, the engine chooses one of three modes. The playground's Dataflow tab shows the choice.

| Mode | When | What happens |
|---|---|---|
| skipped | No input relation changed | The previous result is reused as is (same object, no copying) |
| incremental | Inputs read only positively (not under `not`, not inside an aggregate) | Additions: semi-naive evaluation seeded with only the new tuples. Removals, in non-recursive groups: *delete and re-derive*: find head tuples that used a removed fact (evaluated over the old database), drop them, then keep those still derivable another way |
| recomputed | An input is read under `not` or inside an aggregate, or a recursive group lost facts | The group is evaluated from scratch, still semi-naive |

The test suite checks, for every example at every tick, that the incremental result is identical to evaluating everything from scratch.

Query planning: each body is ordered greedily. Conditions run as soon as their variables are bound, then bindings, then the relation atom with the most bound arguments. Atoms are looked up through hash indexes built lazily on the bound columns. Semi-naive evaluation needs one plan per positive atom (the "delta" atom goes first), precomputed by the checker.

## What the checker catches

Syntax errors, unknown names and relations (with suggestions), arity mismatches, constructors with the wrong number of fields, impure functions, unsafe rules and negation (variables that are never bound), head variables not bound by the body, cycles through negation or aggregation, facts or inserts into derived relations, writes to another actor's state or to constructor parameters, `insert`/`delete`/`spawn` in reactions, `self` outside actors, and classes that don't implement their interfaces. Errors are collected, so the playground shows them all at once.

## Prior art

- **Elm architecture**: pure updates, events in, effects at the edges. Floor's handlers are Elm's `update` spread across actors.
- **Clojure with DataScript and re-frame**: immutable values, identity over time, a queryable database, subscriptions as derived views.
- **Datalog, Dedalus and Bloom**: Datalog with time as discrete steps, and the "next tick" for asynchronous messages.
- **Flix**: a functional language with first-class Datalog.
- **Eve**: a language built entirely on relations and blocks that react to them.
- **Differential Dataflow / DBSP**: the full answer to incremental maintenance, including recursion with deletions; Floor's engine is a simple teaching version.
- **Drools, Logtalk**: logic programming hosted in objects.

## Known limits

- No type annotations. Types (`type`) only declare constructors and their arity. Types are inferred (`semantics/types.ts`), and only errors certain to happen are reported, so most mistakes involving values from outside are still found at run time.
- Incremental deletion uses delete-and-re-derive only for non-recursive groups; recursive groups that lose facts, and anything aggregated or negated, are recomputed. Counting or differential techniques would do better.
- Comprehensions have set semantics over their own variables (standard for Datalog, but a common surprise when summing).
- Arithmetic in rule heads can make a relation infinite; the engine stops at 200,000 facts per relation.
- Every tick is kept in memory, which is right for a playground and wrong for a long-running service.
- Message order within a tick is first-in, first-out. It only matters for messages to the same actor, and for the order of `insert`/`delete` of the same fact.

## Open questions and next steps

[design-next.md](design-next.md) works through the first and third of these (types and incremental maintenance) in detail, with measurements and a suggested order of work. Its first two steps, persistent relations and type inference, are done.

- **Static types**: inference that reports certain errors is done; optional annotations, typed relation schemas and message types checked against interfaces are next.
- **Time-travel queries**: rules over history (`was(rel(...), t)`), letting a story ask "what did Ana know in scene 3?" without logging it by hand.
- **Better incremental maintenance**: counting for non-recursive rules, DRed or differential dataflow for recursive ones, and incremental aggregates.
- **Choice and search**: Datalog can't express "find *a* plan"; a bounded answer-set or constraint layer would fit story planning (does any order of scenes satisfy every `never`?).
- **Persistence and distribution**: actors and ticks map naturally onto event sourcing; Dedalus suggests how to spread ticks across machines.
