# How far can Floor's relations go?

Research report and implementation plan. Original baseline: `c7b4362`. Experiment E and the weighted root calculations were verified on `04ea12e`. Stages 1 to 3 were implemented on top of `ad960b8` and released with [a hands-on guide](relations-guide.md). The seven questions that release left open have since been reviewed; the [decisions](#decisions) record what was decided, why, and what was done about each. A second round, in December 2026, answered the [open questions](#open-questions) and did stages 6, 6a and 6b. Stages not marked implemented are proposals, not a language specification.

**Start by making one relational definition reusable across several named relations.** Floor already knows how to check a mathematical law, compute a closure, and compare small possible worlds. What it could not do was accept an arbitrary table as an argument to a rule. That came first, before any solver or keyword for each law. The first deliverable was a single definition of transitive closure used on two different graphs, producing the same answers, explanations and reactive updates as two handwritten definitions. Compile-time substitution sufficed, so there is no runtime predicate dispatch.

## How to read this

Each item says which of these it is. A label is a claim about the state of the repository, and the tests named next to it check it.

| Label | Meaning |
|---|---|
| **Implemented** | In the language, documented and tested. |
| **Accepted** | Decided. Implement as described; some parts may already be implemented. |
| **Current behaviour** | Kept on purpose for now, with the reason. May be revisited; says what would reopen it. |
| **Proposed** | A design that needs a decision before it is built. |
| **Prototype** | Experimental code outside the language, in [experiments/](../experiments/README.md), with tests. Nothing in `src/` uses it. |
| **Research** | An open investigation. Nothing is committed. |
| **Parked** | Not started in this round. |

## The unifying goal

For the language-level goals behind this research and which experiments would help most, see [what Floor is for](purpose.md) and its [recommended priorities](purpose.md#recommended-priorities).

> Can Floor represent ordinary values, possible values, constrained values, weighted values, probabilistic values, expressions and relationships through a common relational foundation, without requiring the programmer to learn a separate programming model for each?

This is the guiding research question for the rest of this roadmap. Each stage, abstraction and implementation decision is evaluated against it, and against one rule of thumb: **minimize the number of distinct concepts a user has to learn, while maximizing expressiveness, convenience, consistency and composability.** Extend an existing concept before adding a mechanism for one capability. But don't remove a useful distinction just to look uniform: a unified model must make behaviour simpler to predict, not more ambiguous.

### One progression, one representation

What has been built and tested so far points to the same structure under each row: **a relation, whose rows are assignments.** The rows differ in how many there are, which columns identify them, and what extra columns they carry.

| Concept | Meaning | As a relation in Floor | State |
|---|---|---|---|
| Ordinary value | One known result. | A relation with one row and no choice columns. | Implemented (every value) |
| Alternative value | Several possible results. | Rows over a choice's identity: `root(x)` has rows `-4`, `4`. | Implemented in queries (experiment D); prototype for expressions ([parallel values](parallel-values.md)) |
| Domain | Which values are admissible. | A one-column relation, a test, or integer spans `s(lo, hi)`. | Implemented (stage 3, `set_*`, `span_*`) |
| Constrained value | Values satisfying relationships or conditions. | The rows of a join, filtered by the constraints. | Implemented in queries. Conditions on whole numbers narrow each other before values are tried, also through a rule too large to list (stage 6) |
| Weighted value | Results with explicit weights. | Rows with a weight column, keyed by assignment. | Implemented as library definitions (`normalize`, `weight_gap`) |
| Probabilistic value | Results with a justified distribution. | Weights normalized over disjoint, exhaustive assignments, under a stated model. | Stage 5a baselines and `normalize_by`; joint distributions are stage 5b |
| Expression value | A computation stored, composed or evaluated later. | A relation from its free variables to its result. | Research ([first-class](first-class.md)) |
| Function value | A callable computation. | A functional relation, called with its inputs. | Implemented as closures. Those with a name can be [in a row](language.md#functions-in-rows) |
| Relation value | A relationship queried, composed or passed. | A reference to a live relation. | Implemented at compile time (stage 1); at run time, research |
| Constraint value | A condition restricting assignments. | A relation of the assignments it admits. | Research |
| Hypothetical world | A consistent set of assignments or assumptions. | A world id joined to everything that holds in it. | Implemented as data and library definitions (`possibly`, `necessarily`), and in tests by running the program again ([other worlds](language.md#other-worlds)) |

The conceptual progression, with what Floor can say about each step today:

| Step | Notation (conceptual) | Floor today |
|---|---|---|
| A known value | `x ≔ 4` | `let x is 4` in a block |
| Possible values | `x ∈ {-4, 4}` | `x in [-4, 4]` in a query |
| A relationship | `x² = 16` | `square(x) = 16` or `square(x, 16)`, run backwards ([equations](equations.md)) |
| Narrowed | `x² = 16, x > 0` | `square(x) = 16, x > 0` |
| A distribution | `P(x = -4) = 0.1` | `fact root(-4, 1), root(4, 9)` and `normalize(root, x, p)` |
| A derived value | `y = x + 1` | `y = x + 1` in the same query: the pair `(x, y)` is kept |
| A shared choice | `z = x - x` | `0`, because `x` is one binding |

In Recommended, `fn square(x) is x * x` defines a function. The equation `square(x) = 16` and the membership test `x in [-4, 4]` give the same two solutions. Neither chooses a root, assigns probabilities or updates state. An actor's `x := x + 1` instead relates two values across a change: x′ = x + 1.

The same row structure carries the distinctions the language must not lose:

| What | How Floor keeps it apart |
|---|---|
| What has occurred | A fact in a committed snapshot. Only an authorized transition makes one. |
| What is known | A row derived from committed facts. |
| What is possible | A row of a relation of alternatives, or a valid world. |
| What is admissible | Membership in a domain: a relation, a test or a span. |
| What is necessary | `necessarily(valid, holds, a)`: true in every valid world, when there is one. |
| What is supported by evidence | Rows of evidence, keyed by source or observation. |
| What is probable | A normalized weight under a stated model. Finding several answers assigns no probability. |
| Undefined | The well-founded semantics: neither true nor false (`undefinedFacts`). |
| Not yet computed | A query not yet asked; in the prototype, rows not yet observed. |
| Cannot be computed | "Can't be listed", "never bound": refused, with the reason. Never an empty answer. |
| Search incomplete | A budget ran out. Some answers, not all; never "none". The tick is rejected; only the host can ask for what was found ([decision 9](#9-a-search-that-is-too-large)). |
| Hypothetical | A world id. Evaluating a world never makes it the actual one. |

The aim is that a user can start with ordinary calculation, introduce an unknown when needed, relate unknowns, constrain them step by step, attach evidence or weights, and keep deriving conclusions with the same expressions, without switching paradigms. It is not to make Floor an unrestricted solver, make every computation reversible, or make every operation uncertain. Unsupported operations, incomplete searches and resource limits stay explicit.

## Decisions

The seven questions of the first release, as reviewed, then (from 8) the second round's. Each records the decision, its label, the reasoning, the alternatives and what became of them, what was done, and what is left.

### 1. Relation parameter annotations

**Accepted, implemented.** Inference stays. A parameter may also be marked.

```floor
fact road("village", "harbour", 4), road("harbour", "lighthouse", 3), road("village", "lighthouse", 9)

rule reach(edge: Relation, x, y) if edge(x, y)
rule reach(edge, x, z) if reach(edge, x, y), edge(y, z)

relation shortest(edge: Relation(Any, Any, Number), x, y, d: min)
rule shortest(edge, x, y, d) if edge(x, y, d)
rule shortest(edge, x, z, n) if shortest(edge, x, y, d), edge(y, z, e), n = d + e

rule by_road(x, y, d) if shortest(road, x, y, d)
```

- **What it means.** `edge: Relation` makes a column a relation parameter whatever the body does with it; a rule that then uses it as a value is an error. A mark on any rule of a definition marks it for all of them. `Relation(T, …)` also gives the columns of the relations it accepts: their number is checked when a use is made, their types once the argument's columns are inferred. In a signature, the other columns' types, keys and `min`/`max` become each use's own, so `shortest(road)` keeps the shortest distance per pair. A generic definition could not have a signature before, so this is new expressiveness, not only documentation.
- **Reasoning.** Floor's types are gradual: an annotation documents and checks, and never changes what a program that already ran means. `Relation` reuses the type annotation syntax and the existing relation signature, so there is nothing new to learn beyond one type name. The library now marks its parameters, so reading it shows which columns are relations.
- **Alternatives.** A mandatory sigil (`&edge`): rejected for now, as the decision asked, because it would complicate every definition and the sigil profiles leave relation names unmarked. A sigil as an option: deferred to research. A separate keyword for definitions: rejected, as it would add a concept where a type suffices.
- **Remaining (research).** Capabilities as part of the type (listable, callable, which directions it can run in); `Relation` as the type of a value, if relations become values ([first-class](first-class.md)); whether relation identity belongs in the sigil system, across profiles.
- **Tests.** [generics tests](../tests/generics.test.ts), "declared relation parameters".

### 2. Relation naming and host access

**Accepted, implemented.**

- **What it means.** `rt.select("reach(trusts)", pattern)`, `rt.relation(…)` and `rt.undefinedFacts(…)` accept the name people read, as well as the internal `reach[trusts]` and a plain alias. Neither form makes a use the program doesn't have: that is an error that says how to add one (`Use it in a rule, or name it: relation … = reach(friends)`).
- **Reasoning.** One representation for people everywhere: Floor source, the playground, explanations, `--types`, tests and host calls. A read must not add rules to a running program, so specialization stays at compile time, with its guarantees for ownership, private state, history, effects and execution.
- **Alternatives.** Creating a use on demand: rejected as a side effect of reading. As an explicit capability: deferred to research, separately.
- **Tests.** [generics tests](../tests/generics.test.ts), "relation arguments from a host".

### 3. The implicit library, and shadowing

**Current behaviour: the library is `unstable_relations`, which can be [imported](language.md#the-standard-library) and which the JavaScript environment also brings into scope. The program's own definition wins. Implemented: a hint, and explanations that name the library.**

- **What it means.** A program that gives a library name a meaning of its own gets a non-blocking hint, in the CLI (`… (hint)`) and the playground: `'closure' is also the name of a library definition, closure(r, x, y). Here 'closure' means this program's own; rename it to use the library's.` It compiles and runs as before. An explanation through a library rule names that rule at the line that used it (`by the library's rule closure(r, x, z) if closure(r, x, y), r(y, z), used at line 2`), and an error inside one says `(in the library's closure(sq), used on line 2)`.
- **Reasoning.** Learners shouldn't need an import before the first `closure`, so the environment has it; a host that wants imports to be explicit passes `env: []`. Shadowing must never stop a program, but it shouldn't be silent either.
- **Alternatives.** Requiring an import everywhere: possible now that there are modules, and an [open question](design-next.md#modules). A prefix on every name: rejected. A warning: rejected, because shadowing is legitimate.
- **Longer term (research).** A wider standard library, as Python's: relational algebra, sets, integer domains, mathematics, probability and statistics, constraints and solving, written in Floor or natively, with the difference invisible where the observable semantics are the same. The library is already grouped that way (relations, domains, sets, spans, worlds, evidence), so each group can become a module.
- **Known effect, since removed.** Two learner examples define `total` ([00-learn](../examples/00-learn.floor), [03-reactive](../examples/03-reactive.floor)) and showed the hint. The library now says `comparable` ([decision 11](#11-comparable-not-total)).
- **Tests.** [library tests](../tests/library.test.ts).

### 4. Arity, set operations and domains

**Accepted, implemented: fixed arity; separately named set operations; integer spans with explicit finite sets as the reference. Research: the rest of the domain work.**

- **Sets.** One-column relations get their own names: `set_union`, `set_intersection`, `set_difference`, `set_complement(a, d)`, `set_product`, `set_image(r, a)`, `set_subset` / `set_subset_gap`, `set_equal`, `set_disjoint`. The binary operations keep their names. A test (a Boolean function) can be intersected with or taken from a set that lists its members, but not listed: `set_union(even, small, x)` is refused with the reason.
- **Integer spans.** `s(lo, hi)` holds the integers from `lo` to `hi` inclusive; rows may overlap. `span_restrict` and `span_gap` test given values for membership, `span_union`, `span_intersection`, `span_difference` and `span_normal` give maximal disjoint spans, and `span_size` counts. All of them work from the ends alone: `[0, 1000000]` minus `{3, 5}` is `[0, 2] ∪ {4} ∪ [6, 1000000]` (experiment D's `allowed`, scaled up), and no relation in that program has more than a few dozen rows. Only `span_values` lists integers.
- **Naming.** A `set_` prefix rather than overloading `union`: the binary operation keeps its name and meaning, and in a future `sets` module `set_union` becomes `sets.union`. `span` rather than `range`, which is already the builtin list `range(a, b)`, and rather than `interval`, which suggests real numbers.
- **Reasoning.** Ordinary Floor definitions sufficed, so there is no new mechanism. Every span operation is checked on random spans against explicit finite sets, both in JavaScript and in Floor itself (`set_union(span_values(a), span_values(b))`), as the decision asked.
- **Alternatives.** Arity-polymorphic definitions: deferred until there is a compelling case or a natural place in the type system. A native interval type: deferred; spans as rows suffice so far.
- **Remaining (research).** Unbounded ranges (an open end needs a representation that every span operation understands, such as `None` in that column, or a separate relation of half-open spans); exclusive bounds (for integers `lo < x < hi` is the span `[lo + 1, hi - 1]`; for real numbers it needs real intervals); interval arithmetic (`x + y` of two spans is a span; products and division are not); symbolic narrowing of a choice's spans by a constraint (prototyped in stage 3a); and the three questions a domain can answer: is this value a member, find one member, list them all.
- **Keep apart.** The *domain* (admissible values), the *choice* drawing from it (its identity), the *support* (values currently possible, with positive weight), and the *distribution* (normalized weights). A zero weight removes a value from the support, not from the domain: `normalize` keeps it with probability 0.
- **Tests.** [library tests](../tests/library.test.ts), "sets" and "integer spans".

### 5. Comprehensions, aggregation and evidence identity

**Current behaviour, kept and documented: a comprehension has one element per distinct binding of its named variables. Implemented: a hint where this is likely to surprise, and evidence definitions that name their identity columns.**

- **What it means.** `[p for cause(_, p)]` merges equal `p`; `[p for cause(id, p)]` keeps one element per source. The hint appears where `_` is in what a comprehension queries and the list goes straight to `sum`, `avg`, `fold` or one of the program's functions: `In [1 - q for cause(_, q)], rows of 'cause' that differ only at '_' give one element, so product combines equal values once. If each row should count, name that column: cause(source, q). If each value should, say so: [1 - q for cause(_, q)].unique()`. `min`, `max` and counts of distinct names get none.
- **Identity until aggregation.** Two independent causes of `0.5` give `noisy_or(cause, p)` = `0.75`; two retellings of one cause give `0.5`, because the cause relation is keyed by source, not by teller. Two hypotheses of equal weight keep both contributions in `normalize`, which sums over the named hypothesis. Several derivations of one assignment are one row, so they add no mass. All four are tested.
- **Alternatives.** Bag semantics everywhere: rejected, because it changes existing aggregates (`len([y for edge(x, y)])` counts distinct `y`). An explicit form for row-counting collections: [deferred](#12-defaults-that-now-stand) until it is needed.
- **Tests.** [library tests](../tests/library.test.ts), "comprehensions over evidence"; [roadmap tests](../tests/roadmap.test.ts), stage 5.

### 6. Parallel values and alternative-valued expressions

**Research, with a prototype.** See [Parallel values](parallel-values.md).

- **What was compared.** Today's queries; a scoped `let x where …` lowered into one ordinary rule; and expressions that carry their alternatives as rows over the choices they depend on. Every behaviour the review listed is tested in each approach that can express it, and the second and third agree on 25 random scopes.
- **Finding.** An alternative-valued expression *is* a relation over its choices: combining is a join on shared choices, a constraint selects assignments, observing projects. Approach 3 adds expressiveness only where alternatives leave a scope (returned from a function, passed to `map`, stored), and those are relation-valued values: question 7.
- **Recommendation.** Adopt the semantics as the reference for stages 4 to 6 now; consider the scoped notation for expression positions (the console, `show`, function bodies), where a query can't go today; defer alternative-valued expressions until first-class relations are designed. Two findings affect Floor today: an arithmetic error in one binding fails the whole rule for the tick (since settled, [decision 8](#8-a-calculation-that-fails)), and spans make symbolic narrowing cheap (stage 6).

### 7. First-class relations, functions and expressions

**Current behaviour: known relations are resolved at compile time and are live definitions read at the snapshot asked for. Research: relations, functions, expressions, constraints and queries as values.** See [Relations, functions, expressions and constraints as values](first-class.md).

- **Reasoning.** No example needs a relation chosen at run time. Importing a relation from a module needs a name resolved at compile time, not a runtime value.
- **Finding.** Every construct in question is a relation with some columns as inputs, distinguished by capabilities the planner already tracks (listable, callable, directions, what it reads). Facts can't hold functions today, deliberately: a row needs equality, order and a printed form.
- **Next experiments, if wanted.** Compiled dispatch over a finite set of known relations; then pure closures in rows, with equality by code. Relations built at run time and expression values wait until parallel values or constraints need them.

### 8. A calculation that fails

**Accepted, implemented: a failure in a rule or a `never` check rejects the tick, and names the row. To consider: a third truth value for it.**

- **What was wrong.** This document said that an error "fails the rule for the tick". What happened was worse. At tick 0 an error emptied *every* derived relation. Later, an incremental update could commit a tick with rows silently missing. And a `never` check that failed let through the very row it was there to stop.
- **What it means now.** `1 / (x - 4)` in a rule rejects the tick, as a broken `never` does: `Division by zero, where x = 4`. On the initial state, or when time passing is what fails, there is no good state to go back to, so the program stops and says why. A failing `warn`, `when` or `watch` is reported, and the tick stands. The [reference](language.md#one-tick) has the table.
- **Which failures count.** Only one where the query's other conditions hold. So `x != 4, y = 1 / (x - 4)` never fails, in either order.
- **Reasoning.** Dropping just the failing row makes `not q(x)` true because of an error.
- **To consider.** Making the row *undefined*, neither true nor false, as the well-founded semantics already does for some loops. Everything that doesn't depend on it would go on, and `not` of it would not be true. That fits the aim that independent logic runs independently. It needs an answer to what a reaction, a check and a sum do with an undefined row.
- **Tests.** [error tests](../tests/errors.test.ts), including 60 random programs that must fail on the same ticks incrementally as from scratch.

### 9. A search that is too large

**Accepted, implemented: a limit that the host sets. Reaching it rejects the tick. Only the host can ask for partial answers.**

- **What it means.** A *candidate* is a row or list element that a query tries. A tick may try 10 million, and so may each query from the host: `searchLimit` in the runtime's options, `--search-limit` on the command line. `TickRecord.tried` says how many a tick tried.
- **Reasoning.** How far to search depends on the host's time and machine, not on what the program means. An unfinished search must never look like "no answer". So the limit isn't an ordinary failure: it stops the evaluation whatever the other conditions say, in a handler, check or watch too.
- **Partial answers.** `rt.search(query, { limit })` gives the rows found so far and `complete: false`. Each row is an answer; a missing one means nothing. Rules can't ask, because they would be wrong wherever a search was unfinished.
- **What it doesn't count.** Work inside functions (`map` over a long list), compiled or not. The limits on depth, rows and rounds are still separate.
- **Tests.** [search tests](../tests/search.test.ts), "a search that is too large".

### 10. Lists keep their order and repeats

**Accepted, implemented.** `[x for x in [3, 1, 3]]` is `[3, 1, 3]`, and a `for` block runs once per element. Facts still come sorted, each once. See [why, and how](list-comprehensions.md).

- **Left to do.** The hint on a sum or count over a list with repeats was for one release, and is gone. Whether sets, and lists whose elements are unique, become types of their own is [open](list-comprehensions.md#what-was-decided).

### 11. `comparable`, not `total`

**Accepted, unstable: the library's `total(r, d)` is now `comparable(r, d)`, with `comparable_gap`.** Programs want `total` for a sum, and learners met the hint in their first lessons. The word for "any two are related, one way or the other" is `connex`, which it was called first, but few know it. "Connected" means something else for graphs.

### 12. Defaults that now stand

Asked as open questions, and answered with the default. Each says what would reopen it.

| Question | Answer | Reopens if |
|---|---|---|
| A notation `let x where …` | No. A comprehension already solves equations in `show`, functions and tests: `[x for square(x) = 16]`. | A program needs several unknowns shared across expressions, outside a rule. |
| Choosing a relation by data | Deferred. [Functions](#25-a-row-can-hold-a-function-with-a-name) can be. | An example can't be written with a tag column. |
| Open-ended and real-valued spans | Deferred. | A search needs a domain without an end. |
| Weights combined along recursive rules | Deferred. A `max` column already finds the best path in a graph with cycles. | A model needs the *sum* over paths. |
| A form that counts rows | No. Name the column that tells rows apart. | Bags become a type (decision 10). |
| Marks on relation parameters (`&edge`) | No. `: Relation` is the optional mark. | Readers mistake them for values. |
| Probability factors as ordinary relations | Yes: [decision 14](#14-joint-distributions-are-ordinary-rules), at any size: [decision 15](#15-a-large-joint-rule-is-worked-out-where-it-is-used). | |

### 13. Conditions narrow a search in another rule

**Decided:** narrow across rules now, and build joint probabilities (stage 5b) after it.

- **What it means.** `rule sides(a, b, c)` can name every candidate and `rule triple(a, b, c)` can pick from them, without `sides` being listed first.
- **How.** The rule is put in place of the atom that uses it, so both are one query. Passing bounds down into a call (magic sets) would also reach recursive rules, but needs a relation for each way of asking. Nothing here rules it out.
- **When.** Only for a relation that would certainly pass 200,000 facts, which was an error. So no program that worked before is evaluated differently. The checker finds out with a short trial, and gives a hint. Where that depends on facts, the program finds out as it runs ([decision 15](#15-a-large-joint-rule-is-worked-out-where-it-is-used)).
- **What stays the same.** Answers, their order, errors and explanations are those of listing it. `why triple(200, 375, 425)` still shows `sides(200, 375, 425)`.
- **What a host sees.** `rt.query` and `rt.select` work, with conditions. `rt.relation("sides")` is an error, because an incomplete list must not look complete.

### 14. Joint distributions are ordinary rules

**Decided:** no new type or syntax. A factor is a relation from an assignment to a weight, a joint distribution is a join of factors, and a question is a sum over the variables it doesn't mention.

- **What was missing.** Only size. Rules gave the right answers from the start, but going through every assignment of 16 two-valued variables took 2.5 s, and of 20 was an error.
- **What was built.** `sum` of a product, `len` and `count` are worked out one variable at a time when they are large ([eliminate.ts](../src/lang/semantics/eliminate.ts)). It is variable elimination, the exact method for such models, but it is general: it also counts colourings, orderings and paths.
- **When.** After 5,000 candidates, so a small sum is added up as before and keeps its digits. Neither way is always quicker, and which one is can't be told ahead, so each then gets a share of the candidates in turn.
- **What can differ.** The last few digits of a sum of fractions. Whole numbers are the same.
- **When it declines.** If a calculation fails, a number overflows, or a product is too small to be a number, everything is added up after all. So an error means what it always did.
- **Too small to be a number.** `unstable_probability` works with logarithms, for evidence whose chance would round to 0 and look impossible. It has to be imported. (`ln` itself [is not](#28-words-from-mathematics) any more.)

### 15. A large joint rule is worked out where it is used

**Decided:** `rule joint(a, b, c, p * q * r) if …` is put in place in the queries that use it once it is too large to list. So a model is written once, and each question is a short sum over it. There is no new word.

- **When.** Its size depends on facts, so it isn't known until the program runs. When it is evaluated afresh, or an input has grown by a tenth, its facts are first counted one variable at a time, which is quick for a join of small tables. If that can't tell, it is listed until it passes 200,000. Either way it was an error before, so no program that worked is evaluated differently.
- **For good.** From then on the program does without the list, also if the facts get fewer again. A tick that is rejected changes nothing.
- **Which rules.** The relation's only rule, not recursive, which joins, compares and calculates. A comprehension, `let`, `match` or lambda in it needs the list, and so do `prev`, a key, a `min` column and a use inside a function.
- **A fact counts once.** Two ways to the same fact are one fact. So a sum over `joint` is done one variable at a time only if each hidden weight follows from the variables that are named, which is checked against the tables. A table with two weights for one assignment is added up in full, as it means something else.
- **What can differ.** The last digits of a sum of fractions, as in decision 14; in the tick where the rule gets too large, that can show as a change. And a calculation in the rule that fails is an error only if something needs that fact. The list needed them all.

### 16. Everyday programs

Asked after [74 exercises](exercism.md), and all built. Each is described in the [reference](language.md).

| Question | Decided |
|---|---|
| How is text taken apart? | By helpers with names (`chars digit replace repeat pad_left pad_right`), in the characters a reader sees. A letter with its accent is one. How a runtime does that is its own business. It follows Unicode's tables, so two hosts with different versions can disagree about a new emoji. |
| One form for failure | `Result(T, E)`, with `Ok` and `Error`. `map` and `and_then` work for it and for `Option`. |
| Loops | Recursion stays the only one. A tail call is free. What stops a runaway loop is a number of calls, set by the host, or by the program in [a comment](#30-front-matter-is-about-the-notation). |
| Whole numbers | `div(a, b)` rounds down, and `%` goes with it: `-7 % 3` is `2`. It was `-1`. |
| Two messages that both pass one check | A warning. A handler that looks up a row and inserts one with the same key is told to keep it in the actor's state. |
| Small notation | `numbered` and `windows`; either patterns; constants; patterns in lambdas; `[Number, String]` for a pair; `1e3`, `\r`, `\u{…}`; `forall [i, x] in …`; constructors in declared order; `now` in rules; `pub from … use`; Floor's own `log` and `exp`. |
| The hint about repeats | Gone, as planned in [decision 10](#10-lists-keep-their-order-and-repeats). |

### 17. The runtime says which effects there are

**Decided:** a program can only ask for what its runtime offers. The runtime lists its effects, so there is always a finite set, and an `emit` of anything else is an error before the program runs.

- **Not declared in the program.** A declaration there would say what the program hopes for. The runtime knows what it can do, and decides how.
- **A list, or the handlers.** `Floor.start(source, { effects: { print } })` needs nothing more. With signatures, `"heater(room: String, power)"`, the arguments are checked too.
- **For tools**, which only show effects, [a comment](#30-front-matter-is-about-the-notation) names those of the real runtime. It describes, and grants nothing.
- **Events.** `received(who, go(_))` and `emitted(print(_))` are relations that hold for one tick. A message is written as it is sent. There is no `event` mark for a program's own relations: nothing has needed one.
- **`emitted` only from outside.** A tick's effects aren't complete until its reactions have run, so a rule that read them could change them.

### 18. Left as it is

Asked, and answered with "not now". Each can come back with an example that needs it.

| Question | Answer |
|---|---|
| Should a failed calculation be undefined instead of rejecting the tick? | No ([decision 8](#8-a-calculation-that-fails)) |
| Sets and unique lists as types | No. A relation or `unique` has been enough |
| An inverse that the program declares | Wait for an example that can't be solved from its body |
| Working out a relation where it is used, though it could be listed | No. It makes speed hard to predict |
| 10 million candidates as the limit | Keep it. A host can choose another |
| The most likely assignment, one variable at a time; variables as data | When a model is too large to go through, or probability becomes a direction |
| `--coordination`: which parts could run apart | When distribution is a direction |
| Relations and functions chosen by data | Functions with a name [can be in a row](#25-a-row-can-hold-a-function-with-a-name). The rest waits |
| Passing on a file's checks; more kinds of visibility | No |
| Packages and versions | When a second repository wants a library |
| Rules in WebAssembly, or a second runtime | While the language is changing, neither |

### 19. A test can have its own setup

**Decided:** `fact`, `spawn` and `at` inside a test are there for that test only, and `without` leaves out facts as well as an `at` block. There is no new word. [Reference](language.md#a-setup-of-its-own).

- **The program is run again** from the start for each setup, as `without` did already. So a test can't touch the real run. Tests that change the same share a run.
- **A named block replaces** the program's with that name, at its tick. A new name comes after the program's last.
- **Checked like the program.** An error in a setup is found before anything runs. What a test adds is not there for the program, or for another test.
- **Used by** the story, which now also asks what would happen if Ben stayed or Ana went herself, and five of the exercises, whose cases no longer share one timeline.
- **Left:** trying many, which is [decision 24](#24-a-test-can-try-many-worlds).

### 20. One way to write each thing

**Decided:** six forms go, because another says the same. [The count](core.md#what-floor-has-too-much-of) is why these six.

| Gone | Instead |
|---|---|
| `relation r(x) if …`, `relation r(x) => …` | `rule`, `fn`. `relation` only declares columns |
| `=> { n: n + 1 }` in a handler | `{ n := n + 1 }` |
| `scene "name"` | `at "name"` |
| `watch query` | `show query` |
| `by 6`, `leads to … within`, `only after` | `at t`: a tick is a value that a query can name |
| `historically`, `since` | Two rules with `prev` |

- **Older files still run.** They pin `syntax: 3`, and `--convert recommended` rewrites them. The older forms are read in one place and turned into the new ones there, so nothing after the parser knows them. In a new file they are errors that say what to write.
- **`at t` was the doubtful one.** A deadline and an order read about as well as before. A response is longer, and says what `leads to` left to be looked up: that it counts from when the question *becomes* true.
- **`show` of a name nobody declared** is an error now, as it is in any other query.
- **Left:** one notation, which is [decision 23](#23-one-notation).

### 21. Tables belong to actors

**Decided:** an actor changes what is its own, and asks for anything outside it with a message. A `relation` inside an actor is its own table. One at the top of a file is the world's, and no actor changes it. [Who owns what](ownership.md) has the reasons, [the reference](language.md#who-may-change-what) the rules.

- **It bounds how far a change can reach**: to the actor it is written in. `state` always worked that way.
- **It replaced actor-only checking**, which depended on what an `at` block was called.
- **It breaks programs** whose handlers write a relation of the world. The error says to move the table into the actor. All 26 here were moved, and give the same history.
- **An actor sees its own changes at once**, in its tables as in its state, when it uses its own name for them. By the full name, and in rules, a table is as it was when the tick began. So two messages can no longer both pass one check, and the warning about that is gone.
- **Left:** actors inside actors, which wait for an example.

### 22. A type can have a second name

**Decided:** `type Load(T) is Result(T, LoadFault)` is another name for that type, as `relation name is other` is for a relation. [The reference](language.md#a-second-name-for-a-type) has the rules.

- **One thing after `is` is a type, several with `|` are constructors.** So a type with one constructor is written `record`, which was the shorter way already. `type Event is | Storm` is there for one whose constructor has another name.
- **It adds no kind of type.** Each use is written out before anything else reads the program ([type-names.ts](../src/lang/semantics/type-names.ts)). A type that can't be mixed with another of its shape was there already: a `record`.
- **It breaks** `type Pair is Pair(left, right)`, which only a few tests here used. The error says to write a `record`, and files that pin `syntax: 3` still run.
- **It found a trap:** `type X is Number | String` quietly declared two constructors with the names of types. That is an error now, and says to write brackets.
- **Left:** types of your own with parameters, `type Tree(T) is Leaf | Node(…)`, which wait for an example.

### 23. One notation

**Decided:** Floor has one notation. The other eight go on working, and nobody has to keep them in step. They were there to help choose one, and did.

- **Only one is taught.** The Learn page, the reference and the tutorial show it alone. The copies of the Learn page in the others are gone: `--convert` makes one when it is wanted.
- **A new form is designed once.** It looks the same in the others, which share a parser and a printer with it. Lisp has its own, and may say that it can't write something. [What a new form needs](syntax-survey.md#adding-a-form) is short.
- **The layer stays.** That meaning doesn't depend on notation is what lets older versions run, and what lets the tools ignore how a program is written.
- **Left:** removing them. That is worth doing when one of them gets in the way, and not before.

### 24. A test can try many worlds

**Decided:** `q given { … }` in a test asks `q` of another run of the program, one with that setup. A name in the setup that the rest of the query gives values makes one world for each. [Reference](language.md#other-worlds), and [the reasons](try-many.md).

- **One form, and the rest was there.** *All*, *which* and *how many* are `forall`, a comprehension and `len`. In a test, comprehensions can say `at` now, as well as `given`.
- **`without … { expect … }` went**: it was a second way to say this. A file that pins `syntax: 3` can still use it, and `--convert` rewrites it.
- **`rejected(message)`** joins `received` and `emitted`, for tests and questions from outside. Without it, a test couldn't tell a rejected scene from one where nothing happened.
- **Counted first.** A test can ask about 1,000 worlds, unless its host says otherwise. One that asks about more fails before any of them runs.
- **An error isn't a "no".** A world that breaks fails the test, and says for which values.
- **It costs** 1 to 6 ms a world in the five examples: the program is compiled once for each `given`, and the values go in when a run starts.
- **In the console too**: [decision 27](#27-what-if-in-the-console).

### 25. A row can hold a function with a name

**Decided:** `fact strategy(copy)` stores the function `copy`, and `strategy(s), s(seen)` calls what is stored. [Reference](language.md#functions-in-rows).

- **By name.** That is what a row needs a value for: to compare, sort, look up and print it. A lambda has none, so it can't be stored. `let double is x => x * 2` gives it one.
- **A function's name in a query means the function**, as a constant's means its value. Otherwise `strategy(copy)` would bind a variable `copy` and hold for any strategy. Before, it did.
- **Not the library's names.** Programs use `first`, `rest` and `round` as variables, and nobody should have to know which names are taken. Of 220 programs here, one used the name of a function of its own as a variable.
- **Not one that reads.** A function that reads facts or the clock can't be stored, since a rule that reads the row wouldn't see what it depends on.
- **Two lambdas aren't equal any more** unless they are written the same and hold the same values. Any two were, so `unique` lost some and a change of state from one to another went unnoticed.
- **The dilemma** says each strategy once. [Its test](try-many.md#dilemma-who-defects-first-and-who-wins) and the [tournament in rules](experiments.md#a-tournament) lost the function that turned a text into a strategy.

### 26. The small questions

Raised by the exercises, and answered as suggested.

| Question | Decided | Reopens if |
|---|---|---|
| Should `number("x")` be an error? | No: it gives `Some(n)` or `None`, like `digit`, so text from outside can be read safely. It is also strict now. `""` was 0, and `"0x10"` was 16. | |
| Should a lookup say what was missing? | Any `Option` can: `price[item].or_error(NoPrice(item))` is `Ok(…)` or `Error(NoPrice(item))`. Lookups have nothing of their own for it. | |
| Should equal messages in a tick be counted? | No. `received(@b, hit(1))` is one row however often it was sent. A message that has to be told apart can carry what makes it different. | An example can't do that. |
| Should the tools know more effects than `print`? | No. A longer list would be one that no real runtime has. [A comment](language.md#what-a-runtime-offers) names those of a program's own runtime. | |
| How deep may a call that isn't a tail call go? | As deep as the host allows. | There is a [second runtime](questions.md#later). |

### 27. "What if?" in the console

**Decided:** a question from outside can say everything a test can expect: `knows(@dov, s) given { without at 3 }`, `at t`, and both. [Reference](language.md#questions).

- **No form of its own.** `why not p assuming q` was the proposal from λProlog. `given` says it already, so a question can be tried in the console and pasted into a test, with the same answer.
- **The same input.** A test starts from the program alone. A run in the console or in a host has had messages from outside, and "what if?" is about that run. So the other world gets them too, at the same ticks.
- **An expression can be asked about**, `total() given { … }`: what a console is used for as often as a query.
- **`why` needs one world and one tick.** With a name that has many values there would be many explanations, and no way to say which is meant.
- **One path.** `rt.ask`, `--ask` and the console are the same function, and it reads a question as the only test of a program that is otherwise the same. The checks and messages are those of tests.
- **Typos.** A setup's fact whose relation nothing reads is an error, in tests as well: it changed nothing, and the answer looked like a "no".
- **Not in rules**, as in decision 24.

### 28. Words from mathematics

**Decided:** `x in xs` is a condition anywhere, and `0 <= p <= 1` is one too. [Reference](language.md#in-a-list-and-between-two-values), and [where they come from](borrowed-words.md).

- **Both were errors**, so nothing that worked means anything else now. In a query `x in xs` had found `x` all along, but a function had to say `xs.contains(x)`.
- **`contains` stays**, for a part of a text and as a function to pass on.
- **A chain goes one way.** `a < b > c` says nothing about `a` and `c`, and an `=` in one would bring back what [version 3 cleared up](language.md#definitions-equality-and-updates).
- **In a query a chain is several conditions**, as with commas, so [a search narrows](#13-conditions-narrow-a-search-in-another-rule) by each.
- **Other signs and words are errors that say what to write.** For `≤` that is `<=`, for `mod` it is `%`, and for `while` a rule. No second spelling comes in this way, not even for pasted text. There is no way to define an operator either. Both can be looked at again if a program needs one.
- **Less common mathematics is imported**, from `unstable_numbers`: `product`, `gcd`, `lcm`, `factorial`, `binomial`. So their names stay free, and the environment doesn't grow.
- **`ln` and `log` need no import.** They are in `unstable_math`, next to `sqrt` and `pow`: `ln` is the natural one, which `unstable_probability` had as `log`, and `log` is to base ten, as in Typst and at school. Importing the old one is an error that says so, since the same name with another meaning would give wrong numbers without a word.
- **`x^2` waits** until [equations](equations.md) can be solved backwards through a power.
- **No `must`, for now.** `must "…" if moving(l) { shut(l) }` would be the check that `never "…" if moving(l), not shut(l)` is already, worded the other way round. It would read better and do nothing new. Look again if checks with a `not` turn out to be hard to read ([more](borrowed-words.md#5-must-and-should)).

### 29. What JavaScript had decided

**Decided:** where writing [the specification](../spec/README.md) down showed that Floor did something only because JavaScript does, it now does what surprises least.

| | Was | Is |
|---|---|---|
| Records in order | As they are written, `{a: 10}` before `{a: 9}` | [Field by field](../spec/2-values.md#order), by name and then value |
| Texts with characters above U+FFFF | By UTF-16 units | By Unicode number, as in UTF-8 |
| `None` and `Some(x)`, `Error(e)` and `Ok(x)` | By name, so `None` was first | As if declared `Some, None` and `Ok, Error`: what is missing is last |
| `1e308 * 10` | An infinity, or NaN, which isn't equal to itself | [An error](../spec/2-values.md#kinds), like dividing by zero. A host can't pass one in either |
| `show(1e21)`, `show("\{x}")` | `1e+21`, `"{x}"` | All digits, and `"\{x}"`: [both can be read back](../spec/2-values.md#written-out) |
| `@person10` and `@person2` | By name, as texts | The number at the end counts as one, so those of a class are in the order they were made in |
| A message from an `at` block to an actor it has just made | Lost | Arrives [in the next tick](../spec/5-time.md#actors) |
| `large(x)` in a query, for `let large is n => n > 2` | Asked whether `large` is `x` | [A call](../spec/4-relations.md#queries), as for `fn large(n)` |
| `warn` in a rejected tick | About both states | About [the one gone back to](../spec/5-time.md#checks) |

- **The names of actors stay as they are.** They are ordered by name and not by when they were made, so that the order can be told from what is written.
- **Nothing is stable yet.** A rule has to say so, and none does. The rules that look settled are [candidates](../spec/README.md#rules).

### 30. Front matter is about the notation

**Decided:** front matter says how to read a file, and nothing else. What a program says of its runtime is in comments that the runtime looks into:

```floor
// runtime: effects heater(room: String, power: Number), notify(text)
// runtime: steps 50000000
```

- **`syntax:` stays in front matter**, with the options of [other looks](learn.md#other-looks). It has to be known before anything else can be read, comments included, because each notation has its own.
- **`effects` and `steps` are about one runtime.** The program means the same without them, so another runtime can pass over them.
- **A mistake in one is a warning**, where in front matter it was an error. Any other comment that starts with `runtime:` is only a comment.
- **In front matter they are now an error**, which says what to write instead.

## Progress

`npm test` covers the implemented examples and the stage 3a prototype.

| Step | State | Where |
|---|---|---|
| Verification 1: experiments A to E as fixtures | **Implemented.** The tests read the `floor` blocks of this document, and compare every result with an independent calculation in JavaScript (bit-mask census, brute-force reduct, root enumeration, Bayes' rule per tick). | [roadmap tests](../tests/roadmap.test.ts) |
| 1. Relation references | **Implemented**, as compile-time specialization, with optional `Relation` annotations and signatures. | [generics.ts](../src/lang/semantics/generics.ts), [generic tests](../tests/generics.test.ts) |
| Verification 2: one vertical slice, measured | **Implemented** (below). | |
| 2. Relational algebra | **Implemented**, as a library written in Floor; no new primitive operators. | [relations.ts](../src/lang/std/relations.ts), [library tests](../tests/library.test.ts) |
| 3. Explicit domains | **Implemented** for domains given as relations, tests and integer spans, with set operations. Unbounded and real intervals are **research**. | [library tests](../tests/library.test.ts) |
| 3a. Parallel values | **Research and prototype**; recommendation recorded, and compared with [array programming](parallel-values.md#compared-with-array-programming). No syntax. | [parallel values](parallel-values.md), [experiments](../experiments/README.md), [alternatives tests](../tests/alternatives.test.ts) |
| 4. Hypothetical worlds | **Implemented**: `possibly`, `necessarily`, `satisfiable` as library definitions, matching the baselines (two-colouring of a path, a triangle with none, a unique solution, an unsupported positive loop, experiment C), and [compared with replaying the Lighthouse](experiments.md#one-row-for-each-world). Enumerating stable models is **proposed**. | [roadmap tests](../tests/roadmap.test.ts) |
| 5. Evidence and aggregation | **Implemented**: `noisy_or` over causes keyed by source. Combining along recursive derivations (semirings) is **proposed**. | [roadmap tests](../tests/roadmap.test.ts) |
| 5a. Bayesian refinement | **Implemented**: `normalize`, `normalize_by`, `weight_gap`, `no_support(_by)`, matching experiment E per observer and the weighted roots, and `distribution_gap`. A movement model is in [the example](../examples/15-probability.floor), and [delayed reports](experiments.md#news-that-arrives-late) are written as rules over a few moments. | [roadmap tests](../tests/roadmap.test.ts) |
| [5b. Joint distributions and inference](#5b-joint-distributions-and-inference) | **Implemented**, exactly, for a fixed set of variables with finitely many values ([decision 14](#14-joint-distributions-are-ordinary-rules)), also of a model that a rule lists ([decision 15](#15-a-large-joint-rule-is-worked-out-where-it-is-used)). Approximate inference and the most likely assignment are **deferred**. | [eliminate.ts](../src/lang/semantics/eliminate.ts), [probability.ts](../src/lang/std/probability.ts), [probability tests](../tests/probability.test.ts), [example](../examples/15-probability.floor) |
| [6. Constraint propagation](#6-constraint-propagation) | **Implemented** for whole numbers, within a query and [through rules too large to list](#13-conditions-narrow-a-search-in-another-rule). Through functions, and for other domains, it is **research**. | [search.ts](../src/lang/semantics/search.ts), [demand.ts](../src/lang/semantics/demand.ts), [search tests](../tests/search.test.ts), [demand tests](../tests/demand.test.ts) |
| [6a. Iterative refinement and convergence](#6a-iterative-refinement-and-convergence) | **Implemented** in the host: `rt.runUntil(query)`, `--until`. No syntax. | [until tests](../tests/until.test.ts) |
| [6b. Interchangeable solvers](#6b-interchangeable-solvers) | **First experiment done**: narrowing against trying everything, in one runtime. Choosing solvers from outside is still **proposed**. | [Solver design](solvers.md#first-experiment), [search tests](../tests/search.test.ts) |
| [7. Optional solver integration](#7-optional-solver-integration) | **Parked**, not started. | |

### What stage 1 became

The definition needs no new syntax. A head column is a **relation parameter** when its rule's body uses it as a relation and no rule for that relation uses it as a value, or when it is marked `: Relation`:

<!--
```floor
relation trusts(a, b)
relation road(a, b)
```
-->

```floor more
rule reach(edge, x, y) if edge(x, y)
rule reach(edge, x, z) if reach(edge, x, y), edge(y, z)
rule trusted(a, b) if reach(trusts, a, b)
relation route = reach(road)
```

That program failed before ("'edge' is never bound"), so no program that ran changes meaning. Each use becomes an ordinary relation, `reach[trusts]`, with its own rules, before aliases, temporal operators and formulas are compiled. The engine, the checker's later passes, types, effects, explanations and the host contract never see a parameter. The new syntax is the alias form that names an instance, `relation route = reach(road)`, and the optional `Relation` annotation; the sigil profiles leave relation names unmarked.

Answers to the questions stage 1 asked before coding:

- **Specialization or dispatch?** Specialization. Soufflé's components take types and component names and connect through enclosing scope, then flatten by prefixing names; Flix's first-class constraint sets fix predicate names and abstract over the rest with row types. Neither takes a relation as a rule's argument. HiLog's reading does, with first-order meaning, and no case in this report needs a relation chosen at run time.
- **Live definition or frozen rows?** Live: an instance is a relation like any other, so it is read at whatever tick the query asks for. An actor field passed as `Person.likes` reads that tick's field. Frozen rows would need an explicit operation, and nothing here needed one.
- **What can be passed?** A table, a derived relation, an alias, an actor class, a public field, a computed relation (listed only when given its inputs), a Boolean function (tested, never listed), another definition given its relations (`reach(inverse(trusts), …)`), or the caller's own parameter. Not a query variable, a string, a type such as `Number`, or a private field.
- **What fails, and how?** Each is a compile error with a location, tested: unknown relation, a value chosen by a query, a relation of another arity, a function that can't be listed (`… (in reach(sq), used on line 4)`), a fact or write into a definition, a lookup by key, a parameter used as a value in another rule, a private field, an alias without its relations, incompatible column types, and expansion that never ends (depth 8). With annotations: a marked parameter used as a value, a relation of another arity or column types than declared, `Relation` as the type of a value, and a signature that leaves a relation column unmarked or makes it a key.

**Measured** (a 150-edge chain for each of two graphs, closure of both, six delete-and-insert ticks; Node 22, median of three runs):

| Form | Rules | Compile | Run | Derivations at tick 0 | Derivations per edit tick |
|---|---:|---:|---:|---:|---|
| Generic, two uses | 6 | 3.0 ms | 195 ms | 45,300 | 1,460 to 2,820 |
| Written out by hand | 6 | 2.4 ms | 169 ms | 45,300 | identical |
| Tagged `edge(r, x, y)` (experiment A) | 6 | 3.1 ms | 280 ms | 45,600 | one more per tick |

The generic form does exactly the handwritten work; run times differ by noise. The tagged encoding copies every edge into `edge` and joins on the tag. Expansion costs about 0.6 ms of compile time here, and nothing for a program that uses no definition (it returns the program unchanged). A random test drives 25 programs with ten definitions (closure, mutual recursion, well-founded `win`, aggregates, `forall`, `prev`) over stored, derived and self-dependent relations: rows and undefined facts match the handwritten program at every tick, incremental evaluation matches evaluation from scratch, and watch deltas are the same.

### What stages 2 and 3 became

The library is ordinary Floor: [relations.ts](../src/lang/std/relations.ts) holds 61 definitions in 69 rules, which a program uses without declaring them. Only the definitions a program names, and what they use, are expanded, and a program's own definition of a name wins, with a hint. Each property is paired with its counterexamples (`transitive(r)` and `transitivity_gap(r, x, y, z)`), as this report recommended. Experiment A rewritten with it:

```text
relation same = identity(person)
rule t() if transitive(trusts)            // no: transitivity_gap(trusts, "Ana", "Ben", "Cara")
rule s() if reflexive(same, person)       // yes
rule e() if subset(empty, trusts)         // yes, with relation empty(x, y) declared and empty
```

Tests: every definition against a direct calculation on 60 random pairs of relations with random domains; twelve laws on 30 more (inverse twice, associativity of composition, `inverse(compose(r, s)) = compose(inverse(s), inverse(r))`, closure idempotent and transitive, complement twice within the domain, and more); every relation over 0 to 2 elements, giving the census counts, and 40 sampled over 3; deletion of one of two supporting paths with watch deltas; undefined input passed through exactly as handwritten rules pass it; a missing edge between actors found without changing them. Set operations on 40 random sets, and span operations on 60 random pairs of spans, against explicit finite sets.

Domains are unary relations, Boolean tests or integer spans. Spawning an actor with no edges makes `reflexive(knows, Person)` false and grows `identity(Person)`; a spawn rolled back by `never` changes neither; old ticks keep their answers. `restrict(r, allowed, x, y)` with `allowed(x) => x >= 0 and x <= 1000000 and x != 3 and x != 5` tests membership without listing a million values, and so does `span_restrict(kept, seen, x)` with `kept` the spans `[0, 2]`, `{4}` and `[6, 1000000]`. `reflexive(r, allowed)` is refused because it would have to list them. `Number` is refused as a domain: a type is not an enumeration. If membership is undefined (well-founded), `complement` and `reflexive` are undefined, not false.

### Findings from the baselines

- **A comprehension keeps distinct bindings of its named variables, not distinct rows.** `[1 - p for cause(_, p)]` over two independent causes of `0.5` has one element, so noisy-or gives `0.5`, not `0.75`. The same applies to `sum([w for weight(_, w)])`: two hypotheses of equal weight count once. This is exactly the early projection the weighted-projection paragraph of stage 2 warns about. Writing the source or hypothesis as a named variable fixes it; the fixtures pin both forms, and a [hint](#5-comprehensions-aggregation-and-evidence-identity) now points it out.
- **A weight relation must have one row per hypothesis.** `same(d, w)` with rows `(0, 1)` and `(0, 9)` normalizes into two posteriors for `d = 0`. The library's `weight_gap(weight, h, w)` lists such rows, and negative weights.
- **One definition of possible and necessary serves every world set.** `necessarily(valid, holds, a)`, guarded by `possibly`, gives the same answer for experiment C's stable models as its hand-written `certain`, and nothing for a triangle with no colouring. It is now in the library.
- **An error in one binding fails its rule for the whole tick** (found while prototyping stage 3a): `q = 1 / (x - 4)` over `x` in `{-4, 4}` derives no row at all. Looking closer found worse; both are settled in [decision 8](#8-a-calculation-that-fails).

## Open questions

The ten questions that stood here are answered: 2 in [decision 8](#8-a-calculation-that-fails), 8 in [decision 11](#11-comparable-not-total) (the other library names stay), and the rest in [decision 12](#12-defaults-that-now-stand). Narrowing across rules, raised since, is [decision 13](#13-conditions-narrow-a-search-in-another-rule), probability [decision 14](#14-joint-distributions-are-ordinary-rules), and large joint rules [decision 15](#15-a-large-joint-rule-is-worked-out-where-it-is-used). Of these, all but the second have since been answered with the default given here ([decision 18](#18-left-as-it-is)). They are kept for what was weighed. [Open questions](questions.md) lists them with those of the other documents, and a suggestion for each.

1. **Should a relation that can be listed be worked out where it is used too?** Listing 40,000 pairs so that one rule can keep one of them takes about 290 ms, and working them out there 0.3 ms. But listing is done once, and shows the facts in the playground.
   - *Options:* a word on the rule that asks for it; or let the planner decide from how it is used, which makes speed harder to predict.
   - *Default now:* only relations that can't be listed. A smaller one can have its conditions written in one query.
2. **Should two equations be solved together without a domain?** `x + y = 10, x - y = 2` has one answer, and Floor says that neither can be solved alone. Elimination would find it for linear equations.
   - *Cost:* over floating-point numbers, a solution that is exact on paper may not check, and one that checks may be missed ([solvers](solvers.md#correct-answers-can-still-be-incomplete)).
   - *Default now:* give each variable a domain.
3. **Should a failed calculation be undefined instead of rejecting the tick?** See [decision 8](#8-a-calculation-that-fails). *Default now:* reject.
4. **Is 10 million the right limit?** It takes a few seconds on a laptop, which is long for a user interface and short for a batch job. *Default now:* 10 million, set by the host.
5. **Should the most likely assignment be found one variable at a time too?** `max([w for joint(a, b, c, w)])` goes through every assignment. The same method works with "largest" in place of "sum", but a program mostly wants to know *which* assignment, and there may be several.
   - *Options:* make `max` and `min` of a product quick, and leave finding the assignment to a query `joint(a, b, c, w), w = best`, which narrows nothing today; or a library relation that gives the best assignments.
   - *Default now:* only for a model small enough to go through.
6. **Should a model's variables be data?** A chain with one variable for each day, or a network that is itself a set of facts, can't be written as one sum. Over ticks it can be done with `prev`, as in [the example](../examples/15-probability.floor).
   - *Default now:* no. It needs an algorithm over factors as data, and an example that asks for it.

## Findings

The [relation catalog](../src/lang/semantics/relations.ts) puts tables and computed graphs behind a common description. The host can use `rt.select(name, pattern, tick?)` for both. That does **not** make every relation an enumerable collection, a callable function, or a value in Floor. Those are different capabilities.

| Question | What worked on the baseline | Boundary |
|---|---|---|
| Can a function take a predicate? | A Boolean function or a lambda such as `(x, y) => buddy(x, y)` can test supplied arguments. | Passing the table `buddy` itself as a value fails. A membership test does not enumerate unknown arguments. |
| Can a rule take a relation? | A common `edge(r, x, y)` table lets rules vary `r` as data. **Now:** `rule find(r, x, y) if r(x, y)` takes a relation, specialized for each use ([progress](#what-stage-1-became)). | On the baseline, the checker treated `r` as a fixed relation name, not a parameter. A relation still can't be chosen at run time. |
| Can a formula run backwards? | With `fade(p, age) => p / (1 + age / 64)`, `fade(0.8, age, 0.4)` finds `64`; `fade(p, 64, 0.4)` finds `0.8`. | An open graph such as `square(x, y)` cannot simply be listed. Reversibility depends on the expression and the supplied arguments. |
| Can equations constrain one another? | Adding `x in range(0, 11)` to `x + y = 10, x - y = 2` makes the solution `(6, 4)` available. | Without a binding, neither equation is individually solvable by the current planner, even though the system has a unique solution. |
| Can Floor optimize? | For integers `x,y` from 0 to 4 with `x + y >= 4`, generating plans, taking `: min` of `2*x + 3*y` and joining back gives `(4, 0, 8)`. | Finding the best generated row is not the same as pruning a search before generating rows. |
| Can one tick contain alternatives? | Explicit candidate IDs let a single snapshot describe multiple valid colorings, assumptions or plans. | The runtime does not enumerate stable models of a program or commit one of them automatically. |

These results come from interpreter probes. The [relation tests](../tests/relations.test.ts), [equation tests](../tests/equations.test.ts) and [logic tests](../tests/logics.test.ts) cover related behavior, not every probe in this report. See [Other logics](logics.md) for modal, epistemic, temporal, defeasible and fuzzy examples. Its negative verdicts concern **native support**; a bounded encoding can still work.

### Three meanings of transitivity

Suppose Ana trusts Ben and Ben trusts Cara. There is no report that Ana trusts Cara.

| Intent | Question | Result |
|---|---|---|
| Property | Is direct trust transitive? | No. Return `(Ana, Ben, Cara)` as a witness. |
| Transformation | Who is reachable through trust? | Include `(Ana, Cara)` in a new view. Leave direct trust untouched. |
| Constraint | Must direct trust be transitive? | If this is a policy, use the witness to warn or reject a proposed update. |

The same distinction applies to symmetry, reflexivity and functional dependencies. A reusable library should expose **counterexamples**, not just Booleans. A query can inspect them, a watch can track them, and `never` can enforce their absence. No rule should silently invent an actor's consent to a reciprocal friendship.

### Experiment A: relations as data

This is runnable Floor. The first column identifies a relation. `kind` lists relations even when they contain no rows; `person` includes Dov even though no edge mentions him.

```floor
fact person("Ana"), person("Ben"), person("Cara"), person("Dov")
fact kind("trust"), kind("identity"), kind("empty")
fact trusts("Ana", "Ben"), trusts("Ben", "Cara")
rule edge("trust", x, y) if trusts(x, y)
rule edge("identity", x, x) if person(x)

rule gap(r, x, y, z) if edge(r, x, y), edge(r, y, z), not edge(r, x, z)
rule transitive(r) if kind(r), not gap(r, _, _, _)
rule reflexive(r) if kind(r), forall person(x) { edge(r, x, x) }
rule subset(r, s) if kind(r), kind(s), forall edge(r, x, y) { edge(s, x, y) }

rule reach(r, x, y) if edge(r, x, y)
rule reach(r, x, z) if reach(r, x, y), edge(r, y, z)
show gap(r, x, y, z)
show reach("trust", x, y)
```

Only identity is reflexive. Identity and the empty relation are transitive. Empty is a subset of all three. `reach` adds the missing Ana-to-Cara pair; it does not add Dov-to-Dov. A reflexive closure would need the domain as well. The price of this encoding is an adapter per source, a common row shape and an explicit list of relation IDs. A string here is data, not permission to query a table by name.

### Experiment B: a finite model finder

Give each potential ordered pair one bit. A bit vector is now a complete candidate relation, so ordinary rules can classify **all** relations over a small labeled domain. Change the single `size` fact to repeat the experiment. Use only sizes 0 through 3 for this fixture.

```floor
fact size(3)
rule node(i) if size(n), i in range(0, n)
rule bits(0, []) if size(_)
rule bits(i + 1, xs ++ [b]) if bits(i, xs), size(n), i < n * n, b in [0, 1]
rule candidate(r) if size(n), bits(n * n, r)
rule edge(r, x, y) if candidate(r), size(n), node(x), node(y), nth(r, n * x + y) = Some(1)

rule gap(r, x, y, z) if edge(r, x, y), edge(r, y, z), not edge(r, x, z)
rule transitive(r) if candidate(r), not gap(r, _, _, _)
rule reflexive(r) if candidate(r), forall node(x) { edge(r, x, x) }
rule preorder(r) if transitive(r), reflexive(r)
rule mutual(r) if edge(r, x, y), edge(r, y, x), x != y
rule partial_order(r) if preorder(r), not mutual(r)
show partial_order(r)
```

Run each example separately in the playground or use `Floor.run(source)`. For B, read `rt.relation(name).length` for each column below and check that `rt.history[0].errors` is empty. The counts matched an independent JavaScript enumeration using bit masks and direct checks of every pair and triple.

| Elements | Candidates | Transitive | Reflexive | Preorders | Partial orders |
|---:|---:|---:|---:|---:|---:|
| 0 | 1 | 1 | 1 | 1 | 1 |
| 1 | 2 | 2 | 1 | 1 | 1 |
| 2 | 16 | 13 | 4 | 4 | 3 |
| 3 | 512 | 171 | 64 | 29 | 19 |

The empty relation is reflexive on the empty domain, but not on a nonempty domain. Inferring the domain from incident edges would hide this difference. The search space is `2^(n*n)`: five elements already give 33,554,432 candidates, before counting intermediate rows. This is a correctness reference, not a scaling strategy or a proof for unbounded domains.

### Experiment C: one snapshot, several answers

```floor
rule red() if not blue()
rule blue() if not red()
rule colored() if red() or blue()
```

Floor's well-founded evaluation leaves all three facts **undefined**. Check `rt.undefinedFacts("colored")`, not just the absence of a positive row. In answer-set programming (ASP), the stable models are `{red, colored}` and `{blue, colored}`. Both entail `colored`. Well-founded truth is not in general the intersection of all stable models.

The following separate, runnable encoding recovered those two answers on the baseline. Each vector guesses `[red, blue, colored]`. For each guess, evaluate negative premises against the guess, derive positive consequences from scratch, then require exact equality with the guess. This is the stable-model reduct for this particular program, not a general ASP implementation.

```floor
rule candidate([r, b, c]) if r in [0, 1], b in [0, 1], c in [0, 1]
rule assumed([1, b, c], "red") if candidate([1, b, c])
rule assumed([r, 1, c], "blue") if candidate([r, 1, c])
rule assumed([r, b, 1], "colored") if candidate([r, b, 1])

rule proven(w, "red") if candidate(w), not assumed(w, "blue")
rule proven(w, "blue") if candidate(w), not assumed(w, "red")
rule proven(w, "colored") if proven(w, "red") or proven(w, "blue")
rule mismatch(w) if assumed(w, a), not proven(w, a)
rule mismatch(w) if proven(w, a), not assumed(w, a)
rule stable(w) if candidate(w), not mismatch(w)
rule possible(a) if stable(w), proven(w, a)
rule certain(a) if possible(a), forall stable(w) { proven(w, a) }
show stable(w)
show certain(a)
```

Expect `[0, 1, 1]` and `[1, 0, 1]`, with only `colored` certain. The `possible` guard avoids reporting every claim as certain when there are no worlds. Report unsatisfiability separately. As a second probe, filtering eight two-color assignments on a three-node path left `[0, 1, 0]` and `[1, 0, 1]`. That is ordinary constraint satisfaction; it needs no stable-model semantics.

### Experiment D: one unknown, several possible values

Can a number retain both solutions of an equation without the programmer building a list? Floor already does this **inside a query**. Here “parallel” means alternatives in the same snapshot, not concurrent execution. `sqrt(16)` still returns the principal root `4`; asking which numbers square to `16` is a different question.

```floor
fn square(x) is x * x
rule root(x) if square(x, 16)
rule positive(x) if root(x), x > 0
rule paired(x, y) if root(x), y = abs(x)
rule magnitude(y) if paired(_, y)
rule shared(d) if root(x), d = x - x
rule independent(d) if root(x), root(y), d = x - y
rule allowed(x) if x in range(0, 8), x != 3, x != 5
show paired(x, y)
show magnitude(y)
```

| Observation | Expected result | What it tests |
|---|---|---|
| `root(x)` then `positive(x)` | `-4, 4` then `4` | A filter narrows answers without altering the original relation. |
| `paired(x, y)` | `(-4, 4), (4, 4)` | The magnitude alone does not identify the input. |
| `magnitude(y)` vs. `[abs(x) for root(x)]` | One row `4` vs. list `[4, 4]` | Projecting a relation removes duplicate rows; a list keeps both entries. |
| `shared(d)` vs. `independent(d)` | `0` vs. `-8, 0, 8` | Reusing a binding must not make a fresh choice. |
| `allowed(x)` | `0, 1, 2, 4, 6, 7` | A finite domain can have holes. |

The key is to **keep compatible bindings together**. Collapsing the two magnitudes is correct when only `y` is requested. Discarding either `(x, y)` pair earlier would lose a valid answer if a later condition asks for `x < 0`. Independent sets of possible numbers cannot, by themselves, represent this dependency.

### Experiment E: two observers, one report

This finite example uses ordinary Floor relations, not a new probability type. Ana and Ben are trying to locate Cara **at the same point in time**. They share a prior but disagree about how likely a witness is to report the lighthouse when Cara is there or elsewhere. These are likelihoods `P(report | location)`, not the conclusion `P(location | report)`.

```floor
actor Observer() {
  pub relation seen(event)
  pub on observe(event) { insert seen(event) }
  pub on withdraw(event) { delete seen(event) }
}
spawn @ana = Observer()
spawn @ben = Observer()

fact prior("lighthouse", 0.5), prior("harbour", 0.3), prior("village", 0.2)
fact report_rates(@ana, 0.8, 0.2), report_rates(@ben, 0.6, 0.4)
rule likelihood(a, "report", place, p) if report_rates(a, hit, false_alarm), prior(place, _),
  p = if place == "lighthouse" then hit else false_alarm
rule likelihood(a, "search", place, p) if Observer(a), prior(place, _),
  p = if place == "lighthouse" then 0 else 1
rule likelihood(a, "sighting", place, p) if Observer(a), prior(place, _),
  p = if place == "lighthouse" then 1 else 0

fn product(xs) = xs.fold(1, (acc, v) => acc * v)
rule weight(a, place, p * product([q for Observer.seen(a, e), likelihood(a, e, place, q)])) if
  Observer(a), prior(place, p)
rule total(a, sum([w for weight(a, place, w)])) if Observer(a)
rule belief(a, place, w / z) if weight(a, place, w), total(a, z), z > 0, w > 0
rule conflict(a) if total(a, 0)

at "Report" { for Observer(a) { a <- observe("report") } }
at "Same report again" { @ana <- observe("report") }
at "Lighthouse ruled out" { for Observer(a) { a <- observe("search") } }
at "Conflicting sighting" { @ben <- observe("sighting") }
at "Ben retracts the search" { @ben <- withdraw("search") }
show belief(a, place, p)
show conflict(a)
```

Read each triple in **lighthouse, harbour, village** order. A zero below means the hypothesis has no positive-weight row. A conflict means there is no distribution to normalize.

| After | Ana | Ben |
|---|---|---|
| Initial state | 50%, 30%, 20% | 50%, 30%, 20% |
| Report | 80%, 12%, 8% | 60%, 24%, 16% |
| Same report again | 80%, 12%, 8% | 60%, 24%, 16% |
| Lighthouse ruled out | 0%, 60%, 40% | 0%, 60%, 40% |
| Conflicting sighting | 0%, 60%, 40% | `conflict(@ben)` |
| Ben retracts the search | 0%, 60%, 40% | 100%, 0%, 0% |

For Ana's first update the weights are `0.5*0.8`, `0.3*0.2`, `0.2*0.2`. Their sum is `0.5`; dividing each by it gives the first posterior. The same event ID is one fact even when delivered twice. This fixture supplies exactly one likelihood per observer, event and location and assumes conditional independence given location. The product alone does **not** check those assumptions: a missing likelihood would be silently skipped. See stage 5a for validation before generalizing it.

## Implementation roadmap

Keep one committed snapshot. Reading, checking a property, deriving a view or exploring a hypothetical model must not confer write authority. A real change still requires an authorized transition. Keep effect declarations, private state, rollback, historical queries, explanations and the host boundary intact. In particular, **undefined**, **no solutions**, **unsupported query** and **search incomplete** are different outcomes.

The order below is a sequence of experiments. Stages 1 to 3 form the first useful release. Stage 3a investigates alternative-valued expressions; neither hypothetical worlds nor Bayesian updates depend on adopting that syntax. References inform decisions, not proposed dependencies.

**Next experiments:** Record candidate counts for the existing solver before trying stage 6 propagation. Independently, test stage 6a stopping conditions by stepping the host manually. Experiment E already checks actor-local updates in stage 5a. Use stage 5b's proposed joint enumeration to check weighted answers before using stage 6 pruning for inference. Stage 7 remains optional. Sampling is a separate host decision, not a prerequisite for computing beliefs.

**Route after the review** (accepted): continue the domain and set work; investigate stage 3a without committing to syntax; let stages 4, 5 and 5a progress independently of 3a; keep source, hypothesis, assignment and observation identity until aggregation; develop constraint propagation from the domain work and stage 3a's binding semantics; prefer ordinary Floor definitions and compiler transformations to new runtime mechanisms where results and diagnostics agree; compare other languages before choosing a design; and review each stage on its own evidence, recording the reasoning. Throughout, keep determinism, immutable snapshots, reactive updates, history, rollback, ownership, explicit effects, and the difference between observing a world and changing it.

### 1. Relation references

**Status: implemented** ([progress](#what-stage-1-became)), with optional `Relation` annotations and signatures ([decision 1](#1-relation-parameter-annotations)) and host access by the written name ([decision 2](#2-relation-naming-and-host-access)). Choosing a relation at run time is research ([decision 7](#7-first-class-relations-functions-and-expressions)).

**Goal:** Write one rule against a relation parameter and reuse it without tags or copied rows. Start with named, read-only parameters resolved at compile time. This is a step toward first-class relations, not yet arbitrary values that can be stored, returned or chosen at runtime.

**Before coding:** Compare [Souffle component expansion](https://souffle-lang.github.io/components) with [Flix first-class constraints](https://doc.flix.dev/fixpoints.html) and [Floor's higher-order design notes](foundations.md). Identify a real case that needs dynamic selection rather than specialization. Decide whether a reference means a live definition evaluated at the caller's tick or frozen rows from a particular tick. Start with the former; require an explicit operation for the latter.

**Prototype:** Describe arity, column types, keys, supported binding patterns and read effects. Specialize a generic definition to concrete names before dependency analysis. Reuse [checking](../src/lang/semantics/checker.ts), [effects](../src/lang/semantics/effects.ts) and [query planning](../src/lang/semantics/interp.ts). Keep source locations for diagnostics. Do not permit writes through references, hidden access to private fields or string-based dispatch.

**Pass when:** The same definition works over stored and derived edges, with no cross-talk between instances. An actor field reads the requested tick. A computed predicate works when supplied enough inputs; unsupported scans, arity mismatches, incompatible columns and hidden effects fail clearly. Updates and deletions invalidate exactly the relevant results. Compare with handwritten rules, including an indirect dependency cycle.

### 2. Relational algebra

**Status: implemented** ([progress](#what-stages-2-and-3-became)), as an implicit library whose names a program may shadow, with a hint ([decision 3](#3-the-implicit-library-and-shadowing)).

**Goal:** Make reusable properties and transformations a library. Start with inverse, composition, union, intersection, difference, inclusion, transitivity witnesses and transitive closure. Keep reflexive closure and complement for stage 3.

**Before coding:** Review [Alloy's relational operators](https://alloy.readthedocs.io/en/latest/language/sets-and-relations.html). Fix join direction and type compatibility, set versus duplicate semantics, and the treatment of undefined input. Do not copy Alloy's bracket syntax over Floor's keyed lookup.

**Prototype and tests:** Expand into ordinary rules wherever possible. Compare every generated graph from experiment B against independent graph traversal. Check `inverse(inverse(R)) = R`, composition associativity on compatible relations, `R` contained in its closure, and closure idempotence. Include self-loops, cycles, disconnected nodes and deletion of one of two supporting paths. Use experiment D to test projection: removing one root must remove its pair but not retract the magnitude while the other root still supports it.

**Weighted projection:** Keep ordinary set semantics. In a weighted view, retain the assignment ID until aggregation: `(-4, 4, 0.5)` and `(4, 4, 0.5)` are disjoint alternatives. Projecting both to `(4, 0.5)` too early loses half the mass. Conversely, two proofs of the same assignment must not double it. Test both cases before optimizing projection or joins.

**Pass when:** Generic and handwritten forms agree on rows, undefined facts and watch deltas. A `why` explanation identifies the original edges. A missing direct edge yields a witness without altering either actor. Introduce primitive operators only if ordinary rules cannot preserve semantics or measurements justify them.

### 3. Explicit domains

**Status: implemented** for domains given as relations, Boolean tests and integer spans, with set operations on each ([decision 4](#4-arity-set-operations-and-domains)). Unbounded ends, real-valued intervals, interval arithmetic and symbolic narrowing are **research**, and deferred ([decision 12](#12-defaults-that-now-stand)).

**Goal:** Give reflexivity, identity, totality and complement a precise universe. A type describes admissible values; it need not provide a way to enumerate them.

**Before coding:** Compare [Alloy's bounded scopes](https://alloy.readthedocs.io/en/latest/language/commands.html) with Floor's range restrictions. Decide whether out-of-domain rows are rejected or explicitly restricted. Define complement relative to a specified product of domains, not all possible values.

**Prototype and tests:** Pass unary relations as domains before adding domain syntax. Repeat the census for sizes 0 to 3. Add an isolated character, then spawn another actor, checking that identity and reflexivity change even if no edges change. Verify old snapshots and rejected spawns. Test that an unbounded numeric type alone cannot drive enumeration.

**Integer domains first:** Use explicit finite rows as the reference. Compare them with disjoint inclusive intervals and ranges with exclusions. Experiment D's `allowed` is `[0, 2] union {4} union [6, 7]`. Check intersection, difference, empty and singleton results, negative bounds and exclusions at both endpoints. Test a large range with two holes for membership without listing every integer. Keep the domain of admissible numbers separate from the identity of the variable drawing from it.

**Done:** `span_*` in the library covers these cases from the ends alone, and the tests compare every operation on random spans, negative bounds included, with explicit finite sets. `[0, 1000000]` with two holes is three spans, and membership is a test on them.

Distinguish the **domain** (admissible values), **support** (currently positive mass) and **distribution** (normalized weights). Zero removes a value from support, not from the domain. A uniform prior is an explicit policy over a finite, nonempty set of distinct outcomes, not a consequence of finding multiple answers. There is no uniform distribution over all integers.

**Pass when:** All census counts match and a missing self-edge identifies the affected individual. For two-valued finite inputs, complement twice returns the original relation within scope. Unknown membership must not silently become false.

### 3a. Parallel values in pure expressions

**Status: research, with prototypes.** Steps 1 to 4 below were carried out outside the language: see [Parallel values](parallel-values.md) and [decision 6](#6-parallel-values-and-alternative-valued-expressions). The semantics are recommended as the reference for stages 4 to 6; the scoped notation [isn't added](#12-defaults-that-now-stand). No syntax is committed.

**Goal:** Investigate carrying zero, one or many numeric alternatives through ordinary arithmetic without explicit collection operations. Revisit the [equation design's single-answer boundary](equations.md#next-steps) without changing the default behavior of functions, lists or handlers.

**Before coding:** Compare [Curry](https://www.curry-lang.org/)'s call-time choice (one choice shared by all uses of a binding), *The Verse Calculus: A Core Calculus for Functional Logic Programming* (Lennart Augustsson et al., 2023) on choice and failure, and [CLP(FD)](https://www.swi-prolog.org/pldoc/man?section=clpfd) on domains. Ask which problems need a new expression form rather than a shorter way to write a query.

**Prototype in order:**

1. Keep experiment D as the reference. Compare today's queries, a scoped binding lowered to those queries, and implicit alternatives in every expression. Prototype the scoped version first. The following is **design notation, not valid Floor**:

   ```text
   let x where square(x, 16)
   let y = abs(x)
   let z = x + 1
   ```

2. Evaluate pure operations per consistent binding. Observing `y` alone gives `4`; observing `(x, y, z)` gives `(-4, 4, -3)` and `(4, 4, 5)`. Check that `let a = x` shares the choice even across a function call. Fresh bindings can vary separately, but statistical independence requires a model. Duplicating or inlining an expression must not change which choices are shared.
3. Distinguish a comparison used as a value (`x > 0` yields both Booleans) from the same comparison as a guard (keep only `x = 4`). Test zero, one and two answers with `square(x, -1)`, `square(x, 0)` and `square(x, 16)`. Decide how to report an arithmetic error in one branch; do not silently equate errors, `None`, undefined truth and no solutions.
4. Define where alternatives may leave the scope. Initially require a unique concrete result or explicit collection, reduction or iteration before state writes, sends and host effects. Do not pick the first solution or broadcast implicitly. Test zero and multiple recipients, and two derivations of the same recipient.

**Pass when:** The scoped form agrees with the reference rows, preserves sharing and ordinary list behavior, and cannot multiply effects implicitly. Measure independent choices against repeated references to one choice, including a budget cutoff and a deterministic single-value workload. If the notation does not simplify real examples enough to justify its cost, retain query-only alternatives and continue the domain work.

#### Array programming comparison

**Done:** [the comparison](parallel-values.md#compared-with-array-programming). Alternatives are named axes, but conditions make the grid ragged, so rows stay the model. The question was: can array programming explain how ordinary operations apply to alternatives? Start with [experiment D](#experiment-d-one-unknown-several-possible-values) and the [alternatives tests](../tests/alternatives.test.ts). Keep relational joins as the reference: a list holds its elements together, while alternatives describe what one unknown could be.

Define `fn square(x) is x * x` in Recommended or `square(x) is x * x` in [Subject-first](syntax-survey.md#subject-first). Either way, ask `square(x) = 16` in a query. Compare these cases before considering new notation:

| Array idea | What to check in Floor |
|---|---|
| Scalar extension (broadcasting) | `x + 1` gives `-3, 5`. Can a pure function apply to each compatible binding just as naturally? |
| Named axes | Treat each fresh choice as a dimension. `x + x` gives only `-8, 8` because both uses share one choice. Can the same rule explain why `abs(x) - x` gives only `0, 8`? |
| Outer product | Add `square(y) = 16`. Pairing by position misses valid answers: `x + y` has four input pairs but only three distinct sums, `-8, 0, 8`. Keep both ways to get zero until projection. |
| Boolean masks | `p = (x > 0)` retains both bindings with their Boolean values. A guard `x > 0` keeps only `4`. How should filtering affect other expressions sharing `x`? |
| Rank polymorphism (what a function treats as one input) | Compare a list of alternatives with alternatives between whole lists. When should a function see a list intact rather than operate on its elements? Preserve ordinary list behavior. |

**Where to start:** Compare [NumPy's positional broadcasting](https://numpy.org/doc/stable/user/basics.broadcasting.html) with [Xarray's named dimensions](https://docs.xarray.dev/en/stable/generated/xarray.broadcast.html). Then look at APL, J, [BQN](https://mlochbaum.github.io/BQN/) and Remora for how functions apply at different ranks. Record which rules predict the existing rows and where the analogy breaks, especially when constraints rule out some combinations. No new prototype is needed for this comparison.

**Revisit later:** In stage 4, ask whether a scenario can act as an axis. In stages 5 to 5b, compare reducing over one axis while keeping others with grouping evidence, normalizing weights and summing out a variable. Distinct sums alone cannot tell us their probability. In stages 6 and 6a, compare masks with domain narrowing and scans with successive refinement steps. Defer sparse storage and fusion of successive operations (see [Futhark](https://futhark-lang.org/)) until measurements justify them. The analogy requires neither a dense grid nor implicit iteration of effects.

### 4. Hypothetical worlds

**Status: implemented in part.** `possibly(valid, holds, a)`, `necessarily(valid, holds, a)` and `satisfiable(valid)` are library definitions over explicit world ids, and agree with the hand-written baselines in the [roadmap tests](../tests/roadmap.test.ts): a two-coloured path, the same path with one node's colour fixed, a triangle with no colouring, and experiment C. [The Lighthouse](experiments.md#one-row-for-each-world) with one input left out agrees, as rows with a world, with eight replays of the story. Enumerating stable models of a program, and budgets, are **proposed**.

**Goal:** Explore several explanations or plans without running several live timelines. Begin with explicit world IDs, proposed facts, violations, valid worlds and queries for possible and necessary conclusions.

**Before coding:** Compare [Alloy model finding](https://alloy.readthedocs.io/en/latest/language/commands.html), [clingo's grounding and solving](https://potassco.org/clingo/) and [Floor's temporal tests](../src/lang/semantics/testing.ts). Choose the question first: satisfying assignments, stable models and replay without a scene are different operations. For stable models, study Gelfond and Lifschitz, *The Stable Model Semantics for Logic Programming* (1988), before generalizing experiment C.

**Prototype and tests:** Use experiment C and the two-color path; add a triangle with no valid two-coloring, a unique solution, and a positive cycle with no supporting fact. In [The Lighthouse](../examples/05-story.floor), compare who could learn the secret with and without Ben's visit. Compare with the existing named-scene replay, without replacing it.

Carry stage 3a's sharing test into worlds: the two valid path colorings give each node both colors individually, but adjacent nodes never share a color in a valid world. Join observations on the same world ID before projecting it away. A possible value is not a separate live timeline.

For weighted worlds, specify which mutually exclusive assignments carry prior mass. Finding two stable models does not make them equiprobable. Distinguish a logically possible world with zero prior weight from an invalid world. Do not normalize an incomplete enumeration and present it as the exact posterior.

**Pass when:** Candidates cannot leak facts across worlds or touch live actor IDs, queues, effects, history or watches. Only an explicitly selected action sent as a normal message can change the live world. Exhaustion, no models and a budget cutoff have distinct reports. Never claim necessity from a partial search.

### 5. Evidence and aggregation

**Status: implemented in part.** Comprehensions keep their semantics, and identity is kept by naming the source ([decision 5](#5-comprehensions-aggregation-and-evidence-identity)). `noisy_or(cause, p)` gives `0.75` for two independent causes of `0.5` and `0.5` for a retelling, and follows deletions tick by tick. Weights combined along recursive derivations (semirings, user-defined operators) are [deferred](#12-defaults-that-now-stand).

**Goal:** Separate how evidence combines along a derivation from how competing derivations combine. Keep confidence decay as a normal function. Start with existing operations, not a probability keyword.

| Interpretation | Along one path | Across alternative paths |
|---|---|---|
| Reachability | AND | OR |
| Shortest distance | Add | Minimum |
| Strongest weakest link | Minimum | Maximum |
| Best path under independent edge probabilities | Multiply | Maximum |
| Finite probability model | Multiply factors for one assignment | Sum mass over disjoint assignments |

**Before coding:** Study [Scallop's reasoning modes](https://www.scallop-lang.org/), [Flix fixpoints](https://doc.flix.dev/fixpoints.html) and Green, Karvounarakis and Tannen, *Provenance Semirings* (2007). Decide whether the unit is a distinct row, derivation or source event. Separate aggregation on completed results from aggregation inside recursion. For recursion, specify monotonicity, duplicate handling, termination and retraction behavior before accepting user-defined operators.

**Prototype and tests:** Start with [existing lattice and probability examples](../examples/08-logics.floor). For two independent causes of probability `0.5`, the union is `0.75`; two retellings of the same cause still give `0.5`. The maximum is a best path, not the probability of any path. Track source identity in the test data. Duplicate a report, retract the strongest one, reverse input order and add a cycle.

Use the [round-trip story](../examples/10-roundtrip.floor) to distinguish a teller, an original observation and a derivation. A second teller can support the same observation without becoming a second eyewitness. Combining overlapping events is not ordinary addition; neither `max` nor a sum of path probabilities generally gives the probability of reachability.

**Weighted version of experiment D:** Give the roots explicit weights `1:1`, then `1:9` in `(-4, 4)` order. A deterministic function transports each assignment's weight unchanged. Sum weights for identical outputs only when the input assignments are disjoint. Compare these results against explicit enumeration:

| Query | Uniform prior | Prior `1:9` |
|---|---|---|
| `abs(x)` | `4` with probability 1 | Same |
| `x - x` | `0` with probability 1 | Same |
| `x - y`, independent draws from the same prior | `-8: 0.25, 0: 0.5, 8: 0.25` | `-8: 0.09, 0: 0.82, 8: 0.09` |
| `x > 0` as a Boolean | True with probability 0.5 | True with probability 0.9 |
| Condition on `x > 0` | `4` with probability 1 | Same |

**Pass when:** Each interpretation agrees with a hand calculation or small enumerated worlds, incremental updates match full recomputation, and unsupported recursive sums are rejected. Keep the story's current confidence heuristic labeled as such. Do not infer independence from distinct tellers.

### 5a. Bayesian refinement per actor

**Status: implemented in part.** `normalize(weight, h, p)` and `normalize_by(weight, group, h, p)` reproduce the weighted roots and experiment E's beliefs per observer at every tick, and `no_support_by` reproduces Ben's conflict; `weight_gap` lists duplicate and negative weights (step 1). `distribution_gap` finds conditional distributions that don't add up to 1 (step 1), and [the example](../examples/15-probability.floor) tracks something that moves, with ticks where nothing is seen (step 4). A [delayed report](experiments.md#news-that-arrives-late) gives the same beliefs whenever it arrives, checked against a sum over every path. Finding rows that are missing altogether is **proposed**.

**Goal:** Derive beliefs from actor-owned observations, not by overwriting the world or repeatedly multiplying yesterday's posterior by the entire history. Start with finite, mutually exclusive and exhaustive hypotheses. Group by observer, subject and question, including the time the question refers to. Experiment E fixes all but the observer.

**Model:** For a hypothesis `h`, compute `w(h) = prior(h) * P(observations | h)`, `Z = sum_h w(h)` and, only for `Z > 0`, `posterior(h) = w(h) / Z`. Hard constraints contribute 0 or 1. Soft factors can favor some assignments; call the result a Bayesian posterior only when the factors represent a justified likelihood model. Multiplying individual likelihoods requires conditional independence given the hypothesis, or an explicit conditional factorization.

**Prototype in order:**

1. Reproduce experiment E using ordinary relations. Vary the prior independently of the observer's hit and false-alarm rates. Require complete, unique likelihood entries for the observed events, valid probabilities and a normalized prior. Reject missing, duplicate-conflicting, negative or non-finite inputs rather than treating them as neutral evidence.
2. Key reports by observation ID, not message delivery. A forwarded report changes nothing. A second conditionally independent report with Ana's rates raises her lighthouse belief from `4/5` to `16/17`. If reports share a source of error, model that source jointly instead of assuming independence from different IDs.
3. Retract evidence and correct a witness model. Recompute from the original factors and compare with incremental updates, including when a zero disappears. A zero prior stays zero under ordinary conditioning; revising the prior is a different operation. `Z = 0` means the evidence has no support under this model. Report it locally, not as a uniform fallback, a random choice or a global tick rejection.
4. Separate belief about a fixed event from tracking movement. For changing locations, first predict the next distribution using `P(next | previous)`, then condition on **new** evidence. Test one movement step, a tick with no observation and a delayed report about the earlier tick. Compare replay from that tick with a full recomputation. Do not reinterpret an old sighting as a fresh one or assume confidence decay is a movement model.

**Pass when:** Within a documented tolerance, valid distributions sum to one per group and are invariant under reordering evidence or multiplying all weights by a common positive constant. Removing evidence restores the earlier belief for a fixed question. A conflict for Ben never changes Ana's rows. Historical reads, rollback and watch deltas agree with recomputation. An explanation traces a posterior to its prior, event IDs, likelihoods and normalizer.

### 5b. Joint distributions and inference

**Status: implemented** for exact answers over a fixed set of variables ([decision 14](#14-joint-distributions-are-ordinary-rules)). The first test below, and the standard alarm network, are in [the example](../examples/15-probability.floor).

| Sum | Added up | One variable at a time |
|---|---|---|
| Chain of 16 variables, two values each | 2.5 s | 0.06 s |
| Chain of 20 | Error, after 26 s | 0.07 s |
| Chain of 60 | Error | 0.4 s |
| 4 by 4 grid, which has cycles | 1.9 s | 0.6 s |
| Colourings of a ring of 14 | 0.33 s | 0.20 s |
| `a < b < c < d` below 200: 64,684,950 | Error | 0.09 s |

These include the 5,000 candidates that are tried first, and most of the time is spent there.

**Which variable first.** The one that brings the fewest others together. Taking them as written is as good for a chain or a grid, but for a hub with 14 arms that is written first, the largest table has 16,384 rows instead of 2.

**Checked against:** adding everything up, on 2,500 random programs over three ticks (shared causes, conditions, `not`, lists with repeats, groups, disconnected parts, divisions, failures); and independent calculations for the chain, the grid, the alarm, the moving boat and the counts.

**A model as one rule.** With `joint` as a rule of its own, and one sum over it:

| Question | Time |
|---|---|
| Chain of 24 (16,777,216 assignments): the last variable | 0.17 s |
| The first variable, given the last, through a second rule | 0.31 s |
| How many assignments | 0.82 s |
| Chain of 60: the last variable | 1.2 s |
| One cause with 20 effects, two of them seen | 0.2 s |

Each was an error before. A chain takes longer than with the factors in the sum, because the rule is counted first and its query is planned again. For the last one, each effect has to be summed out by itself first: taking the cause first would make a table of every combination.

[The tests](../tests/probability.test.ts) compare small joint rules, listed and put in place, on random programs over four ticks: two weights for one assignment, conditions, `not`, `or`, `forall`, swapped names, evidence through a second rule. That found that a changed sum could leave its old row behind in the tick where a rule got too large, because the old sum came out with another last digit. That tick is now evaluated afresh.

**Rescaling or logarithms?** Both. Each table is scaled by a power of two, which is exact, so a long sum doesn't fade out on the way. It doesn't help if the answer itself is too small to be a number, or if a program multiplies a list of chances. That is what `normalize_log` is for.

**Compared with others.** ProbLog gives a fact a probability and derives the probability of a query, also through recursion, by compiling proofs. Floor can't do that through recursion. WebPPL and Anglican sample, which reaches continuous and unbounded models, approximately. Floor stays finite and exact, and its facts don't become likely: a probability is a column.

**Goal:** Represent a factor as a relation from a tuple of variables to a finite nonnegative weight. Join factors on shared variables, multiply compatible factors once, sum over hidden variables and normalize the requested results. Start with explicit joint rows as the correctness reference. Keep a distinction between a Bayesian network's conditional distributions and a general factor graph's weights.

**First test:** Ben and Cara each have an independent uniform prior over harbour and lighthouse. The four assignments start at `0.25` each. A hard `together` factor leaves two, each with posterior `0.5`. Observing Ben at the harbour must then put Cara there with probability 1. Removing `together` leaves Cara at `0.5`. Separate single-person distributions cannot distinguish these cases.

**Before optimizing:** Compare [ProbLog](https://dtai.cs.kuleuven.be/problog/) on shared probabilistic facts, [WebPPL](https://webppl.org/) and [Anglican](https://probprog.github.io/anglican/) on conditioning versus sampling, and Kschischang, Frey and Loeliger, *Factor Graphs and the Sum-Product Algorithm* (2001) on local computation. Investigate weighted constraint satisfaction separately: minimizing cost or finding the most likely joint assignment is not summing over alternatives.

**Pass when:** Exact variable elimination matches enumeration for every small test graph, including shared causes, deterministic constraints, disconnected components and cycles. Compare elimination orders by peak intermediate rows and runtime. Test long chains of small likelihoods against a high-precision reference; compare rescaling and log-space summation so numerical underflow is not mistaken for impossible evidence. Defer approximate inference until an exact baseline and accuracy budget exist.

### 6. Constraint propagation

**Status: implemented for whole numbers**, within a query ([search.ts](../src/lang/semantics/search.ts)) and through rules too large to list ([demand.ts](../src/lang/semantics/demand.ts)), without new syntax. The deferred research below is still open.

**What was built.** When a query reaches the first variable that has something to gain, it takes the bounds of every variable whose values can be known ahead: from `range`, from a list, or from a column of facts. Each condition narrows the bounds of its variables, which can narrow another's, until nothing changes. This is repeated after every choice. So the parts of a query constrain each other, whichever order they are written in.

It covers `+ - * %`, `abs`, comparisons, equations and values worked out on the way (`z = x * y`), where every number is whole and no result can pass 2^53. Outside that a condition narrows nothing, and is still checked. It only leaves out candidates that a condition certainly rejects. The query's own steps check the rest, so its answers, their order and its errors are those of trying everything.

| Query | Candidates before | After | Time |
|---|---|---|---|
| `x + y = 10, x - y = 2`, each to 1,000 | 1,003,002 | 10 | 271 ms → 0.1 ms |
| `x + y + z = 6`, each to 200 | 8,040,200 | 24 | 3.0 s → 0.1 ms |
| `x < y, y < 3`, each to 1,000 | 1,001,000 | 5 | 224 ms → 0.1 ms |
| Pairs of 600 facts with `x < y` | 360,601 | 180,300 | 305 → 255 ms |
| 5,000 small searches, nine pairs each, where nothing is ruled out | 65,000 | 64,943 | 82 → 118 ms |

The last row is the cost: looking ahead takes about 7 µs each time a search starts. These are best of four on one machine, not a benchmark.

**Through rules.** A relation with too many facts to list is worked out where it is used ([decision 13](#13-conditions-narrow-a-search-in-another-rule)). Each of these was an error before:

| Rules | Candidates | Time |
|---|---|---|
| All `a <= b <= c` below 1,000; then `a + b + c = 1000` and Pythagoras | 62,390 | 54 ms |
| All pairs up to 1,000; then `x + y = 10, x - y = 2` | 10 | 0.3 ms |
| The same, counting pairs with `x + y = 50` | 102 | 3 ms |
| All triples below 500; then a sum that is a fact, with two facts changing each tick | 65 a tick | 1.3 ms a tick |

The trial costs the checker 30 to 90 ms for each such relation, and 280 ms in the slowest chain measured. A rule whose ranges multiply to 200,000 or less has no trial.

To find that out before the program runs takes one rule that isn't recursive, with ranges and lists written in the program, whole-number conditions that can't fail, facts apart from those numbers, and `not`. Two rules for one relation, `prev`, a key or a `min` column, and a use inside a function still need it listed. Rules over facts are found out about [as it runs](#15-a-large-joint-rule-is-worked-out-where-it-is-used).

On 4,100 random programs over five ticks, with small relations treated this way too, every fact, effect, error, violation and host query matched listing them. The comparison also found a wrong answer that was there before: a count inside a comprehension that depended on the comprehension's own variable (`[[x, len([y for e(x, y)])] for n(x)]`) counted for every `x` at once. That is fixed.

**What it doesn't do.** Narrow through a function of the program's own or a comprehension's result; remember single values that are ruled out, only bounds (so five queens gains little); choose which variable to try first; or prune by the best answer so far, for `min` and `max`. Weighted search, below, is untried.

**Goal:** Reduce candidate generation without changing the solution set. Start with finite integer domains, equalities and bounds. Treat general simultaneous equations and continuous models as separate research problems.

**Before going further:** Compare [MiniZinc](https://www.minizinc.org/), [CLP(FD)](https://www.swi-prolog.org/pldoc/man?section=clpfd) and [Modelica's acausal equations](https://modelica.org/). Distinguish narrowing a domain, eliminating an unknown algebraically and searching remaining assignments. Decide how integer restrictions interact with Floor's floating-point numbers, division and rounding.

**Prototype and tests:** Extend the [equation solver](../src/lang/semantics/solve.ts) only after recording the current candidate counts. Narrow supported finite domains until stable, branch on remaining choices, then check answers forwards. Compare with exhaustive search on small random systems, the `(6, 4)` example, five queens (10 solutions), tied optima, inconsistent bounds and unconstrained variables.

Use stage 3's integer domains and stage 3a's binding semantics together. With `x` and `y` in `1..10` inclusive, `x + y = 10` admits nine pairs. Adding `x > y` leaves four; `x - y = 2` leaves only `(6, 4)`. Check the complete pairs at every step, not just each variable's bounds. Retain the equation even when neither domain can shrink further. Removing a constraint in a later snapshot must restore the corresponding possibilities.

**Weighted check:** Prune proven impossibilities, not merely unlikely assignments. Compare the surviving support, total mass `Z` and normalized answers with stage 5b's enumeration. Preserving the best solution alone is insufficient. Keep exact pruning separate from any explicitly approximate cutoff.

**Deferred research:** Separate membership, finding one witness, enumeration and proving completeness. Only after the finite tests pass, try an unbounded integer predicate and a string domain defined by regular-language intersection and difference. Compare finite automata with the [SMT-LIB strings theory](https://smt-lib.org/theories-UnicodeStrings.shtml). A pattern that tests a string does not guarantee finite enumeration. Unsupported operations and exhausted budgets must not return an empty answer as if impossibility were proved.

**Pass when:** No valid answers are lost, no invalid ones added, all optimal ties survive and premise order does not change results. Demonstrate fewer explored candidates on representative workloads. Do not promise that propagation alone will solve an unbounded simultaneous system.

### 6a. Iterative refinement and convergence

**Status: implemented in the host**, as `rt.runUntil(query, { maxTicks })` and `--until` on the command line. The experiments below are [tests](../tests/until.test.ts), and pass. No syntax: a host that decides when time moves can also decide when it stops, and the condition is an ordinary query.

**What was learned.**

- It ends in one of four ways: `match`, `idle` (nothing is left to happen), `limit` or `stopped` (the program can't go on). Only a match says anything about the query.
- Going on afterwards gives the same history as stepping by hand. Messages in flight stay queued.
- "Nothing has changed since the last tick" needs no mechanism. It is a rule with `prev`, `rule settled() if forall Player.move(p, m) { prev Player.move(p, m) }`, and the condition is `settled()`. A longer cycle, such as the dilemma's moves every two ticks, is found by querying earlier ticks from the host.

**Question:** Can an ordinary relational query tell the host when to stop advancing the world? Stage 6 narrows domains within a solve. Here an actor or algorithm produces successive estimates across ticks. The stopping condition observes progress; it neither chooses the next estimate nor guarantees convergence.

**Prototype:** Start with manual host stepping before adding syntax. Test the initial snapshot and each committed snapshot, never a handler's draft. Stop at the first definite match, record the tick and matching rows, and leave pending messages available for resumption. Compare `run until solved(x) limit 100` (proposed notation only) with the host version. Count the limit in additional ticks; a match on the last allowed tick counts as success.

**Experiments:**

- Start at `x = 1` and update `x` to `(x + 2 / x) / 2` once per tick. The first snapshot satisfying `abs(x * x - 2) < 0.000001` should be tick 4. A stalled estimate of `1` is stable but fails the constraint.
- In the [iterated dilemma](../examples/12-dilemma.floor), compare just the players' moves across snapshots. They repeat every two ticks while scores change. Distinguish a repeated observation from a cycle of the entire world. Try requiring unchanged moves for several consecutive ticks.
- Give a late starter the same global deadline as the other players. Check that stopping after tick 7 includes every player's committed update for that tick, regardless of personal round counts.

**Pass when:** Manual stepping and the prototype agree on the stopping snapshot, history and effects, including after resumption. Distinguish a match, inactivity without a match and budget exhaustion. Report observed cycles separately; neither repetition nor a cutoff proves a constraint unsatisfiable.

### 6b. Interchangeable solvers

**Status: first experiment done.** Stage 6's narrowing is the specialist and trying everything is the reference, with `interp.exhaustive` to choose the reference. They agree on 600 random queries, on 25 ticks of changing facts, and on a whole history with a negation, a sum, a check, a watch and a reaction. Where the specialist can't help it declines, one condition at a time. An unfinished search follows [decision 9](#9-a-search-that-is-too-large). Choosing solvers from outside the runtime is still proposed, and has no user yet.

**First experiment:** Run [one bounded problem](solvers.md#first-experiment) with exhaustive forward evaluation and a specialist. Give the planner access to both methods. Test fallback when the specialist declines or stops early, and compare candidate counts with stage 6's baseline.

**Pass when:** Completed runs agree on all rows and observable history, including when negation depends on a missing row. An unfinished search must not appear as an empty or complete relation. Resolve the [numeric completeness question](solvers.md#correct-answers-can-still-be-incomplete) before generalizing beyond the tested domain.

### 7. Optional solver integration

**Status: parked**, not started.

**Goal:** Use specialized search only where earlier benchmarks show a need. Keep the language embeddable and the default runtime independent of external solvers.

**Before coding:** Compare one representative task per backend: MiniZinc for discrete optimization, clingo for stable models, [Z3](https://microsoft.github.io/z3guide/) for symbolic constraints. Check licensing, browser/Wasm availability, binary size, startup, cancellation, numerical semantics and deterministic replay. Select one backend only if there is a concrete workload and deployment target.

**Prototype and tests:** Follow the [embedding contract](embedding.md). A host receives a bounded problem and snapshot ID, returns data plus a completion status, and records the result for replay. Revalidate returned candidates before acting. A feasible result is not proof of optimality or completeness. Test missing backend, timeout, cancellation, stale snapshot, malformed result, contradictory answers and varied enumeration order.

**Pass when:** Small complete results match the independent reference, incomplete results are labeled, replay needs no solver, and a host without the integration still runs ordinary Floor programs. Never let solver latency block a normal tick or a solver write actor state directly.

**Optional decision boundary:** Computing a distribution requires no randomness. Compare deterministic policies (threshold, highest probability with explicit tie handling, expected utility) with an explicit host draw. A distribution never sends messages by itself. If sampling is needed, record the request, snapshot and sampled outcome for replay. Verify that conflict or incomplete inference cannot silently trigger a draw, and rejected ticks cause no external action. Label approximate estimates with method, budget and uncertainty; do not infer zero probability from zero observed samples.

## Verification and handoff

1. **Capture the baseline first.** Turn experiments A to E into regression fixtures before changing the language. Keep negative tests for unsupported cases. Compare actual rows, not just counts. For the census, independently iterate integer masks and check the mathematical definitions directly, without Floor's planner. For alternatives, compare projected rows and full bindings separately against explicit enumeration. For weighted answers, check per-actor mass, support and conflicts at every tick against hand calculations or an independent joint table.
2. **Build one vertical slice.** Specialize one read-only closure definition for two graphs. Compare against handwritten rules and the tagged encoding. Measure compile time, generated rule count, changed rows and work per tick. Decide whether references need runtime identity only after this comparison.
3. **Exercise time and ownership.** Insert and remove edges, reject a transition, query old snapshots and replay the story. Compare incremental and fresh evaluation after each tick, including undefined facts, watch deltas, messages, effects and explanations. Use [snapshot](../tests/snapshot.test.ts), [incremental](../tests/incremental.test.ts) and [law](../tests/laws.test.ts) tests as templates.
4. **Measure before extending.** Benchmark sparse chains, dense cyclic graphs, disconnected graphs, repeated small edits and bounded search separately. Record revision, Node version, hardware, input size, seed, warmup, median and tail latency, peak memory and search work. Compare against the same workload on the baseline. Set budgets for the intended host before deciding whether to add a new execution strategy.
5. **Review each stage independently.** Record the example it simplifies, unsupported cases, measured cost and a go/no-go decision. Prefer library definitions or compiler expansion over new runtime mechanisms when results and diagnostics agree.

With the repository dependencies installed and a Node version supporting the TypeScript CLI, use these existing entry points. Step 1 is done: the experiments above are fixtures in the roadmap tests.

```bash
npm test -- tests/roadmap.test.ts tests/generics.test.ts tests/library.test.ts tests/alternatives.test.ts
npm test -- tests/relations.test.ts tests/logics.test.ts tests/equations.test.ts
npm test -- tests/snapshot.test.ts tests/incremental.test.ts tests/laws.test.ts
npm run floor -- examples/05-story.floor --test
npm run bench
npm test
npm run build
```

For syntax changes, require round trips across presets and front matter. For new execution paths, compare the interpreter with WebAssembly where supported and check host behavior when compilation falls back. A passing bounded experiment establishes what Floor can express at that scope, not an unrestricted solver guarantee.
