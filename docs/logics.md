# Other logics in Floor, and where Floor breaks down

Floor's logic is Datalog with stratified aggregation, `forall`, `or`, min and max columns, and past-time temporal operators. This note tries other logics on it: which ones it can express as they are, which need a workaround, and where it stops. Each claim here is a test in [tests/logics.test.ts](../tests/logics.test.ts). The tests in its second group pin down where Floor breaks, so if one of them starts failing, Floor has learned something new. [examples/08-logics.floor](../examples/08-logics.floor) shows the ones that run as one program.

This pass also changed Floor in three places:

- **Negation through recursion now has an answer.** A plain `not` through a cycle used to be rejected ("This cycle has no stable answer"). Such a group now gets the well-founded semantics, so a fact can be true, false or **undefined**. That one change makes game positions, argumentation and conflicting defaults expressible. See [language.md](language.md#queries) and [foundations.md §2.2](foundations.md#22-negation-through-recursion-the-well-founded-semantics).
- **Rule heads can aggregate.** `rule chance(e, noisy_or([p for ...])) if cause(_, e, _)` used to fail with "'p' in the head is not bound". The variables a comprehension in a head uses are now its own, as they already were in a body.
- **Runaway function symbols fail cleanly.** `rule nat(S(n)) if nat(n)` used to crash the runtime with a JavaScript stack overflow. It is now reported like any rule that keeps inventing values: "holds values nested more than 500 deep".

## Summary

| Logic | Verdict | How, in Floor | Where it stops |
|---|---|---|---|
| Modal logic (K) | Runs | `forall sees(w, v) { p(v) }` is □, an atom is ◇ | One frame, given as facts; no modal operators in the syntax |
| Deontic logic | Runs | `forbidden`, `permitted` (by `not`), contrary-to-duty rules, `warn`/`never` for violations | Conflicts of duty need priorities you write yourself |
| Defeasible / default logic | Runs | `flies(x) if bird(x), not abnormal(x)` | Conflicting defaults give *undefined* (skeptical), never a choice of extensions |
| Three-valued logic (well-founded) | **Runs (new)** | `not` through a cycle | No stable models: one answer, with undefined facts, never several answers |
| Abstract argumentation | **Runs (new)** | Grounded extension: `stands` if not `contested`, and `contested` if an attacker doesn't fall | Preferred and stable extensions need choice |
| Fuzzy logic | Runs | `min` for "and"; `: max` columns for the best chain | Only idempotent operators (min, max) through recursion |
| Probabilistic logic | Partly | Joint distributions with finitely many values, exactly ([probability](language.md#probability)); noisy-or over causes (no recursion); most-probable path with a `: max` column | Probability through recursion (`reach` in a cyclic graph) is an aggregate in a cycle: rejected |
| Belnap's four-valued logic | Runs | Separate "told true" and "told false" relations, four rules | |
| Paraconsistent reasoning | Runs | As Belnap; contradictions are data, `warn` reports them | `never` rolls back a contradictory tick rather than reasoning through it |
| Epistemic logic | Partly | Nested knowledge as values: `Knows(who, Fact(p))`; "everyone knows" by `forall` | Unbounded nesting ("I know you know I know...") never ends: cut off by a depth guard you write, or by Floor's limits. Common knowledge is infinite |
| Past-time temporal logic | Runs | `prev`, `once`, `historically`, `since` | |
| Event calculus | Runs | Fluents as actor state; `started` with `not prev`; `holds since started` | |
| Future-time temporal logic (LTL) | **Runs (new), in tests** | `expect always q`, `eventually q`, `p leads to q within N`, `q only after p` | Not in rules: a rule can't wait for the future. No nesting (`always eventually`), no `until` |
| Equality reasoning | Runs | Equivalence closure in three rules; a representative by `min` | No congruence closure over terms (egglog-style) |
| Counting quantifiers | Runs | `len([...]) > n`, "most" by comparing two counts | |
| Abduction | Partly | Over a fixed set of hypotheses: "explains every observation" with `forall` | Finding *sets* of hypotheses is search |
| Constraint problems (CLP(FD)) | Partly | Generate and test over finite domains (`x in range(0, 10)`): 5 queens in a few lines | No propagation, so it is exponential; no infinite domains |
| Answer-set programming / choice | Breaks | A colouring comes out entirely undefined | One model per tick, by design |
| Disjunctive heads | Breaks | Not in the syntax | |
| Existential rules (Datalog±, description logics) | Breaks | Not in the syntax; rules can't invent new individuals | |
| Function symbols (Prolog terms) | Partly | Constructors in facts work, bounded recursion works | Unbounded recursion is cut off at 500 levels of nesting or 200,000 facts |
| Prolog-style relations | **Partly (new)** | `fn append(xs, ys) = xs ++ ys` runs in every direction: `append(xs, ys, [1, 2])` lists the splits ([equations.md](equations.md)) | A rule's head still runs forwards only; solving stops at what has finitely many answers; no logic variables in data |
| Higher-order logic (HiLog) | **Runs (new)** | `relation reach(edge, x, y) if edge(x, y)`: a column that takes a relation, specialized for each use before checking ([language.md](language.md#relations-that-take-relations)) | The relation is fixed when the program is written; no relation chosen at run time, stored or returned; a definition has one number of columns |
| Hypothetical reasoning | Partly | `without at N { ... }` in tests | No "assuming q, does p hold?" inside a query |
| Linear logic | Runs (as handlers) | A handler that deletes and inserts is a linear rewrite (see foundations.md §2.4) | Not in rules, by design |

## The logics that run

**Modal logic.** A Kripke frame is two relations: `world(w)` and `sees(w, v)`. "Necessarily p" is `forall sees(w, v) { true_in(v, p) }`, and "possibly p" is `sees(w, v), true_in(v, p)`. Modalities nest by naming the inner one as a rule. As in modal logic K, a world that sees no other has every proposition necessary. Properties of the frame come from the library: `reflexive(sees, world)` for T, `transitive(sees)` for 4, and `reflexivity_gap(sees, world, w)` names the worlds that break T.

**Deontic logic.** Obligations and prohibitions are relations. Permission is the absence of a prohibition (`not forbidden`), and a violation is a rule that joins what happened with what was forbidden. A contrary-to-duty obligation ("if you break it, pay a fine") is a rule over violations, which ordinary deontic logic finds paradoxical (Chisholm) and Datalog finds easy. `warn` reports violations. `never` would forbid them outright, by rolling back the tick that causes one.

**Defeasible and default reasoning.** "Birds fly unless they are abnormal" is stratified negation, and works as long as the exceptions don't depend on the conclusions. When two defaults defeat each other (the Nixon diamond: Quakers are pacifists, Republicans are not), the program is no longer stratified. Floor now answers it with the well-founded semantics: `pacifist("nixon")` and `hawk("nixon")` are both undefined. That is skeptical reasoning, the answer that holds in every extension. Default logic would also offer each extension as a separate answer, which needs choice (below).

**Three-valued logic and games.** `rule win(x) if move(x, y), not win(y)` is the classic program the old checker rejected. Under the well-founded semantics a position is won, lost, or a draw (undefined). The engine computes it with the alternating fixpoint: an overestimate (`not` tested against what is certainly true) and an underestimate (`not` tested against what may be true), each from the other, until the underestimate stops growing. Anything that reads an undefined fact is undefined too, in both directions, so `pacifist(x) or hawk(x)` is undefined for Nixon, not true.

**Argumentation.** In Dung's abstract argumentation, an argument stands when every attacker falls, and falls when a standing argument attacks it. The grounded extension, the most skeptical answer, is exactly the well-founded model of:

<!--
```floor
fact argument("a"), argument("b"), argument("c")
fact attacks("a", "b"), attacks("b", "c")
test "c is defended" { expect stands("a"), falls("b"), stands("c") }
```
-->

```floor more
rule falls(x) if attacks(y, x), stands(y)
rule contested(x) if attacks(y, x), not falls(y)
rule stands(x) if argument(x), not contested(x)
```

Writing `stands` with `forall attacks(y, x) { falls(y) }` instead is rejected with a hint. Inline, `forall`'s double negation reads as positive, and under the well-founded semantics a positive loop is false, not undefined: two arguments attacking each other would both fall. Through a relation of its own, the double negation is two negative steps, and the answer is undefined, which is the grounded semantics. A first version of this change allowed the inline form, and this test caught it giving the wrong answer.

**Fuzzy logic.** Degrees of truth are numbers. "And" is `min`, and the best chain of trust is a `: max` column over `min` along the chain. Recursion through a max column is allowed because max is a lattice join: values only improve, so the fixpoint is reached. Other t-norms work in non-recursive rules (`a * b`, Łukasiewicz `max(0, a + b - 1)`). Through recursion they work only with a max or min column, and only if the rules stay monotone.

**Probability.** The most probable path is max-product, which is a max column. Noisy-or over independent causes is an aggregate in a rule head, which this pass made possible. What doesn't work is probability *through* recursion, as in ProbLog: reachability in a cyclic graph with probabilistic edges is a sum (or noisy-or) over paths, which is not idempotent, so it is not a lattice, and the checker rejects the aggregate in a cycle. Exact probabilistic inference is #P-hard in general, so this would be a separate engine rather than a feature. A model with a fixed set of variables is within reach: its sums of products are [worked out one variable at a time](relation-roadmap.md#14-joint-distributions-are-ordinary-rules).

**Belnap and paraconsistency.** "Told true" and "told false" are independent relations, and four rules give each atom one of T, F, Both or Neither. A contradiction is data, not an explosion. `warn` reports it, or `never` refuses the tick that would introduce it.

**Epistemic logic.** Knowledge about knowledge needs propositions as values: `type Prop = Fact(name) | Knows(who, what)`. Then "b sees a, so b knows what a knows" is `rule knows(b, Knows(a, p)) if knows(a, p), sees(b, a)`. With a cycle of agents who see each other this never ends, because each round nests one level deeper. A `depth(p) < N` guard makes it finite. Without one, Floor stops at 500 levels of nesting or 200,000 facts with an error. *Common knowledge* (everyone knows, at every depth) is infinite, so it can't be built this way. "Everyone knows p" at one level is `forall agent(x) { knows(x, p) }`.

**Time.** Past-time temporal logic is built in (`prev`, `once`, `historically`, `since`). The event calculus maps onto it directly: a fluent is actor state, "initiated at t" is `state(x), not prev state(x), now(t)`, and "holds since t" is `since`.

**Equality, counting, abduction and constraints.** These all work within a finite world. An equivalence closure takes three rules, and a representative is the `min` of each class. "Most of a's friends know s" compares two counts. Abduction over a fixed set of hypotheses is "explains every observation", which is a `forall`. Finite-domain constraint problems are generate and test: 5 queens is one rule over five `col` atoms, and gives its 10 solutions. Without constraint propagation, the search is exponential.

## Where Floor breaks down

The failures fall into five groups. Each comes from a guarantee Floor makes on purpose, so each would cost one of those guarantees to fix.

**1. One answer per tick.** A tick computes *the* state: one model. Answer-set programming, disjunctive heads (`man(x) or woman(x) if person(x)`), the preferred or stable extensions of an argument framework, and abduction that searches for sets of hypotheses all ask for *several* answers, or a choice between them. Under the well-founded semantics a graph colouring is entirely undefined, which is honest but not useful. [foundations.md](foundations.md#22-negation-through-recursion-the-well-founded-semantics) already suggests the fit: choice as an effect inside a test or a planning block, where search can be slow without breaking the promise that a tick finishes quickly.

**2. A closed, finite world.** Every variable is bound by a finite relation or list (range restriction), and rules can't invent individuals. So existential rules ("every person has a mother"), description logics with ∃r.C, infinite domains (`x > 3, x < 6` with `x` unbound), and unbounded function symbols (`nat(S(n))`) don't fit. Bounded versions do. What Floor adds is a clean stop: unbounded nesting is reported at 500 levels, and unbounded growth at 200,000 facts.

**3. Monotone recursion only.** Aggregates may recurse only through `min` and `max` columns, because those are lattices and the fixpoint is guaranteed. Sum, count, product and noisy-or through recursion are rejected, which rules out ProbLog-style inference, PageRank as rules, and "count the paths". A `: sum` column over a *stratified* derivation count is possible, but recursive sums diverge on cycles. The principled extension is Datafun or Flix's user-defined lattices, which needs proofs of monotonicity.

**4. Relations are first-order at run time.** A rule can now take a relation as a column, so `closure(parent)` and `closure(road)` are one definition (HiLog, foundations.md §2.3). Each use is expanded before checking, so the engine never sees a relation as a value: a query can't choose which relation to read, a relation can't be stored in a fact or returned by a function, and one definition can't be used at two numbers of columns (`union` is for binary relations). Those need relations as first-class values, which is Datafun's direction.

**5. Rules only look back.** Rules see the past (`prev`, `once`, `historically`, `since`), never the future: a tick's answer can't wait for one that hasn't happened. The future belongs to tests, which see the whole run, and now have LTL's `always` and `eventually` and the response and precedence patterns (below). What is still missing there is nesting (`always eventually q`, "q keeps coming back") and `until`.

There are also smaller gaps in notation, not in meaning:

- **Prolog-style relations run in one direction, unless they are functions.** `rule append(xs, ys, xs ++ ys)` derives forwards from lists that already exist. Written as a function, `fn append(xs, ys) = xs ++ ys`, it is a relation a query can run backwards: `append(xs, ys, [1, 2])` gives every split. Floor solves against values, never with logic variables in data, so it runs backwards only what has finitely many answers (see [equations.md](equations.md)).
- **No hypothetical queries.** `without at N` asks "what if this scene never happened?" in tests. λProlog's "assuming q, does p hold?" inside a query is missing (foundations.md §2.3).
- **Facts and rules can't share a relation.** `fact bird("tweety")` plus `rule bird(x) if penguin(x)` is an error, and needs a base relation (`sparrow`) and a rule. This is deliberate (only actors change facts), but it is the first thing a Prolog programmer hits.
- **`forall` through a cycle** needs a relation of its own, as described above.

## Future time, in tests

A rule describes one tick and can't wait for a later one, so future-time temporal logic lives in tests, which see the whole run. Four operators, checked over the run with the finite-trace semantics (LTLf: what is still owed when the program stops counts as not done):

<!--
```floor
fact price("bread", 3), price("coffee", 9)
relation in_cart(item key, qty)
fn budget() is 10
rule items(len([i for in_cart(i, _)])) if now(_)
rule unpriced(i) if in_cart(i, _), not price(i, _)
rule total(sum([n * p for in_cart(i, n), price(i, p)])) if now(_)
actor Cart() {
  pub on add(item, n) { insert in_cart(item, n) }
  pub on trim() { delete in_cart("coffee", _) }
}
spawn @cart is Cart()
when total(t), t > budget() { @cart <- trim() }
at 1 { @cart <- add("caviar", 1)  @cart <- add("bread", 1) }
at 2 { @cart <- add("coffee", 1) }
```
-->

```floor more
test "the cart puts itself right" {
  expect always items(n), n <= 10                       // G: at every tick
  expect eventually unpriced("caviar")                  // F: at some tick
  expect total(t), t > budget() leads to total(u), u <= budget() within 1
  expect total(t), t > budget() only after in_cart("coffee", _)
}
```

- `p leads to q within N` is the **response** pattern (G(p → F≤N q)). Each answer of `p`, *when it becomes true*, must be followed by an answer of `q`, with `p`'s variables, at that tick or within N after. Without `within`, by the end of the run. It is edge-triggered, like `when`, because facts persist: `asked(c, q)` stays true after the question is answered, and a level-triggered reading would demand a fresh answer at every tick, which a brief response (a door that opens for one tick) can't give. The first version checked every tick, and the event-calculus test in `tests/logics.test.ts` showed why that is wrong.
- `q only after p` is the **precedence** pattern: no answer of `q` before `p`, with `q`'s variables, has held.
- A failure names the tick and the answer that broke it: `total(t), t > budget() became true at tick 4 (t = 19.5), and total(u), u <= budget() didn't hold by tick 5`, which is what [examples/03-reactive.floor](../examples/03-reactive.floor) prints with scene 5 deleted. A pass says how: `3 answers of asked(c, q), each followed; the longest wait was 2 ticks`, or that it held vacuously (`p never held, so nothing was owed`).
- They work with `without at N`: "if this scene never happened, the alarm would never be answered".
- `always`, `eventually`, `leads to`, `within`, `only after` are only words in an expectation, so `always(x)` can still be a relation. Like `expect` they are respelled per syntax: the two-letter syntax writes `ex al !answered(…)`, `ex asked(c, q) to answered(c, q) wi 2` and `ex q af p`, and front matter can rename them (`leads_to: followed by`). A respelling can't start with a word that would continue the query before it (`and`, `or`, `by`, `at`, …).

This is where Floor's reactive side and its logic meet. A `when` reacts to an answer that becomes true. `leads to` is the specification of that reaction ("every order is answered within 2 ticks"), checked over the run. A program's reactions are its implementation, and its tests can now state, in the same queries, what the reactions are for.

## What to do next, cheapest first

1. ~~Future-time operators in tests~~: **done**, see below.
2. ~~Generic rules (HiLog)~~: **done** (`semantics/generics.ts`), with a library of relations written in Floor (`src/lang/std/relations.ts`). What is left of group 4 needs relations as values.
3. **Hypothetical queries in `why` and the console** (`why not p assuming q`): M. Persistent relations make the assumed database cheap.
4. **Incremental well-founded evaluation**: M. Groups with undefined facts, and everything downstream of them, are recomputed today. Strata that read a well-founded group but don't depend on its undefined facts could stay incremental.
5. **More lattices**: S–M per lattice. A `: union` (set) column and a bounded `: or` for booleans would cover more of Flix and Datafun's examples. Probability through recursion stays out, since it is not a lattice.
6. **Choice as an effect, for search**: L. A `choose` effect handled by a test or planning block, enumerating models. It closes group 1 without changing what a tick means.

Groups 2 (value invention) and 3 (non-monotone recursion) are better left out: each would cost Floor its promise that every program's tick terminates with one answer.
