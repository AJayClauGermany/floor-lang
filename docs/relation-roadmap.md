# How far can Floor's relations go?

Research report and implementation plan. Original baseline: `c7b4362`. Experiment E and the weighted root calculations were verified on `04ea12e`. Stages 1 to 3 are implemented on top of `ad960b8`; see [Progress](#progress), and [the hands-on guide](relations-guide.md) to try them. The remaining stages are parked until the [open questions](#open-questions-for-later-review) are reviewed; they are proposals, not a language specification.

**Start by making one relational definition reusable across several named relations.** Floor already knows how to check a mathematical law, compute a closure, and compare small possible worlds. What it cannot do directly is accept an arbitrary table as an argument to a rule. Resolve that first, before adding a solver or a keyword for each law.

The first deliverable should be a single definition of transitive closure used on two different graphs. It must produce the same answers, explanations and reactive updates as two handwritten definitions. If compile-time substitution suffices, stop there rather than adding runtime predicate dispatch.

## Progress

Stages 1 to 3, the first useful release, are implemented, with a [hands-on guide](relations-guide.md) whose programs run in `npm test`. Everything else is **parked**: closed for this round, to be reopened after the release has been tried and the [open questions](#open-questions-for-later-review) answered. Stages 4 to 5a keep their regression baselines in today's Floor, so the eventual mechanism has answers to match. Everything below runs in `npm test`.

| Step | State | Where |
|---|---|---|
| Verification 1: experiments A to E as fixtures | **Done.** The tests read the `floor` blocks of this document, and compare every result with an independent calculation in JavaScript (bit-mask census, brute-force reduct, root enumeration, Bayes' rule per tick). | [roadmap tests](../tests/roadmap.test.ts) |
| 1. Relation references | **Done**, as compile-time specialization. | [generics.ts](../src/lang/semantics/generics.ts), [generic tests](../tests/generics.test.ts) |
| Verification 2: one vertical slice, measured | **Done** (below). | |
| 2. Relational algebra | **Done**, as a library of definitions written in Floor; no new primitive operators. | [library.ts](../src/lang/library.ts), [library tests](../tests/library.test.ts) |
| 3. Explicit domains | **Done** for domains given as relations or as Boolean tests. Interval arithmetic on integer domains is **parked** (question 4). | [library tests](../tests/library.test.ts) |
| 3a. Parallel values | **Parked**: it needs a notation decision (question 6). | |
| 4. Hypothetical worlds | **Parked**, with baselines: two-colouring of a path, a triangle with none, a unique solution, an unsupported positive loop, and one `possibly`/`necessarily` definition shared with experiment C. | [roadmap tests](../tests/roadmap.test.ts) |
| 5, 5a. Evidence, Bayesian refinement | **Parked**, with baselines: independent causes by source, assignment identity until summing, the weighted roots at `1:1` and `1:9`, a second report giving `16/17`, retraction, and a check for missing likelihoods. | [roadmap tests](../tests/roadmap.test.ts) |
| 5b, 6, 7 | **Parked**, not started. | |

### What stage 1 became

The definition needs no new syntax. A head column is a **relation parameter** when its rule's body uses it as a relation and no rule for that relation uses it as a value:

```floor
relation reach(edge, x, y) if edge(x, y)
relation reach(edge, x, z) if reach(edge, x, y), edge(y, z)
rule trusted(a, b) if reach(trusts, a, b)
relation route = reach(road)
```

That program failed before ("'edge' is never bound"), so no program that ran changes meaning. Each use becomes an ordinary relation, `reach[trusts]`, with its own rules, before aliases, temporal operators and formulas are compiled. The engine, the checker's later passes, types, effects, explanations and the host contract never see a parameter. The only new syntax is the alias form that names an instance, `relation route = reach(road)`, and the sigil profiles, which leave relation names unmarked.

Answers to the questions stage 1 asked before coding:

- **Specialization or dispatch?** Specialization. Soufflé's components take types and component names and connect through enclosing scope, then flatten by prefixing names; Flix's first-class constraint sets fix predicate names and abstract over the rest with row types. Neither takes a relation as a rule's argument. HiLog's reading does, with first-order meaning, and no case in this report needs a relation chosen at run time.
- **Live definition or frozen rows?** Live: an instance is a relation like any other, so it is read at whatever tick the query asks for. An actor field passed as `Person.likes` reads that tick's field. Frozen rows would need an explicit operation, and nothing here needed one.
- **What can be passed?** A table, a derived relation, an alias, an actor class, a public field, a computed relation (listed only when given its inputs), a Boolean function (tested, never listed), another definition given its relations (`reach(inverse(trusts), …)`), or the caller's own parameter. Not a query variable, a string, a type such as `Number`, or a private field.
- **What fails, and how?** Each is a compile error with a location, tested: unknown relation, a value chosen by a query, a relation of another arity, a function that can't be listed (`… (in reach(sq), used on line 4)`), a fact or write into a definition, a lookup by key, a parameter used as a value in another rule, a private field, an alias without its relations, incompatible column types, and expansion that never ends (depth 8).

**Measured** (a 150-edge chain for each of two graphs, closure of both, six delete-and-insert ticks; Node 22, median of three runs):

| Form | Rules | Compile | Run | Derivations at tick 0 | Derivations per edit tick |
|---|---:|---:|---:|---:|---|
| Generic, two uses | 6 | 3.0 ms | 195 ms | 45,300 | 1,460 to 2,820 |
| Written out by hand | 6 | 2.4 ms | 169 ms | 45,300 | identical |
| Tagged `edge(r, x, y)` (experiment A) | 6 | 3.1 ms | 280 ms | 45,600 | one more per tick |

The generic form does exactly the handwritten work; run times differ by noise. The tagged encoding copies every edge into `edge` and joins on the tag. Expansion costs about 0.6 ms of compile time here, and nothing for a program that uses no definition (it returns the program unchanged). A random test drives 25 programs with ten definitions (closure, mutual recursion, well-founded `win`, aggregates, `forall`, `prev`) over stored, derived and self-dependent relations: rows and undefined facts match the handwritten program at every tick, incremental evaluation matches evaluation from scratch, and watch deltas are the same.

### What stages 2 and 3 became

The library is ordinary Floor: [library.ts](../src/lang/library.ts) holds 32 definitions in 37 rules, which a program uses without declaring them. Only the definitions a program names, and what they use, are expanded, and a program's own definition of a name wins. Each property is paired with its counterexamples (`transitive(r)` and `transitivity_gap(r, x, y, z)`), as this report recommended. Experiment A rewritten with it:

```text
relation same = identity(person)
rule t() if transitive(trusts)            // no: transitivity_gap(trusts, "Ana", "Ben", "Cara")
rule s() if reflexive(same, person)       // yes
rule e() if subset(empty, trusts)         // yes, with relation empty(x, y) declared and empty
```

Tests: every definition against a direct calculation on 60 random pairs of relations with random domains; twelve laws on 30 more (inverse twice, associativity of composition, `inverse(compose(r, s)) = compose(inverse(s), inverse(r))`, closure idempotent and transitive, complement twice within the domain, and more); every relation over 0 to 2 elements, giving the census counts, and 40 sampled over 3; deletion of one of two supporting paths with watch deltas; undefined input passed through exactly as handwritten rules pass it; a missing edge between actors found without changing them.

Domains are unary relations or Boolean tests. Spawning an actor with no edges makes `reflexive(knows, Person)` false and grows `identity(Person)`; a spawn rolled back by `never` changes neither; old ticks keep their answers. `restrict(r, allowed, x, y)` with `allowed(x) => x >= 0 and x <= 1000000 and x != 3 and x != 5` tests membership without listing a million values, and `reflexive(r, allowed)` is refused because it would have to list them. `Number` is refused as a domain: a type is not an enumeration. If membership is undefined (well-founded), `complement` and `reflexive` are undefined, not false.

### Findings from the baselines

- **A comprehension keeps distinct bindings of its named variables, not distinct rows.** `[1 - p for cause(_, p)]` over two independent causes of `0.5` has one element, so noisy-or gives `0.5`, not `0.75`. The same applies to `sum([w for weight(_, w)])`: two hypotheses of equal weight count once. This is exactly the early projection the weighted-projection paragraph of stage 2 warns about, but the language makes it look harmless. Writing the source or hypothesis as a named variable fixes it, and the fixtures pin both forms.
- **A weight relation must have one row per hypothesis.** `same(d, w)` with rows `(0, 1)` and `(0, 9)` normalizes into two posteriors for `d = 0`. A user-written definition can check this with the library: `relation ungrouped(weight, h) if functional_gap(weight, h, _, _)`.
- **One definition of possible and necessary serves every world set.** `necessarily(valid, holds, a)`, guarded by `possibly`, gives the same answer for experiment C's stable models as its hand-written `certain`, and nothing for a triangle with no colouring.

## Open questions for later review

These are the points where I chose a default to keep going, or stopped. Each changes what programs mean or how they read, so each is yours to decide. The release works with the defaults below; [the guide](relations-guide.md#what-to-look-for-while-trying-it) says what to look for while trying it. Nothing parked starts until these are answered.

1. **Should relation parameters be marked?**
   - *Default now:* they are inferred. A column becomes a parameter because of how the body uses it, so a definition stays an ordinary rule.
   - *Cost:* a reader can't tell `reach(edge, x, y)`'s first column from a value column without reading the body.
   - *Alternatives:* a type annotation (`edge: Relation`), or a sigil (`&edge`, as the explicit profile marks functions).
2. **How should a use be named, and what may the host do with it?**
   - *Default now:* the internal name is `reach[trusts]`. It is shown as `reach(trusts, …)` everywhere a person reads it: Why, State, Dataflow, `--types` and test reports. The host selects it as `rt.select("reach[trusts]", …)`.
   - *Limit:* the host can't create a use the program doesn't have.
   - *Open:* should `select` accept the written form, and should the host ever make new uses?
3. **Should the library be implicit?**
   - *Default now:* it is always available with no import, and the program's own names shadow it silently.
   - *Cost:* names such as `closure`, `union`, `subset` and `total` may clash with what learners expect to define themselves.
   - *Alternatives:* an explicit `use relations`, a prefix, or a warning when a program shadows a library name.
   - *Also open:* library rules report the line that used them, since they have no line in the user's file. Is that the right place for their explanations and errors?
4. **Should a definition have one arity?**
   - *Default now:* yes. `union` is for binary relations only.
   - *Open:* unary set operations (union, intersection and difference of domains, and stage 3's interval work on integer domains) need separate names, or definitions generic over the number of columns.
5. **Should comprehensions count rows or bindings?**
   - *Default now:* one element per distinct binding of the named variables. So `[p for cause(_, p)]` merges equal `p`, and noisy-or over two causes of `0.5` gives `0.5`, not `0.75`.
   - *Alternative:* bag semantics, as SQL's `SELECT p`, which would remove the pitfall.
   - *Cost:* it would change existing aggregates. `len([y for edge(x, y)])` counts distinct `y` today.
6. **What notation should stage 3a use?**
   - `let x where square(x, 16)` needs a decision first: are alternatives a new expression form, or a shorter way to write a query?
7. **Should relations ever be values?**
   - *Default now:* everything is resolved at compile time.
   - *Open:* storing a relation in a fact, returning one from a function, or choosing one by a query needs first-class relations (Datafun, Flix), with incremental maintenance of each. No experiment here needs it yet.

## Findings

The [relation catalog](../src/lang/semantics/relations.ts) puts tables and computed graphs behind a common description. The host can use `rt.select(name, pattern, tick?)` for both. That does **not** make every relation an enumerable collection, a callable function, or a value in Floor. Those are different capabilities.

| Question | What worked on the baseline | Boundary |
|---|---|---|
| Can a function take a predicate? | A Boolean function or a lambda such as `(x, y) => buddy(x, y)` can test supplied arguments. | Passing the table `buddy` itself as a value fails. A membership test does not enumerate unknown arguments. |
| Can a rule take a relation? | A common `edge(r, x, y)` table lets rules vary `r` as data. **Now:** `relation find(r, x, y) if r(x, y)` takes a relation, specialized for each use ([progress](#what-stage-1-became)). | On the baseline, the checker treated `r` as a fixed relation name, not a parameter. A relation still can't be chosen at run time. |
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

relation gap(r, x, y, z) if edge(r, x, y), edge(r, y, z), not edge(r, x, z)
relation transitive(r) if kind(r), not gap(r, _, _, _)
relation reflexive(r) if kind(r), forall person(x) { edge(r, x, x) }
relation subset(r, s) if kind(r), kind(s), forall edge(r, x, y) { edge(s, x, y) }

relation reach(r, x, y) if edge(r, x, y)
relation reach(r, x, z) if reach(r, x, y), edge(r, y, z)
watch gap(r, x, y, z)
watch reach("trust", x, y)
```

Only identity is reflexive. Identity and the empty relation are transitive. Empty is a subset of all three. `reach` adds the missing Ana-to-Cara pair; it does not add Dov-to-Dov. A reflexive closure would need the domain as well. The price of this encoding is an adapter per source, a common row shape and an explicit list of relation IDs. A string here is data, not permission to query a table by name.

### Experiment B: a finite model finder

Give each potential ordered pair one bit. A bit vector is now a complete candidate relation, so ordinary rules can classify **all** relations over a small labeled domain. Change the single `size` fact to repeat the experiment. Use only sizes 0 through 3 for this fixture.

```floor
fact size(3)
rule node(i) if size(n), i in range(0, n)
rule bits(0, []) if size(_)
rule bits(i + 1, xs ++ [b]) if bits(i, xs), size(n), i < n * n, b in [0, 1]
relation candidate(r) if size(n), bits(n * n, r)
relation edge(r, x, y) if candidate(r), size(n), node(x), node(y), nth(r, n * x + y) = Some(1)

relation gap(r, x, y, z) if edge(r, x, y), edge(r, y, z), not edge(r, x, z)
relation transitive(r) if candidate(r), not gap(r, _, _, _)
relation reflexive(r) if candidate(r), forall node(x) { edge(r, x, x) }
relation preorder(r) if transitive(r), reflexive(r)
relation mutual(r) if edge(r, x, y), edge(r, y, x), x != y
relation partial_order(r) if preorder(r), not mutual(r)
watch partial_order(r)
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
relation mismatch(w) if assumed(w, a), not proven(w, a)
relation mismatch(w) if proven(w, a), not assumed(w, a)
relation stable(w) if candidate(w), not mismatch(w)
relation possible(a) if stable(w), proven(w, a)
relation certain(a) if possible(a), forall stable(w) { proven(w, a) }
watch stable(w)
watch certain(a)
```

Expect `[0, 1, 1]` and `[1, 0, 1]`, with only `colored` certain. The `possible` guard avoids reporting every claim as certain when there are no worlds. Report unsatisfiability separately. As a second probe, filtering eight two-color assignments on a three-node path left `[0, 1, 0]` and `[1, 0, 1]`. That is ordinary constraint satisfaction; it needs no stable-model semantics.

### Experiment D: one unknown, several possible values

Can a number retain both solutions of an equation without the programmer building a list? Floor already does this **inside a query**. Here “parallel” means alternatives in the same snapshot, not concurrent execution. `sqrt(16)` still returns the principal root `4`; asking which numbers square to `16` is a different question.

```floor
relation square(x) => x * x
relation root(x) if square(x, 16)
relation positive(x) if root(x), x > 0
relation paired(x, y) if root(x), y = abs(x)
relation magnitude(y) if paired(_, y)
relation shared(d) if root(x), d = x - x
relation independent(d) if root(x), root(y), d = x - y
relation allowed(x) if x in range(0, 8), x != 3, x != 5
watch paired(x, y)
watch magnitude(y)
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
  on observe(event) { insert seen(self, event) }
  on withdraw(event) { delete seen(self, event) }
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
rule weight(a, place, p * product([q for seen(a, e), likelihood(a, e, place, q)])) if
  Observer(a), prior(place, p)
rule total(a, sum([w for weight(a, place, w)])) if Observer(a)
rule belief(a, place, w / z) if weight(a, place, w), total(a, z), z > 0, w > 0
relation conflict(a) if total(a, 0)

scene "Report" { for Observer(a) { a <- observe("report") } }
scene "Same report again" { @ana <- observe("report") }
scene "Lighthouse ruled out" { for Observer(a) { a <- observe("search") } }
scene "Conflicting sighting" { @ben <- observe("sighting") }
scene "Ben retracts the search" { @ben <- withdraw("search") }
watch belief(a, place, p)
watch conflict(a)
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

**Revised route:** Run experiment E now as a reference, without waiting for a general solver. Preserve assignment and evidence identity in stages 2 to 4. Use stage 5 to define how weights combine, 5a to validate actor-local updates and 5b to compare exact inference strategies. Stage 6 can develop hard-constraint pruning independently, but measure it against weighted answers before using it for inference. Stage 7 remains optional. Sampling is a separate host decision, not a prerequisite for computing beliefs.

### 1. Relation references

**Status: done** ([progress](#what-stage-1-became)).

**Goal:** Write one rule against a relation parameter and reuse it without tags or copied rows. Start with named, read-only parameters resolved at compile time. This is a step toward first-class relations, not yet arbitrary values that can be stored, returned or chosen at runtime.

**Before coding:** Compare [Souffle component expansion](https://souffle-lang.github.io/components) with [Flix first-class constraints](https://doc.flix.dev/fixpoints.html) and [Floor's higher-order design notes](foundations.md). Identify a real case that needs dynamic selection rather than specialization. Decide whether a reference means a live definition evaluated at the caller's tick or frozen rows from a particular tick. Start with the former; require an explicit operation for the latter.

**Prototype:** Describe arity, column types, keys, supported binding patterns and read effects. Specialize a generic definition to concrete names before dependency analysis. Reuse [checking](../src/lang/semantics/checker.ts), [effects](../src/lang/semantics/effects.ts) and [query planning](../src/lang/semantics/interp.ts). Keep source locations for diagnostics. Do not permit writes through references, hidden access to private fields or string-based dispatch.

**Pass when:** The same definition works over stored and derived edges, with no cross-talk between instances. An actor field reads the requested tick. A computed predicate works when supplied enough inputs; unsupported scans, arity mismatches, incompatible columns and hidden effects fail clearly. Updates and deletions invalidate exactly the relevant results. Compare with handwritten rules, including an indirect dependency cycle.

### 2. Relational algebra

**Status: done** ([progress](#what-stages-2-and-3-became)).

**Goal:** Make reusable properties and transformations a library. Start with inverse, composition, union, intersection, difference, inclusion, transitivity witnesses and transitive closure. Keep reflexive closure and complement for stage 3.

**Before coding:** Review [Alloy's relational operators](https://alloy.readthedocs.io/en/latest/language/sets-and-relations.html). Fix join direction and type compatibility, set versus duplicate semantics, and the treatment of undefined input. Do not copy Alloy's bracket syntax over Floor's keyed lookup.

**Prototype and tests:** Expand into ordinary rules wherever possible. Compare every generated graph from experiment B against independent graph traversal. Check `inverse(inverse(R)) = R`, composition associativity on compatible relations, `R` contained in its closure, and closure idempotence. Include self-loops, cycles, disconnected nodes and deletion of one of two supporting paths. Use experiment D to test projection: removing one root must remove its pair but not retract the magnitude while the other root still supports it.

**Weighted projection:** Keep ordinary set semantics. In a weighted view, retain the assignment ID until aggregation: `(-4, 4, 0.5)` and `(4, 4, 0.5)` are disjoint alternatives. Projecting both to `(4, 0.5)` too early loses half the mass. Conversely, two proofs of the same assignment must not double it. Test both cases before optimizing projection or joins.

**Pass when:** Generic and handwritten forms agree on rows, undefined facts and watch deltas. A `why` explanation identifies the original edges. A missing direct edge yields a witness without altering either actor. Introduce primitive operators only if ordinary rules cannot preserve semantics or measurements justify them.

### 3. Explicit domains

**Status: done** for relations and Boolean tests; interval arithmetic parked (question 4).

**Goal:** Give reflexivity, identity, totality and complement a precise universe. A type describes admissible values; it need not provide a way to enumerate them.

**Before coding:** Compare [Alloy's bounded scopes](https://alloy.readthedocs.io/en/latest/language/commands.html) with Floor's range restrictions. Decide whether out-of-domain rows are rejected or explicitly restricted. Define complement relative to a specified product of domains, not all possible values.

**Prototype and tests:** Pass unary relations as domains before adding domain syntax. Repeat the census for sizes 0 to 3. Add an isolated character, then spawn another actor, checking that identity and reflexivity change even if no edges change. Verify old snapshots and rejected spawns. Test that an unbounded numeric type alone cannot drive enumeration.

**Integer domains first:** Use explicit finite rows as the reference. Compare them with disjoint inclusive intervals and ranges with exclusions. Experiment D's `allowed` is `[0, 2] union {4} union [6, 7]`. Check intersection, difference, empty and singleton results, negative bounds and exclusions at both endpoints. Test a large range with two holes for membership without listing every integer. Keep the domain of admissible numbers separate from the identity of the variable drawing from it.

Distinguish the **domain** (admissible values), **support** (currently positive mass) and **distribution** (normalized weights). Zero removes a value from support, not from the domain. A uniform prior is an explicit policy over a finite, nonempty set of distinct outcomes, not a consequence of finding multiple answers. There is no uniform distribution over all integers.

**Pass when:** All census counts match and a missing self-edge identifies the affected individual. For two-valued finite inputs, complement twice returns the original relation within scope. Unknown membership must not silently become false.

### 3a. Parallel values in pure expressions

**Status: parked** until question 6 is answered.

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

### 4. Hypothetical worlds

**Status: parked.** Baselines in the [roadmap tests](../tests/roadmap.test.ts).

**Goal:** Explore several explanations or plans without running several live timelines. Begin with explicit world IDs, proposed facts, violations, valid worlds and queries for possible and necessary conclusions.

**Before coding:** Compare [Alloy model finding](https://alloy.readthedocs.io/en/latest/language/commands.html), [clingo's grounding and solving](https://potassco.org/clingo/) and [Floor's temporal tests](../src/lang/semantics/testing.ts). Choose the question first: satisfying assignments, stable models and replay without a scene are different operations. For stable models, study Gelfond and Lifschitz, *The Stable Model Semantics for Logic Programming* (1988), before generalizing experiment C.

**Prototype and tests:** Use experiment C and the two-color path; add a triangle with no valid two-coloring, a unique solution, and a positive cycle with no supporting fact. In [The Lighthouse](../examples/05-story.floor), compare who could learn the secret with and without Ben's visit. Compare with the existing named-scene replay, without replacing it.

Carry stage 3a's sharing test into worlds: the two valid path colorings give each node both colors individually, but adjacent nodes never share a color in a valid world. Join observations on the same world ID before projecting it away. A possible value is not a separate live timeline.

For weighted worlds, specify which mutually exclusive assignments carry prior mass. Finding two stable models does not make them equiprobable. Distinguish a logically possible world with zero prior weight from an invalid world. Do not normalize an incomplete enumeration and present it as the exact posterior.

**Pass when:** Candidates cannot leak facts across worlds or touch live actor IDs, queues, effects, history or watches. Only an explicitly selected action sent as a normal message can change the live world. Exhaustion, no models and a budget cutoff have distinct reports. Never claim necessity from a partial search.

### 5. Evidence and aggregation

**Status: parked.** Baselines in the [roadmap tests](../tests/roadmap.test.ts); question 5 decides how weights are collected.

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

**Status: parked.** Baselines in the [roadmap tests](../tests/roadmap.test.ts).

**Goal:** Derive beliefs from actor-owned observations, not by overwriting the world or repeatedly multiplying yesterday's posterior by the entire history. Start with finite, mutually exclusive and exhaustive hypotheses. Group by observer, subject and question, including the time the question refers to. Experiment E fixes all but the observer.

**Model:** For a hypothesis `h`, compute `w(h) = prior(h) * P(observations | h)`, `Z = sum_h w(h)` and, only for `Z > 0`, `posterior(h) = w(h) / Z`. Hard constraints contribute 0 or 1. Soft factors can favor some assignments; call the result a Bayesian posterior only when the factors represent a justified likelihood model. Multiplying individual likelihoods requires conditional independence given the hypothesis, or an explicit conditional factorization.

**Prototype in order:**

1. Reproduce experiment E using ordinary relations. Vary the prior independently of the observer's hit and false-alarm rates. Require complete, unique likelihood entries for the observed events, valid probabilities and a normalized prior. Reject missing, duplicate-conflicting, negative or non-finite inputs rather than treating them as neutral evidence.
2. Key reports by observation ID, not message delivery. A forwarded report changes nothing. A second conditionally independent report with Ana's rates raises her lighthouse belief from `4/5` to `16/17`. If reports share a source of error, model that source jointly instead of assuming independence from different IDs.
3. Retract evidence and correct a witness model. Recompute from the original factors and compare with incremental updates, including when a zero disappears. A zero prior stays zero under ordinary conditioning; revising the prior is a different operation. `Z = 0` means the evidence has no support under this model. Report it locally, not as a uniform fallback, a random choice or a global tick rejection.
4. Separate belief about a fixed event from tracking movement. For changing locations, first predict the next distribution using `P(next | previous)`, then condition on **new** evidence. Test one movement step, a tick with no observation and a delayed report about the earlier tick. Compare replay from that tick with a full recomputation. Do not reinterpret an old sighting as a fresh one or assume confidence decay is a movement model.

**Pass when:** Within a documented tolerance, valid distributions sum to one per group and are invariant under reordering evidence or multiplying all weights by a common positive constant. Removing evidence restores the earlier belief for a fixed question. A conflict for Ben never changes Ana's rows. Historical reads, rollback and watch deltas agree with recomputation. An explanation traces a posterior to its prior, event IDs, likelihoods and normalizer.

### 5b. Joint distributions and inference

**Status: parked**, not started.

**Goal:** Represent a factor as a relation from a tuple of variables to a finite nonnegative weight. Join factors on shared variables, multiply compatible factors once, sum over hidden variables and normalize the requested results. Start with explicit joint rows as the correctness reference. Keep a distinction between a Bayesian network's conditional distributions and a general factor graph's weights.

**First test:** Ben and Cara each have an independent uniform prior over harbour and lighthouse. The four assignments start at `0.25` each. A hard `together` factor leaves two, each with posterior `0.5`. Observing Ben at the harbour must then put Cara there with probability 1. Removing `together` leaves Cara at `0.5`. Separate single-person distributions cannot distinguish these cases.

**Before optimizing:** Compare [ProbLog](https://dtai.cs.kuleuven.be/problog/) on shared probabilistic facts, [WebPPL](https://webppl.org/) and [Anglican](https://probprog.github.io/anglican/) on conditioning versus sampling, and Kschischang, Frey and Loeliger, *Factor Graphs and the Sum-Product Algorithm* (2001) on local computation. Investigate weighted constraint satisfaction separately: minimizing cost or finding the most likely joint assignment is not summing over alternatives.

**Pass when:** Exact variable elimination matches enumeration for every small test graph, including shared causes, deterministic constraints, disconnected components and cycles. Compare elimination orders by peak intermediate rows and runtime. Test long chains of small likelihoods against a high-precision reference; compare rescaling and log-space summation so numerical underflow is not mistaken for impossible evidence. Defer approximate inference until an exact baseline and accuracy budget exist.

### 6. Constraint propagation

**Status: parked**, not started.

**Goal:** Reduce candidate generation without changing the solution set. Start with finite integer domains, equalities and bounds. Treat general simultaneous equations and continuous models as separate research problems.

**Before coding:** Compare [MiniZinc](https://www.minizinc.org/), [CLP(FD)](https://www.swi-prolog.org/pldoc/man?section=clpfd) and [Modelica's acausal equations](https://modelica.org/). Distinguish narrowing a domain, eliminating an unknown algebraically and searching remaining assignments. Decide how integer restrictions interact with Floor's floating-point numbers, division and rounding.

**Prototype and tests:** Extend the [equation solver](../src/lang/semantics/solve.ts) only after recording the current candidate counts. Narrow supported finite domains until stable, branch on remaining choices, then check answers forwards. Compare with exhaustive search on small random systems, the `(6, 4)` example, five queens (10 solutions), tied optima, inconsistent bounds and unconstrained variables.

Use stage 3's integer domains and stage 3a's binding semantics together. With `x` and `y` in `1..10` inclusive, `x + y = 10` admits nine pairs. Adding `x > y` leaves four; `x - y = 2` leaves only `(6, 4)`. Check the complete pairs at every step, not just each variable's bounds. Retain the equation even when neither domain can shrink further. Removing a constraint in a later snapshot must restore the corresponding possibilities.

**Weighted check:** Prune proven impossibilities, not merely unlikely assignments. Compare the surviving support, total mass `Z` and normalized answers with stage 5b's enumeration. Preserving the best solution alone is insufficient. Keep exact pruning separate from any explicitly approximate cutoff.

**Deferred research:** Separate membership, finding one witness, enumeration and proving completeness. Only after the finite tests pass, try an unbounded integer predicate and a string domain defined by regular-language intersection and difference. Compare finite automata with the [SMT-LIB strings theory](https://smt-lib.org/theories-UnicodeStrings.shtml). A pattern that tests a string does not guarantee finite enumeration. Unsupported operations and exhausted budgets must not return an empty answer as if impossibility were proved.

**Pass when:** No valid answers are lost, no invalid ones added, all optimal ties survive and premise order does not change results. Demonstrate fewer explored candidates on representative workloads. Do not promise that propagation alone will solve an unbounded simultaneous system.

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

With the repository dependencies installed and a Node version supporting the TypeScript CLI, use these existing entry points. The test commands cover the current suite; the experiments above do not become automated tests until step 1.

```bash
npm test -- tests/relations.test.ts tests/logics.test.ts tests/equations.test.ts
npm test -- tests/snapshot.test.ts tests/incremental.test.ts tests/laws.test.ts
npm run floor -- examples/05-story.floor --test
npm run bench
npm test
npm run build
```

For syntax changes, require round trips across presets and front matter. For new execution paths, compare the interpreter with WebAssembly where supported and check host behavior when compilation falls back. A passing bounded experiment establishes what Floor can express at that scope, not an unrestricted solver guarantee.
