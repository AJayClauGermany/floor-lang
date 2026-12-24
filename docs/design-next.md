# Floor design, second pass: types, incremental updates, and more

The [first pass](syntax-survey.md) was about notation: how other languages *write* the ideas Floor already has. This pass is about the semantic model: what Floor could *add*. Its two main topics are static types and incremental updates. These were the first and third items in [design.md's open questions](design.md#open-questions-and-next-steps). It ends with shorter notes on other ideas, and a suggested order of work.

Each proposal says:

- where the idea comes from;
- how it fits Floor's model (immutable facts that change between ticks);
- what it would cost;
- what it would do for learners.

**Progress.** All nine steps of the [suggested order](#suggested-order) are done:

- **Persistent relations** (`semantics/hamt.ts`, `semantics/tuples.ts`). Relations and their indexes are hash array mapped tries. Copying a relation is O(1), deletes keep indexes up to date, and diffing two versions skips the parts they share. An incremental tick that adds one edge to the 400-edge chain went from 27.5 ms to 0.28 ms. The examples run at the same speed as before. Full recomputes and index rebuilds of large relations cost more than with plain maps (the chain benchmark's delete ticks are about 20% slower, and the tick after each one is about twice as slow), so `npm run bench` went from about 1.0 s to 1.6 s. Steps 3 and 7 remove those recomputes.
- **Type inference** (`semantics/types.ts`), described [below](#step-1-infer-and-report-only-certain-errors). It adds about 1 ms to compiling an example.
- **Incremental `not` and aggregates** (`semantics/aggregates.ts`, `semantics/engine.ts`, described in [design.md](design.md#the-reactive-core)). Non-recursive rule groups are never recomputed: the examples' 16 recomputations after tick 0 are now 0. With 2,000 rows feeding a global sum, per-group sums, a global max and a `not`, a tick that changes one row went from 1,152 ms to 4.8 ms, and tick 0 from 1,204 ms to 101 ms (each aggregate used to be evaluated once per row that used it). At 20,000 rows a tick takes 37 ms: when a global `max` changes, the rule that reads it re-runs over all its rows. The delete-heavy chain benchmark went from 1.6 s to 1.5 s; its recursive deletions are step 7.
- **Checks, reactions and watches as views** (`semantics/checker.ts`, `semantics/runtime.ts`, described in [design.md](design.md#checks-reactions-and-shown-queries-are-views)). Each `never`, `warn`, `when` and `watch` is a hidden derived relation, maintained like any rule, so a check whose inputs didn't change costs nothing. A `when` fires on the additions to its view's delta: `whenPrev` and the string comparison of answers are gone for every reaction that doesn't read `now`. `rt.watch` hands its callback `{added, removed}` as well as the full answer. In the story example, 7 of the 13 rule groups at tick 2 are skipped and the rest are incremental.
- **Why and why not** (`semantics/explain.ts`, the playground's Why tab, described in [design.md](design.md#explanations)). Explanations are computed on demand from the tick's state rather than from stored witnesses, so evaluation does no extra work. For a recursive group the engine re-runs the group once to record the order facts were first derived in, and only uses earlier facts; on the 400-edge chain that takes 380 ms for the first question at a tick and about 4 ms after it. Every derived fact of every example, at every tick, has an explanation (a test checks this).
- **Annotations, keys and upsert** (`syntax/parser.ts`, `semantics/types.ts`, `semantics/runtime.ts`, described in [language.md](language.md#annotations) and [design.md](design.md#keys-and-annotations)). `name: Type` and `key` work in every syntax preset; a handler takes its types from its interface. Annotated places are checked strictly, and an error caused by an unannotated parameter names it. A keyed base relation upserts on insert, a keyed derived relation with two rows for one key rejects the tick, `rel[k]` returns `Some(v)` or `None`, and the planner runs a fully keyed atom early. The reactive example's `add` handler went from three statements to one. Messages are checked at run time since step 8.
- **Recursive deletions** (`semantics/engine.ts`, described in [design.md](design.md#the-reactive-core)). A recursive group whose inputs lose facts uses delete and re-derive instead of recomputing. On the 400-edge chain a tick that removes an edge derives 0 facts instead of 79,006 and takes about 20 ms instead of 210 ms (the first one, which builds an index on `reach`'s second column, about 155 ms). The tick that adds the edge back went from about 60 ms to 10 ms, because indexes now survive. `npm run bench` went from 1.1 s to 0.57 s. Re-derivation checks are planned with the head bound and read the group's own relations last on a tie; without that, the check alone took 235 ms. 1,000 random programs with mutual recursion, recursion with arithmetic in the head, non-linear recursion and recursion over a relation computed with an aggregate match evaluation from scratch at every tick. On a dense graph (80 nodes, 400 random edges, every node reaching every other) DRed deleted all 6,400 facts and derived them back, taking 120 ms against 30 ms for a recompute; now, when over-deletion passes half of a group of more than 200 facts, it stops and the group is recomputed (about 45 ms). DRed was chosen over Backward/Forward because it reuses the semi-naive machinery Floor already has; Backward/Forward remains the better choice for dense graphs.
- **Message checks with blame** (`semantics/contracts.ts`, described [below](#step-3-checks-at-the-boundary-with-blame) and in [language.md](language.md#annotations)). Every message is checked against its handler's declared parameter types (its own, or its interface's) when it is delivered. One that doesn't fit is refused and logged as such, and the tick's errors blame the sender: the host, the console, an `at` or `when` block, or an actor, with the line of the send. The check goes inside lists, records, options, constructor fields and actor references, and says which part doesn't fit. All messages are checked, not only the host's, because a send whose target is only known at run time can't be checked statically; messages that the checker already verified always pass.
- **Lattice columns, `prev` and `test` blocks** (`semantics/engine.ts`, `semantics/testing.ts`, described in [language.md](language.md#min-and-max-columns) and [design.md](design.md#the-reactive-core)). `relation dist(node, d: min)` keeps the best value per group inside recursion, so shortest paths take two rules; inputs that gain facts extend the answer semi-naively, and inputs that lose facts recompute the group. `prev rel(...)` reads the last tick through a hidden input relation the runtime sets at commit, at no cost, which gives edge detection and per-tick counters inside rules. `test "name" { expect … at/by N; without at N { … } }` checks the timeline from the command line (`--test`), the playground's Tests tab and `Floor.test`; the story example's test is the "what if Ben never came?" experiment. 1,000 random programs with `min`/`max` columns and `prev` match evaluation from scratch at every tick. Not done: `was … at N` and `since` in rules, and counting for lattice deletions.

Code in proposals uses Floor's default syntax. New notation, like type annotations, would go through the syntax layer like everything else, so other syntaxes can spell it their own way.

## Contents

- [Where Floor is today](#where-floor-is-today)
- [Part 1: Types](#part-1-types)
- [Part 2: Incremental updates](#part-2-incremental-updates)
- [Part 3: Other ideas worth bringing in](#part-3-other-ideas-worth-bringing-in)
- [Suggested order](#suggested-order)

## Where Floor is today

The numbers below come from `npm run bench` (`scripts/bench.ts`) and from small programs run against the current engine.

### Types

Floor is dynamically typed. The checker already catches unknown names, arities, constructor arity, impure functions, unsafe rules, cycles through negation, and interfaces whose classes lack a handler. Everything else is found while the program runs. The interpreter has about fifteen kinds of type error, including:

- can't add, compare or join these values;
- `if` needs true or false;
- no such field;
- not a function;
- `in` needs a list;
- no match arm fits.

Where the error happens decides what it costs:

| Mistake | What happens today |
|---|---|
| `rule adult(p) if born(p, y), y >= "18"` | Runtime error in the rule: *Can't compare number with string*. After tick 0 this rolls the whole tick back. |
| `match e { Storm => 1 }`, then `f(Calm)` | Runtime error: *No match arm fits Calm*. |
| `@ben <- lern("x")` (typo) | The message is logged as *not understood* one tick later. |
| `rule told(n, s) if Character.name(c, n), knows(n, s)`, where `knows` holds actors but `n` is a name | **Nothing.** The join silently finds no rows. |

With type inference (step 2 below), the first and last rows are compile errors, and the other two are compile-time warnings.

The last row is the important one. In a logic language, many type errors produce no error at all, just an empty answer. That is the hardest kind of bug for a learner to find.

### Incremental updates

After tick 0, the five examples evaluate a rule group 83 times:

| | skipped | incremental | recomputed |
|---|---|---|---|
| Rule groups after tick 0 | 36 | 31 | 16 |

All 16 recomputations have the same cause: an aggregate read a relation that changed. They are `total` and `items` (both `sum`) in the cart example, and `richest` (`max`) in the bank example. Each recomputes the whole aggregate, even when one row of one group changed.

The synthetic benchmark computes reachability over a chain of 400 edges (80,200 `reach` facts). Each tick removes one edge near the end, and the next tick adds it back:

| Tick | Work |
|---|---|
| remove one edge | `reach` **recomputed: 79,006 derivations** |
| add it back | `reach` incremental: 1,194 derivations |

Removing a fact from a recursive rule group recomputes the group from scratch, so a removal costs about 66 times as much as the matching addition. The right cost for both is about 1,200 derivations, the number of `reach` facts that actually depend on that edge.

There are also hidden costs that the stats don't show:

- **Clone per tick.** An incremental group copies its whole previous relation each tick (`TupleSet.clone()`), so even a one-fact change costs time proportional to the relation's size.
- **Indexes dropped on delete.** Deleting any fact from a relation throws away all its indexes, so the next lookup rebuilds them from scratch.
- **Changed base relations are copied too**, once per tick, to keep history immutable.
- **Checks and reactions start from zero.** Every `never`, `warn` and `when` query runs from scratch every tick. `when` then compares the full answer with last tick's to find what is new.

## Part 1: Types

### What other languages do

| Approach | Languages | What it gives | What it costs |
|---|---|---|---|
| Full inference | Haskell, OCaml, Elm, Gleam, F#, Flix | Strong guarantees with no annotations; ADTs and exhaustive matching | Error messages can point far from the mistake; no escape hatch |
| Gradual, unsound | TypeScript, Python (mypy, pyright), Luau, Hack | Add types a little at a time; `any` when you need it; very familiar | Types can lie at runtime |
| Gradual, sound, with blame | Typed Racket, Reticulated Python | Checks at the boundary between typed and untyped code, and errors that say *who* broke the promise | Runtime checks at boundaries |
| Success typing | Erlang's Dialyzer | Reports only errors that will definitely happen, so it is never wrong when it complains | Catches less |
| Typed relations | Soufflé (`.decl edge(x: number, y: number)`, subtypes), DDlog, LogiQL (types are unary predicates; functional dependencies `age[p] = n`), CodeQL (a class *is* a predicate), Flix (typed predicates) | Catches join mismatches, the silent bug above | Declarations, unless they are inferred |
| Modes | Mercury | Which arguments must be bound when a predicate is called | Floor's safety analysis already is a simple mode system |
| Effects in types | Koka (`total`, `div`, `exn`, `io`), Flix (purity polymorphism), Unison (abilities) | One rule for "functions are pure", "reactions can't insert", and so on | More to read in a type |
| Exhaustive matching | Rust, Swift, Elm, Gleam, Kotlin sealed classes, TypeScript discriminated unions | "You forgot the `Loss` case" at compile time | Needs closed ADTs, which Floor's `type` already declares |
| Typed messages | Akka Typed (`Behavior[T]`), Gleam OTP (`Subject(msg)`), Pony, Swift actors (`Sendable`) | A send is checked against what the receiver understands | Actor references need a type |

### Proposal: gradual types, inferred first, built around relations

**Principles:**

- Every program that runs today keeps running. Annotations make checks stricter and never change meaning.
- Types describe what a column, field, parameter or message argument *holds*. Nothing dispatches on them, so they can be erased.
- This keeps the layer split. The type language goes in `core/`, and the checker in a new `semantics/types.ts` pass over the model. The model gains only optional `ty` fields that the semantics ignores.

**The types:**

- `Number`, `String`, `Bool`;
- `List(T)`, and records `{name: String, age: Number}` (structural, with Elm-style extensible rows);
- the ADTs from `type`, plus `Option(T)`;
- actor references `Ref(Character)` or `Ref(Account)` (class or interface);
- functions `(A, B) -> C`;
- `Any`.

Relations get column types, and actor state gets field types.

#### Step 1: infer, and report only certain errors

This step needs no syntax change. Types are inferred by unification across the whole program:

- every fact, rule head and `insert` adds evidence about a relation's columns;
- every state field's initial value and `:=` adds evidence about its type;
- every `spawn` and `Class(x)` atom tells which actors a variable can hold.

Where the evidence conflicts, or inference can't decide, the type is `Any`. The checker reports an error only when it is certain the program would fail. This is Dialyzer's rule: it is what makes types safe to add to a language where nobody wrote any.

The four mistakes in the table above would become compile errors:

```floor sketch
rule told(n, s) if Character.name(c, n), knows(n, s)
//   'n' is a String here (Character.name holds names), but knows' first column
//   holds Character actors (from: insert knows(self, secret)). This query can
//   never match.

@ben <- lern("x")
//   Character has no handler 'lern'. Did you mean learn?

fn f(e) = match e { Storm => 1 }
//   Warning: this match doesn't handle Calm.
```

Two more things come with this step:

- **Exhaustiveness warnings** for `match`. Floor's ADTs are closed, so this is the standard algorithm from Rust and Elm.
- **Inferred types shown in the playground**: as column headers in the State tab, and on hover in the editor. Beginners see types before ever writing one. This is how TypeScript in an editor teaches people JavaScript's types.

**What was built** (`src/lang/semantics/types.ts`). Inference is an abstract interpretation rather than unification: a type is a set of kinds of value (numbers, strings, lists of T, records, constructors, actors of given classes, functions, `any`), and the pass runs over the whole program until the types of relation columns, actor fields and function results stop growing. Recursive data is cut off at depth 4. Differences from the plan above:

- Values from outside are `any`. The host can send any message with any arguments, so handler parameters, and the state and relations they feed, are often `any`. A field updated with `balance + amount` is `number | string`, because `+` with a string joins text.
- What is reported as an error, only when it is certain to fail if the code runs: a join or pattern that can never match; `+ - * / % < > ++ and or not` on kinds they reject; a condition that is never true or false; a field no value has; calling a non-function; `in` or `...` on a non-list; a builtin given the wrong kind or number of arguments; a call with the wrong number of arguments.
- What is a warning: a `match` that doesn't handle every case (with an example of a missing value, such as `Some(Calm)` or `[_, _, ..._]`), and a message that no possible receiver handles, or handles with a different number of arguments. Unknown messages are warnings, not errors, because the runtime treats them as logged events rather than failures; the objects example sends one on purpose.
- The playground shows warnings above every tab and the inferred type under each column heading in the State tab. `npm run floor -- file.floor --types` prints them. An editor with the [language server](tooling.md#in-an-editor) shows them on hover; the playground's editor doesn't yet.

#### Step 2: optional annotations

```floor sketch
type Shape = Circle(r: Number) | Rect(w: Number, h: Number)
fn area(s: Shape): Number = match s { ... }

relation born(who: String, year: Number)

interface Account { deposit(amount: Number)  withdraw(amount: Number) }
actor Savings(owner: String) : Account {
  state balance: Number = 0
  pub on deposit(amount) { balance := balance + amount }   // amount: Number, from the interface
}
```

- `name: Type` is the most widely shared notation (TypeScript, Python, Kotlin, Swift, Scala, Rust, Gleam), so it is the default.
- The syntax layer could offer Haskell-style signatures (`area :: Shape -> Number`) as an option.
- An annotated part of a program is checked strictly: `Any` doesn't silently flow into it.

#### Step 3: checks at the boundary, with blame

Untyped values can enter a program in only three ways:

1. from the host (`rt.send`);
2. from the console;
3. from unannotated code.

Floor already has a natural checkpoint for the first two: **messages are values delivered at the start of a tick**. A message's arguments can be checked against the handler's types when it is delivered. If they don't match, the message is refused, and the log blames the sender, which `MessageLog.from` already records:

> `deposit("ten")` from the host was refused: deposit expects a Number for amount.

*(Done in step 8. The message as built: `deposit("ten") to @acct from the host was refused: Savings.deposit expects a Number for amount, but got "ten"`.)*

This is Typed Racket's design (contracts with blame) at the one boundary Floor already has. It costs one check per message, not one per operation.

#### Step 4: effects (prototyped)

A prototype is in `semantics/effects.ts`; see [effects.md](effects.md). It uses fixed effect sets per context rather than Koka-style rows with polymorphism.

Before the prototype, the checker enforced these effect rules, each as its own special case:

- functions are pure;
- rules can read relations but not `now`;
- handlers may change state;
- reactions may send messages but not insert facts.

Koka-style effect rows would make them one rule, `pure ⊂ reads ⊂ handler` (with `sends` and `emits` as separate rows). That gives clearer errors, and lets a higher-order function like `map` be pure when its argument is (as Flix does).

### Keys: one row per key, and updates in place

Several languages agree on this idea: LogiQL functional dependencies (`balance[who] = b`), SQL `PRIMARY KEY`, Soufflé's `choice-domain`, and Datomic's cardinality-one attributes.

```floor sketch
relation in_cart(item: String key, qty: Number)

pub on add(item, qty) {
  insert in_cart(item, in_cart[item].getOr(0) + qty)   // replaces the old row
}
```

This is three statements today: a `sum` over a comprehension, a `delete`, then an `insert`.

What a key gives:

- **A built-in check.** At most one row per key, enforced like a `never` check.
- **Upsert.** Inserting a row with an existing key replaces the old row.
- **A lookup expression.** `in_cart[item]` returns `Some(qty)` or `None`. It looks like a dictionary lookup in Python or JavaScript.
- **Planning.** The planner knows a keyed lookup returns at most one row.
- **Incremental maintenance.** A replacement is one delta with one row out and one row in.

## Part 2: Incremental updates

### What exists

| Technique | From | What it handles |
|---|---|---|
| Semi-naive evaluation | Bancilhon 1986 | Insertions, including recursion. *Floor has this.* |
| Delete and re-derive (DRed) | Gupta, Mumick & Subrahmanian 1993 | Deletions, including recursion. *Floor uses it for recursive groups; non-recursive ones re-derive only affected solutions.* |
| Counting | Gupta et al. 1993 | Cheap deletions in non-recursive rules: each fact keeps its number of derivations |
| Backward/Forward | Motik et al. 2015 (RDFox) | Recursive deletions, checking alternative derivations before deleting, so it over-deletes less than DRed |
| Differential dataflow | McSherry et al. 2013 (Materialize, DDlog) | Everything, including recursion, using multisets over partially ordered time |
| DBSP | Budiu, McSherry, Ryzhyk & Tannen 2023 (Feldera) | The algebra behind it. Changes are Z-sets (tuples with integer weights), every operator has an incremental form, and recursion uses a nested clock. |
| Incremental aggregates | Materialised views (Oracle, Materialize, Flink) | State per group; `min`/`max` need a multiset of values |
| Lattices | Flix, Bloom^L, Datafun, Ascent, Dyna (`min=`) | Monotone aggregates *inside* recursion, such as shortest paths |
| Demand and memoisation | Adapton, Salsa (rust-analyzer), Jane Street's Incremental, Excel | Recompute only what someone reads, and cache pure functions |
| Persistent data structures | Clojure, Datomic, Immutable.js (HAMT, Bagwell 2001) | New versions share structure with old ones, so history is cheap |

### Proposals, smallest first

**1. Stop paying for unchanged data.** *(Done.)*

- Store relations and their indexes in persistent hash maps (HAMTs). An update costs O(changes · log n) instead of O(n), and every tick's version shares structure with the previous one. History, which the playground's timeline needs, stops costing a copy per tick.
- Remove deleted rows from index buckets instead of clearing the index.
- Cost: small, and contained in `tuples.ts` plus its callers.
- This is also what makes time-travel queries ([Part 3](#time-travel-and-temporal-operators)) cheap.

**2. Count derivations.** *(Done differently: see below.)*

- Give each derived fact a count of its derivations. A deletion subtracts from the count, and the fact goes away at zero, so non-recursive groups never need to re-derive.
- With counts, `not q(x)` is incremental too: a fact added to `q` is a delta of −1 for the rules that read `not q`.
- Counts also make comprehension semantics precise: an element is in the list while its count is positive, which is the set semantics Floor already has.

What was built instead of counting: for each rule, the engine re-derives only the solutions a change can affect, found by delta plans for positive atoms and by *keys* for `not` and other reads (`not price(item, _)` is keyed by `item`). Tuples that may be gone are checked for another derivation instead of carrying a count. This keeps no per-fact state between ticks, so there is nothing to roll back when a `never` check rejects a tick, and it works for rule heads with expressions. The cost is a re-derivation query for each tuple that may be gone. Counting can replace it later without changing anything else.

**3. Incremental aggregates.** *(Done, with running state per group; see [design.md](design.md#the-reactive-core).)*

- Recognise the pattern `v = agg([e for query])`, where the query's variables split into group keys (bound outside) and element variables.
- Keep state per group:
  - `count`, `sum` and `avg` as running totals updated by weighted deltas;
  - `min` and `max` as a counted sorted map, so removing the current minimum doesn't need a rescan.
- This removes **all 16 recomputations** in the examples.
- A simpler first step is to recompute only the groups whose key appears in the delta.

**4. Recursive deletions.** *(Done, with DRed.)*

- Extend delete-and-re-derive to recursive groups, or use Backward/Forward.
- On the chain benchmark, DRed over-deletes only the `reach` facts that went through the removed edge (about 1,200), then tries to re-derive each one. That is about 60 times less work than the 79,006 derivations a recompute did.
- DRed over-deletes badly on graphs with many alternative paths. Backward/Forward checks for an alternative before deleting, so it is the better choice if Floor is used for graph-heavy programs.

**5. Checks, reactions and watches as views.**

- Make `never`, `warn`, `when` and `watch` derived views that the engine maintains like any rule. Today each runs from scratch every tick.
- A `when` reaction then fires on exactly the *additions* to its view's delta. That is DBSP's definition of a change subscription, and it removes `whenPrev` and the string comparison of answers.
- The host API improves in the same way. `rt.watch` can hand the callback `{added, removed}` rather than the full answer, like Materialize's `SUBSCRIBE` or Svelte stores.
- One idea ("a reaction is a subscription to a delta") replaces three mechanisms, which is also easier to teach.

**6. Lattice columns: aggregates inside recursion.**

Floor rejects aggregates in recursion (stratification), so shortest paths can't be written today. Lattice semantics allow monotone aggregates where stratified ones are refused:

<!--
```floor
relation edge(x, y, w)
```
-->

```floor more
relation dist(node, d: min)            // keep the smallest d per node
rule dist("home", 0) if edge("home", _, _)
rule dist(y, d + w) if dist(x, d), edge(x, y, w)
```

- This comes from Flix's lattice semantics, Bloom^L, and Dyna's `min=`.
- It is naturally incremental for insertions. Deletions need counting (proposal 2) or a recompute of the group.
- It also makes "best so far" state, which stories and games often want, expressible as a rule.

As built (step 9): as above, except that the starting row comes from a rule (`rule dist(n, 0) if home(n)`), since a relation computed by rules can't also have facts. Deletions recompute the group. See [language.md](language.md#min-and-max-columns).

**7. Demand and memoisation.**

- Floor enforces that functions are pure, so a function called from a rule can be cached by its arguments with no risk. This is the safety Salsa and Adapton rely on.
- Relations that nothing reads (no rule, check, reaction or watch) need not be maintained.
- A handler can query any relation at runtime, so the rule would have to be like a spreadsheet's: compute on first read, then maintain.

**8. In the long run: build the engine on DBSP.**

- Proposals 2 to 5 are each a special case of one algebra:
  - changes are Z-sets;
  - rules are compositions of join, map, filter and aggregate operators;
  - a recursive group is a fixpoint on a nested clock;
  - Floor's tick is DBSP's outer clock.
- Rewriting `engine.ts` (about 220 lines) as an operator graph would replace three evaluation modes and two deletion strategies with one rule: *the change in a view is the change of its operators, composed*.
- The Dataflow tab could show operators and the weights flowing through them. "A change is a fact with weight +1 or −1" is a model a learner can hold in their head.

## Part 3: Other ideas worth bringing in

### Time travel and temporal operators

Several systems let a program look at the past: Datomic's `as-of` database values, Dedalus's `@next`, Lustre's `pre` and `->`, Lucid's `fby`, and past-time temporal logic (`since`, `previously`).

```floor sketch
was knows(@dov, s) at 3                       // what was true in scene 3
rule moved(c) if Character.place(c, p), prev Character.place(c, q), p != q
rule scared_for(c, 3) if Character.mood(c, Afraid) since 3 ticks
```

- With persistent relations, older ticks are already in memory, so this mostly needs a query form.
- A teaching story can then ask "what did Ana know in scene 3?" without logging it by hand.
- `prev` would also give edge detection inside rules, the same idea as `when`.

As built (step 9): `prev` only, as a hidden input relation that holds the last tick. `was … at N` is covered for tests by `expect … at N`; in rules, and `since`, it is not done.

### Why, and why not?

Inspirations:

- Soufflé's provenance (`explain`);
- the Whyline, a debugger built around "why did?" and "why didn't?" questions, studied with novice programmers;
- `EXPLAIN` in SQL.

Proposal:

- In the playground, clicking a derived fact shows the rules and facts that produced it, as a tree.
- Asking about a fact that is *not* there shows the first body item that failed. For example: "`told(n, s)` needs `knows(n, s)`, but no `knows` row has a String in its first column".

Counting (proposal 2) makes this cheap: keep one witness derivation per fact. For a language meant to teach logic programming, this may be the single most useful debugging feature.

As built (step 5), no witnesses are kept: step 3 used re-derivation rather than counting, and the same re-derivation answers "why" when it is asked. See [design.md](design.md#explanations).

### Tests and scenarios in the program

Inspirations: Pyret's `check:` blocks (a teaching language), Python doctests, Rust's `#[test]`, and Gherkin's *given / when / then*.

```floor sketch
test "Dov only learns the secret because Ben came to the lighthouse" {
  expect knows(@dov, _) by tick 6
  expect not knows(@dov, _) given { without at 3 }
}
```

- A test is a program run with assertions about its timeline.
- `without` reruns the program with a block removed. That is the playground's "delete scene 3" experiment, written down.

As built (step 9), with `by 6` instead of `by tick 6`, and `at N` for one tick.

### Choice and search

Examples are clingo's choice rules (`{ scene(S, T) }`), Soufflé's `choice-domain`, MiniZinc, and Prolog backtracking.

- A bounded `choose` would answer questions like "is there an order of scenes that satisfies every `never`?".
- It belongs in its own clearly marked sub-language, because search breaks Floor's "every program terminates quickly" promise.
- This was already in the open questions. Nothing found in this pass changes that judgement.

### Supervision

Erlang/OTP supervisors and Akka give a policy for when an actor's handler fails:

- skip the message, as Floor does today;
- restart the actor in its initial state;
- stop it, and let rules see that it stopped.

Supervision makes "let it crash" teachable, and it fits Floor's ticks: a restart is a state change at the end of a tick.

### Capabilities

E, Pony and Newspeak treat object references as capabilities: you can send only to actors you hold a reference to. In Floor, any `@name` is global today.

Making global names explicit (`spawn shared @bank`) and passing other references in messages would teach encapsulation more honestly. It would also make Step 3's typed boundaries tighter.

### Modules

Files can import named definitions from each other and from a standard library: see [Imports and libraries](language.md#imports-and-libraries). This is a first version, to find out how it feels. Open questions:

- **What the prelude holds.** It has the functions that programs can hardly be written without. The rest is in libraries, which this repository's JavaScript environment still brings into scope. Leaving them out by default would make every program say what it uses.
- **Passing on an import.** A file can't make public what it imported (`pub from "dice.floor" use roll`), so a library can't be split into files behind one front.
- **Finer visibility.** `pub` is all or nothing. Rust has `pub(crate)`; an actor might open a message to its own class, or to one interface.
- **How `pub` is written.** A marker on each definition, as in Rust and Gleam. Alternatives are one list at the top (Elm, Haskell), or a `pub` section.
- **Checks.** A file can't pass on its `never` and `warn` checks, because they have no names.
- **Whole-file imports.** `from "dice.floor"` with no list, or under a prefix as in Elm and Gleam, would shorten long lists but hide where names come from.
- **Packages.** There is no way to import from another project, or to say which version.

## Suggested order

| # | What | Gives | Cost | Needs |
|---|---|---|---|---|
| 1 ✓ | Persistent relations; keep indexes on delete | Removes the O(n) cost per tick; history and time travel become cheap | S | — |
| 2 ✓ | Type inference: certain errors only, exhaustiveness, message checks, types shown in the playground | Catches the silent join bug and about 15 kinds of runtime error before running, with no syntax change | M | — |
| 3 ✓ | Counting and incremental aggregates | Removes all 16 recomputations in the examples; incremental `not` | M | 1 |
| 4 ✓ | Checks, reactions and watches as views; delta callbacks | One mechanism for reactivity; cheaper ticks | S–M | 3 |
| 5 ✓ | Why / why-not in the playground | The biggest debugging aid for learners | M | 3 (witnesses) |
| 6 ✓ | Optional annotations, keys and upsert | Typed relations and messages; simpler state-as-facts code | M | 2; syntax layer |
| 7 ✓ | Recursive deletions (DRed, or Backward/Forward) | About 60 times less work on the chain benchmark | M | 3 |
| 8 ✓ | Message checks with blame at the host boundary | Sound gradual typing where untyped data enters | S | 6 |
| 9 ✓ | Lattice columns, time travel, `test` blocks | New things programs can express | M each | 1, 3 |
| 10 | Engine on DBSP | Replaces 3, 4 and 7 with one algebra | L | — |

Steps 1 to 9 are done (see [Progress](#floor-design-second-pass-types-incremental-updates-and-more) at the top). Steps 1 and 2 were chosen to go first because:

- They are independent of each other.
- Neither changes the language anyone writes.
- Step 2 is the largest single improvement in what Floor can teach: it turns the silent empty answers of a logic language into explanations.

If the engine is going to be rewritten anyway, step 10 can take the place of steps 3, 4 and 7. In that case, do 1 and 2, then go straight to DBSP.
