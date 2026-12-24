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

Imports are resolved between syntax and semantics. `src/lang/modules.ts` parses each file a program imports from, renames its definitions so that no two files' names meet, and adds the ones that are needed to the program's model. The checker and the engine therefore only ever see one program. `src/lang/std/` holds the libraries, and says which names are the prelude and which libraries the default environment brings into scope. A place in another file carries that file's name (`Loc.file`), so errors and explanations point to it.

The semantics never parses or prints text itself. When it needs to (the runtime reads a query typed into the console, or the checker quotes a keyword in an error message), it goes through the `Frontend` interface, which the `Syntax` class implements. A test enforces that `core/` and `semantics/` never import `syntax/`.

The model keeps only what a program *means*. Notation is desugared by the parser and re-sugared by the printer:

- `x |> f(a)` and `x.f(a)` are both the call `f(x, a)`;
- `a != b`, `a <= b` and `a >= b` are `not (a == b)`, `not (a > b)` and `not (a < b)` (comparison is total, NaN included, so these always agree);
- `self.balance` inside an actor is the state field `balance`.

Comments are kept as trivia on the nearest node, so a program can be printed in another syntax without losing them. `samePrograms(a, b)` compares two models while ignoring locations, comments and member order. The round-trip tests use it: every example, printed in every preset and read back, must be the same program and must run with the same history.

Floor has one notation, the preset called `recommended`. The other presets still work, and [a new form isn't designed for them](syntax-survey.md#adding-a-form). [syntax-survey.md](syntax-survey.md) describes the options, where they come from, and how this one was chosen.

## How each paradigm fits

**Functional is the glue.** Values are immutable; functions are pure and checked to be so (no relations, no `now`, no `self`). So a function behaves the same whether it's called from a rule, a handler, a reaction or the console. Floor is strict, not lazy: laziness makes timing hard to predict once time matters.

**Logic holds state and knowledge.** All shared state lives in relations, never in a web of object fields. Rules are Datalog-style: order-independent, stratified (or, for `not` through a cycle, well-founded: true, false or undefined), and (without arithmetic in heads) terminating. Floor leaves out Prolog's procedural machinery: cut, clause order, assert/retract during search.

One query language is used everywhere: rule bodies, checks, reactions, `show`, `for` loops and list comprehensions. A comprehension `[x for body]` is where the functional and logic halves meet: a query that returns a list, and so the way to aggregate (`len`, `sum`, `min` over a comprehension).

**Objects draw the boundaries.** Actors encapsulate state and talk by asynchronous messages, in Alan Kay's sense of objects, close to actors. Interfaces give polymorphism, and are relations too (`Account(a)`), so logic can range over "everything that behaves like an account". There's no inheritance and no shared mutable fields.

A handler can be several **clauses**, as in Erlang: `on go(Home) { … }`, `on go(Shop(n)) if n != "closed" { … }`. `semantics/clauses.ts` merges them before anything else reads the program into one handler whose body is a `match` on the arguments, ending in an arm that fails with "No clause of 'go' handles go(Cave)", so the runtime, interfaces and effects see one handler, and the type checker's exhaustiveness check warns about the cases no clause covers. Handlers also see **`sender`**, `Some(@actor)` or `None` for a message from outside any actor, and a send to an `Option` goes to Some's actor or nowhere.

Rules need to see across objects, so encapsulation is **read-public, write-private**: an actor's public state is exposed to rules as read-only facts (`Character.mood(@ana, Calm)`), and only the actor's own handlers can change it. Its tables, relations declared inside it, work the same way, so [a change reaches no further than the actor it is written in](ownership.md). State, parameters and messages are private until `pub` makes them public, as definitions are to their file. Most handlers are there for others to send to, so most need `pub`; one rule for everything was preferred to an exception for messages. The messages an interface lists are public without it. Reading `@ana.mood` directly is an error that points you at both options.

**Reactive handles time**, as the evaluation strategy rather than a library. A "signal" is just a query whose answer changes (`show`); a reaction is a query whose answer *becomes* true (`when`). Time advances in ticks, so everything derived within a tick is consistent, and nothing observes a half-finished update.

## The tick

```
at-blocks → deliver messages → apply changes → re-derive → checks → reactions → effects
```

Decisions behind it:

- **Snapshot reads.** Handlers read the database as of the start of the tick, except for what is their actor's own. Writes (`:=`, `insert`, `delete`, `spawn`) are buffered and applied together. This is what makes the order of messages within a tick mostly irrelevant, and what lets rules see a consistent world.
- **An actor sees its own updates.** Messages to one actor are processed one at a time, actor-style, so the second message sees the state and the tables left by the first (`semantics/drafts.ts`). Only *shared* reads go through the snapshot: anything named in full, such as `Desk.loan(…)`, and rules. This keeps `n := n + 1; n := n + 1` meaning what it says.
- **Messages are the boundary.** Values from outside (the host, the console) can only enter as messages, so that is where annotations are enforced at run time (`semantics/contracts.ts`): a message whose arguments don't fit its handler's declared types is refused before the handler runs, and the error names the sender and the line it was sent from, like Typed Racket's contracts with blame. Inside the program, annotated code is checked statically, so the check costs one test per message and none per operation.
- **Messages arrive next tick.** A send is a request about the future, never a synchronous call: you can see cause and effect on the timeline. Inputs from `at` blocks and the host arrive in the tick they're given for.
- **Side effects run at the edge.** `emit` produces effect values; the host runs them after the tick commits. A recomputation can't repeat them, and a rolled-back tick never produces them.
- **Ticks are transactions.** A `never` check that fails rolls back all of the tick's changes, messages and effects; the clock still advances. A failing handler is skipped as a whole. A rule error rolls back the tick too, and so does a `never` check that can't be worked out. On the initial state there is nothing to go back to, so the program stops (`rt.stopped`).
- **Reactions are edge-triggered**: a `when` fires for each answer that becomes true, once, and again only after it stops being true and comes back. They can only send messages and emit effects. They can't change facts themselves: rules request actions, objects make changes. This keeps a single owner for every change and makes feedback loops visible as messages on the timeline. A loop that never settles is stopped after a cap on ticks.

## The reactive core

Rules are grouped into strata: strongly connected components of the dependency graph, ordered so each group's inputs are complete before it runs. For each group, each tick, the engine chooses one of three modes. The playground's Dataflow tab shows the choice.

| Mode | When | What happens |
|---|---|---|
| skipped | No input relation changed | The previous result is reused as is (same object, no copying) |
| incremental | Always, for a non-recursive group. For a recursive group, when the inputs that changed are read positively | Non-recursive: re-derive only the affected solutions (below). Recursive: semi-naive evaluation seeded with only the new tuples, after delete and re-derive if inputs lost facts (below) |
| recomputed | An input that a recursive group reads under `not`, inside an aggregate or through a lookup changed, or most of a large recursive group depended on facts its inputs lost | The group is evaluated from scratch, still semi-naive |

For a non-recursive group, the engine finds, rule by rule, the solutions a change can affect, in the database before the change and after it:

- solutions that use a removed fact (before) or an added fact (after) in a positive atom;
- solutions whose *key* matches a changed fact read under `not` or inside an expression. The key is the rule variable the read is matched against: `not price(item, _)` is keyed by `item`, and `len([d for ancestor(a, d)])` by `a`;
- solutions in a group whose aggregate value changed.

Head tuples of the affected solutions before the change are removed, unless some rule can still derive them; head tuples of the affected solutions after it are added. To check that a rule can still derive a tuple, the engine runs the rule with the head's values bound, planned for that, so its most selective atom goes first. If that order fails (it can evaluate a condition a full evaluation would have filtered out first), the rule's own plan decides, so nothing fails that a full evaluation wouldn't. Only a read no rule variable keys (such as `not light_is_on()`) makes the engine re-run the whole rule, before and after.

**Recursive groups that lose facts** use delete and re-derive (DRed; Gupta, Mumick & Subrahmanian 1993):

1. *Over-delete.* Semi-naively, in the database before the change, find every fact of the group with a derivation that uses a lost input fact, then every fact with a derivation that uses one of those, and so on. Remove them all.
2. *Re-derive.* Put back each removed fact that some rule still derives in one step from what is left and the new inputs.
3. *Insert.* Continue semi-naively from the facts put back and from the inputs' new facts.

A removed fact that is still derivable, but not in one step from what is left, has a derivation that uses a fact put back in step 2 or a new input, so step 3 finds it. On a 400-edge chain, removing an edge near the end deletes the 1,194 `reach` facts that went through it and derives nothing, instead of re-deriving all 80,200 (`npm run bench`). DRed deletes too much where there are many alternative paths, such as a dense graph, where most facts depend on every edge. So if over-deletion reaches more than half of a group of more than 200 facts, it stops, and the group is recomputed (the Dataflow tab gives the reason). Backward/Forward (Motik et al. 2015), which looks for another derivation before deleting, would do less work there. When re-deriving, a tie between atoms is broken by reading the group's own relations last, since under recursion they are usually the large ones.

**Aggregates.** An expression `agg([e for query])` in a rule, where `agg` is `sum`, `len`, `count`, `avg`, `min` or `max`, keeps a running state per group (`semantics/aggregates.ts`). The group is given by the variables the comprehension shares with the rule. The state holds the number of solutions and their total, and for `min` and `max` each value with its multiplicity. It is updated from the comprehension's added and removed solutions. Because a comprehension's elements are distinct solutions, each one is checked against the other database before it counts: removing one of two balances of 100 doesn't remove 100 from the list. The state replaces evaluation only where it gives exactly the same answer. A sum or average is kept only while every element is an integer, because floating-point addition depends on order. Empty groups, and elements that are not numbers or fail to evaluate, fall back to ordinary evaluation, which then fails or not exactly as it would have. Keeping the state means running the comprehension for every group, even groups no rule asks about; if that fails (a division by zero in one group), the aggregate has no state that tick and is evaluated per group where it is used.

**Min and max columns** (lattice semantics, as in Flix, Bloom^L and Dyna's `min=`). When a rule derives a row for a relation with a `min` or `max` column, the engine looks up the row with the same other columns through their index. If the new value is not better, the row is dropped; if it is, the old row is removed (from the relation and from this round's delta) and the new one added. Semi-naive evaluation then continues from improved rows only. This is sound when the rules are monotone, which the language reference asks for and the engine does not check; a non-monotone rule gives an answer that depends on derivation order. Inputs that only gain facts extend the last answer (semi-naive, seeded with the new facts, for recursive and non-recursive groups alike); an input that loses a fact makes the group recompute, because the second-best value was never kept. Keeping every candidate with a count, as the `min` aggregate state does, would make deletions incremental too. A group can't mix lattice and plain relations: a plain one would keep facts derived from rows that were replaced.

**`prev`.** For each relation read as `prev rel`, the checker adds a hidden input relation `%prev.rel`. When a tick commits, the runtime sets it to `rel`'s committed contents from the tick before: the persistent set itself, so this costs nothing, and the engine sees the change as an ordinary diff of an input. Stratification needs no change, and a rule may read its own relation with `prev`, since it is an input from the engine's point of view.

**The past-time operator.** `semantics/temporal.ts` compiles `once` away right after aliases are resolved. It becomes a hidden derived relation (`%once.rel`) and two rules: one where the answer starts (`rel` holds now) and one that carries it over a tick by reading itself with `prev`. This is a one-tick monitor of past-time temporal logic (Havelund and Roşu 2002), and it costs one relation, shared between uses. The logic's other two, "at every tick so far" and "since", are [two such rules in the program](language.md#queries). Everything after the rewrite (stratification, the engine, types, explanations) sees ordinary rules; the program as written is kept as `prog.source` for printing and for the test runner's recompiles.

**First-order queries.** `semantics/formulas.ts` runs next and compiles `forall` and `and`/`or`/`not` over relations to queries the engine already runs, after Lloyd and Topor (1984). An `or` at the top of a rule body splits the rule into one rule per side, so recursion through it stays positive. Every other formula becomes a comprehension: `forall q { r }` is `%empty([0 for q, not r])`, `not (a and b)` is `%empty([0 for a, b])`, and a nested `a or b` is `v̄ in [v̄ for a] ++ [v̄ for b]` over the variables both sides bind (renamed inside each list, so the planner computes the list first). `%empty` is the builtin `empty` under a name programs can't shadow. Comprehensions are already read as negative dependencies, so stratification and incremental maintenance need nothing new, and `prog.shown` maps each compiled item back to the formula as written for explanations.

**Well-founded groups.** When the checker finds a group of relations that depends on itself through a plain `not`, it marks the stratum `wellFounded` instead of rejecting it, and marks it and every stratum that reads it, directly or not, `threeValued`. The engine evaluates such strata with three-valued views (`polarView`): positive atoms read one set, and `not` tests against another. A well-founded stratum runs the alternating fixpoint: P = S(T) reads inputs as everything that may hold and tests `not` against the certain facts T; T = S(P) does the reverse. T only grows, and it stops when T does. Strata downstream take one step of each. The relation keeps T, and P minus T is kept as the tick's undefined facts (`TickRecord.undef`). `%empty`, which `forall` and `not (...)` compile to, swaps the two views, so their polarity stays right at any depth; other comprehensions don't, so an `or` inside a query stays positive. Three-valued strata are recomputed whenever an input changed or has (or had) undefined facts, and skipped otherwise. Explanations use the same views, so `why` follows founded derivations, and `why not` reports a fact as undefined.

### Checks, reactions and shown queries are views

The checker turns each `never`, `warn`, `when` and `show` of a query into a hidden derived relation, named `%check1`, `%when1`, `%show1` and so on, whose columns are the query's variables. The engine maintains these views like any other rule, so they are skipped or updated incrementally, and the playground's Tick tab counts them with the other rule groups. Then:

- a check's violations are the rows of its view;
- a `when` fires once for each row *added* to its view this tick. The answers that became true are exactly the delta, so nothing compares this tick's answers with the last one's;
- a `show` in the program shows its view's rows;
- `rt.watch(query, (rows, tick, { added, removed }) => …)` gives the host the change as well as the full answer, and is called only when the answer changed.

A view can fail where a rule can't stop the tick: if evaluating a check's query fails, the error is reported. For `never` the tick is rolled back, because the check can't say that nothing is wrong; for a `warn`, a reaction or a `show` it is not. The view keeps its last good answer and is evaluated from scratch the next tick. A query that reads `now` changes every tick by definition, so it gets no view and runs as before.

The test suite checks, for every example at every tick, that the incremental result is identical to evaluating everything from scratch. `tests/incremental.test.ts` does the same for 40 random programs that use `not`, grouped and global aggregates, recursion, checks, reactions and shown queries, under random inserts and deletes.

Query planning: each body is ordered greedily. Conditions run as soon as their variables are bound, then bindings, then an atom of a keyed relation whose key is bound (it gives at most one row), then the relation atom with the most bound arguments. Atoms are looked up through hash indexes built lazily on the bound columns. Semi-naive evaluation needs one plan per positive atom (the "delta" atom goes first), precomputed by the checker.

## Explanations

`semantics/explain.ts` answers "why does this fact hold?" and "why doesn't it?" at any tick, in the spirit of the Whyline and of Soufflé's provenance. Nothing is recorded during evaluation for it; each question re-runs a little of the work.

- **Why.** For a derived fact, run one of its rules with the head's values already bound, keep a solution that gives the fact, and report its bindings and what its body used: facts (each explained in turn), absences under `not`, and conditions with their variables' values. Input facts are explained by where they came from: a fact in the program, the message whose handler inserted it (each tick records who inserted or deleted each input fact), an actor's state and the messages that set it, a spawn, the clock.
- **Recursive rules.** "`reach(1, 1)` because `reach(1, 2)` and `reach(2, 1)`, and `reach(2, 1)` because `reach(2, 1)`…" must not happen. The engine evaluates the group once more from scratch, recording the order its facts are first derived in, and the explanation only accepts solutions whose facts of the group came earlier. A fact's first derivation is such a solution, so one always exists, and following them always ends.
- **Why not.** For each rule that could give the fact, run the body with the head's values bound, one item at a time in evaluation order, keeping every candidate binding. The first item that leaves none is the answer, with its reason: which row is missing (and whether the value is anywhere in that column, or could be, from the inferred types), which fact blocks a `not`, which condition is false for which values, what a computed value came to instead. From there the learner can ask the next question: why that blocking fact holds, or why that missing derived fact doesn't. A whole query works the same way, which answers "why didn't my `when` fire?".
- **Views.** Checks, reactions and shown queries are views (above), so their answers are explained like any derived fact.
- **Keys.** A row of a keyed relation that an insert replaced is explained as replaced, naming the row that took its key and who inserted it.
- **`once rel`** is a hidden relation computed by rules, so its facts are explained like any derived fact: through `prev`, back to the tick they started. It is printed as written.
- **Formulas.** A `forall`, `or` or `not (…)` shows as written, with the values it was tested with; a rule split at its `or` lists each side's miss in "why not".
- **`prev` and lattices.** A `prev rel` fact is explained by `rel`'s explanation at the tick before. A missing value of a `min`/`max` column is explained by the row that beat it.

## Tests

`semantics/testing.ts` runs a program's `test` blocks. The program runs once to quiet, and each `expect` is a query checked at the last tick, at tick N, or at any tick up to N. A test's own setup, and `q given { … }`, make other worlds (`semantics/worlds.ts`): the program is compiled again with each setup, and run. Where values come from the rest of the query, it is compiled once and the values go in at the start of each run; `semantics/moments.ts` joins the answers. A question from the console or a host is read as the only test of the same program (`semantics/questions.ts`), and the other worlds it asks about get the input that the run had. Expectations that change the same share a run. A failed expectation carries the "why not" of its query, or the answers it should not have had.

## Keys and annotations

A relation's key columns (`relation in_cart(item key, qty)`) give at most one row per key. For base relations the runtime keeps this true: committing an insert first removes the row with the same key, so a replacement is one delta with one row out and one in, which the incremental engine handles like any other change. Facts are checked when the program compiles. A derived keyed relation can break the rule, so after each tick the runtime looks up the key of every row its delta added; two rows for one key is a violation at level `never`, and the tick is rolled back. `rel[k]` is an expression that reads the relation through the index on its key columns; like an aggregate, it makes the rule that uses it depend on the whole relation (in the stratification sense), so changes to it are handled the way changes under `not` are.

Annotations are declared types for the type pass. A declared place starts with its declared type instead of nothing and keeps it, and every value that flows in (a fact, an insert, a rule head, a state update, a call or send argument, a constructor field, a function result) must be *within* it. In unannotated code an error needs the two types to have nothing in common; in annotated code it is enough that the value *could* be something else. "Could be anything" counts, which is what makes the check strict, and the variables bound by unannotated parameters remember which parameter they came from, so the error can say which one to annotate.

## Effects

The tick already treats every effectful operation as a request it handles: reads come from the snapshot, writes and spawns are buffered, messages wait a tick, host effects wait for the commit, and a failed `never` discards them all. `semantics/effects.ts` adds the static side. It infers which of seven effects (`reads`, `time`, `state`, `writes`, `spawns`, `sends`, `emits`) each declaration uses and checks them against one table of what each context allows, in place of the separate rules the checker used to have ("functions are pure", "reactions can't insert", "`self` only in handlers", and so on). Functions may declare `! reads` or `! time`, and handlers may declare their effects, which are then checked. Effects are charged where code is written or a function is named, so no effect polymorphism is needed. A rule that calls a reading function depends on what the function reads, through other reading functions too. A function value runs with the facts and clock of its caller (it keeps only its `self`), so a lambda kept for later never reads an old tick; one that reads can't be put in public state, where rules would call it without the engine knowing what it reads. [effects.md](effects.md) has the research and the trade-offs.

## What the checker catches

Syntax errors, unknown names and relations (with suggestions), arity mismatches, constructors with the wrong number of fields, effects used where they aren't allowed (impure functions, `now` in rules, `self` outside actors), unsafe rules and negation (variables that are never bound), head variables not bound by the body, cycles through aggregation (and through `forall` or `not (...)`; a plain `not` through a cycle gets the well-founded semantics), facts or inserts into derived relations, writes to another actor's state or to constructor parameters, `insert`/`delete`/`spawn` in reactions, and classes that don't implement their interfaces. Errors are collected, so the playground shows them all at once.

## Prior art

- **Elm architecture**: pure updates, events in, effects at the edges. Floor's handlers are Elm's `update` spread across actors.
- **Clojure with DataScript and re-frame**: immutable values, identity over time, a queryable database, subscriptions as derived views.
- **Datalog, Dedalus and Bloom**: Datalog with time as discrete steps, and the "next tick" for asynchronous messages.
- **Flix**: a functional language with first-class Datalog.
- **Eve**: a language built entirely on relations and blocks that react to them.
- **Differential Dataflow / DBSP**: the full answer to incremental maintenance, including recursion with deletions; Floor's engine is a simple teaching version.
- **Drools, Logtalk**: logic programming hosted in objects.

## Known limits

- Annotations are optional. Annotated code is checked strictly before running and messages at delivery, but unannotated code is inferred (`semantics/types.ts`), and there only errors certain to happen are reported, so most mistakes involving values from outside are still found at run time.
- A recursive group is recomputed when an input it reads under `not`, in an aggregate or through a lookup changes. When it loses facts and most of it depended on them, as in a dense graph, it is recomputed too; Backward/Forward would do less work there.
- Min/max columns assume monotone rules, which is not checked, and are recomputed when an input loses facts.
- Comprehensions over facts have set semantics over their own variables (standard for Datalog, but a common surprise when summing). Lists keep their repeats.
- A search over whole numbers is narrowed by the conditions of its own query (`semantics/search.ts`), and through the rules it uses only where a rule has too many facts to list (`semantics/demand.ts`). That takes a relation with one rule, not recursive, that only joins, compares and calculates; any other is an error at 200,000 facts. It isn't narrowed through the program's functions.
- A large sum of products is worked out one variable at a time (`semantics/eliminate.ts`), with the factors in the sum or in a rule too large to list. The largest term isn't: `max` still goes through every solution. The variables are written out, so a chain whose length is data can't be one sum.
- Arithmetic in rule heads can make a relation infinite; the engine stops at 200,000 facts per relation, unless it can work them out where they are used.
- A query passed to `rt.watch` at run time is not part of the compiled program, so it is evaluated from scratch every tick (the callback still runs only on a change). So is a check, reaction or `show` that reads `now`.
- Every tick is kept in memory, which is right for a playground and wrong for a long-running service (a budget a host should set; see [embedding.md](embedding.md#what-the-prototype-exposed)).
- Message order within a tick is first-in, first-out. It only matters for messages to the same actor: two actors never write the same thing.

## Open questions and next steps

What waits for a decision is listed, with a suggestion for each, in [open questions](questions.md).

[foundations.md](foundations.md) looks at the theory under each paradigm and proposes what to bring in next, in order: laws with tests, past-time temporal operators, first-order queries, Erlang-style handlers, failure as facts, and more. [design-next.md](design-next.md) works through the first and third of these (types and incremental maintenance) in detail, with measurements and a suggested order of work. All nine of its steps are done.

- **Static types**: inference that reports certain errors, optional annotations checked strictly, and messages from outside checked against them with blame, are done.
- **Time-travel queries**: `prev` reads the last tick, `once` reads all of history so far, and tests check any tick; a query at an absolute tick (`was(rel(...), 3)`) would let a story ask "what did Ana know in scene 3?" from inside the program.
- **Better incremental maintenance**: non-recursive rules, `not`, aggregates and recursive deletions (DRed) are incremental; Backward/Forward for dense graphs, and counting for min/max columns, are next.
- **Choice and search**: Datalog can't express "find *a* plan"; a bounded answer-set or constraint layer would fit story planning (does any order of scenes satisfy every `never`?).
- **Persistence and distribution**: actors and ticks map naturally onto event sourcing; Dedalus suggests how to spread ticks across machines.
- **Embedding**: [embedding.md](embedding.md) draws the line between the language and its host (the host brings ticks and effect handlers; facts, rules and the tick are the language's), adds drivers for host-driven ticks, and prototypes WebAssembly as a target: functions whose imports are their effects, and the whole runtime as a component.
