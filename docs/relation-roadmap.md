# How far can Floor's relations go?

Research report and implementation plan. Baseline: `c7b4362`. The findings and runnable examples below describe that revision. The seven stages are proposals, not a language specification or a commitment to add seven features.

**Start by making one relational definition reusable across several named relations.** Floor already knows how to check a mathematical law, compute a closure, and compare small possible worlds. What it cannot do directly is accept an arbitrary table as an argument to a rule. Resolve that first, before adding a solver or a keyword for each law.

The first deliverable should be a single definition of transitive closure used on two different graphs. It must produce the same answers, explanations and reactive updates as two handwritten definitions. If compile-time substitution suffices, stop there rather than adding runtime predicate dispatch.

## Findings

The [relation catalog](../src/lang/semantics/relations.ts) puts tables and computed graphs behind a common description. The host can use `rt.select(name, pattern, tick?)` for both. That does **not** make every relation an enumerable collection, a callable function, or a value in Floor. Those are different capabilities.

| Question | What worked on the baseline | Boundary |
|---|---|---|
| Can a function take a predicate? | A Boolean function or a lambda such as `(x, y) => buddy(x, y)` can test supplied arguments. | Passing the table `buddy` itself as a value fails. A membership test does not enumerate unknown arguments. |
| Can a rule take a relation? | A common `edge(r, x, y)` table lets rules vary `r` as data. | In `relation find(r, x, y) if r(x, y)`, the checker treats `r` as a fixed relation name, not a parameter. |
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

## Implementation roadmap

Keep one committed snapshot. Reading, checking a property, deriving a view or exploring a hypothetical model must not confer write authority. A real change still requires an authorized transition. Keep effect declarations, private state, rollback, historical queries, explanations and the host boundary intact. In particular, **undefined**, **no solutions**, **unsupported query** and **search incomplete** are different outcomes.

The order below is a sequence of experiments. Stages 1 to 3 form the first useful release. Stage 4 needs finite domains; stages 5 and 6 can then proceed independently. Stage 7 is conditional on measurements. References are attached to the decisions they inform; they are not proposed dependencies.

### 1. Relation references

**Goal:** Write one rule against a relation parameter and reuse it without tags or copied rows. Start with named, read-only parameters resolved at compile time. This is a step toward first-class relations, not yet arbitrary values that can be stored, returned or chosen at runtime.

**Before coding:** Compare [Souffle component expansion](https://souffle-lang.github.io/components) with [Flix first-class constraints](https://doc.flix.dev/fixpoints.html) and [Floor's higher-order design notes](foundations.md). Identify a real case that needs dynamic selection rather than specialization. Decide whether a reference means a live definition evaluated at the caller's tick or frozen rows from a particular tick. Start with the former; require an explicit operation for the latter.

**Prototype:** Describe arity, column types, keys, supported binding patterns and read effects. Specialize a generic definition to concrete names before dependency analysis. Reuse [checking](../src/lang/semantics/checker.ts), [effects](../src/lang/semantics/effects.ts) and [query planning](../src/lang/semantics/interp.ts). Keep source locations for diagnostics. Do not permit writes through references, hidden access to private fields or string-based dispatch.

**Pass when:** The same definition works over stored and derived edges, with no cross-talk between instances. An actor field reads the requested tick. A computed predicate works when supplied enough inputs; unsupported scans, arity mismatches, incompatible columns and hidden effects fail clearly. Updates and deletions invalidate exactly the relevant results. Compare with handwritten rules, including an indirect dependency cycle.

### 2. Relational algebra

**Goal:** Make reusable properties and transformations a library. Start with inverse, composition, union, intersection, difference, inclusion, transitivity witnesses and transitive closure. Keep reflexive closure and complement for stage 3.

**Before coding:** Review [Alloy's relational operators](https://alloy.readthedocs.io/en/latest/language/sets-and-relations.html). Fix join direction and type compatibility, set versus duplicate semantics, and the treatment of undefined input. Do not copy Alloy's bracket syntax over Floor's keyed lookup.

**Prototype and tests:** Expand into ordinary rules wherever possible. Compare every generated graph from experiment B against independent graph traversal. Check `inverse(inverse(R)) = R`, composition associativity on compatible relations, `R` contained in its closure, and closure idempotence. Include self-loops, cycles, disconnected nodes and deletion of one of two supporting paths.

**Pass when:** Generic and handwritten forms agree on rows, undefined facts and watch deltas. A `why` explanation identifies the original edges. A missing direct edge yields a witness without altering either actor. Introduce primitive operators only if ordinary rules cannot preserve semantics or measurements justify them.

### 3. Explicit domains

**Goal:** Give reflexivity, identity, totality and complement a precise universe. A type describes admissible values; it need not provide a way to enumerate them.

**Before coding:** Compare [Alloy's bounded scopes](https://alloy.readthedocs.io/en/latest/language/commands.html) with Floor's range restrictions. Decide whether out-of-domain rows are rejected or explicitly restricted. Define complement relative to a specified product of domains, not all possible values.

**Prototype and tests:** Pass unary relations as domains before adding domain syntax. Repeat the census for sizes 0 to 3. Add an isolated character, then spawn another actor, checking that identity and reflexivity change even if no edges change. Verify old snapshots and rejected spawns. Test that an unbounded numeric type alone cannot drive enumeration.

**Pass when:** All census counts match and a missing self-edge identifies the affected individual. For two-valued finite inputs, complement twice returns the original relation within scope. Unknown membership must not silently become false.

### 4. Hypothetical worlds

**Goal:** Explore several explanations or plans without running several live timelines. Begin with explicit world IDs, proposed facts, violations, valid worlds and queries for possible and necessary conclusions.

**Before coding:** Compare [Alloy model finding](https://alloy.readthedocs.io/en/latest/language/commands.html), [clingo's grounding and solving](https://potassco.org/clingo/) and [Floor's temporal tests](../src/lang/semantics/testing.ts). Choose the question first: satisfying assignments, stable models and replay without a scene are different operations. For stable models, study Gelfond and Lifschitz, *The Stable Model Semantics for Logic Programming* (1988), before generalizing experiment C.

**Prototype and tests:** Use experiment C and the two-color path; add a triangle with no valid two-coloring, a unique solution, and a positive cycle with no supporting fact. In [The Lighthouse](../examples/05-story.floor), compare who could learn the secret with and without Ben's visit. Compare with the existing named-scene replay, without replacing it.

**Pass when:** Candidates cannot leak facts across worlds or touch live actor IDs, queues, effects, history or watches. Only an explicitly selected action sent as a normal message can change the live world. Exhaustion, no models and a budget cutoff have distinct reports. Never claim necessity from a partial search.

### 5. Evidence and aggregation

**Goal:** Separate how evidence combines along a derivation from how competing derivations combine. Keep confidence decay as a normal function. Start with existing operations, not a probability keyword.

| Interpretation | Along one path | Across alternative paths |
|---|---|---|
| Reachability | AND | OR |
| Shortest distance | Add | Minimum |
| Strongest weakest link | Minimum | Maximum |
| Best path under independent edge probabilities | Multiply | Maximum |

**Before coding:** Study [Scallop's reasoning modes](https://www.scallop-lang.org/), [Flix fixpoints](https://doc.flix.dev/fixpoints.html) and Green, Karvounarakis and Tannen, *Provenance Semirings* (2007). Decide whether the unit is a distinct row, derivation or source event. Separate aggregation on completed results from aggregation inside recursion. For recursion, specify monotonicity, duplicate handling, termination and retraction behavior before accepting user-defined operators.

**Prototype and tests:** Start with [existing lattice and probability examples](../examples/08-logics.floor). For two independent causes of probability `0.5`, the union is `0.75`; two retellings of the same cause still give `0.5`. The maximum is a best path, not the probability of any path. Track source identity in the test data. Duplicate a report, retract the strongest one, reverse input order and add a cycle.

**Pass when:** Each interpretation agrees with a hand calculation or small enumerated worlds, incremental updates match full recomputation, and unsupported recursive sums are rejected. Keep the story's current confidence heuristic labeled as such. Do not infer independence from distinct tellers.

### 6. Constraint propagation

**Goal:** Reduce candidate generation without changing the solution set. Start with finite integer domains, equalities and bounds. Treat general simultaneous equations and continuous models as separate research problems.

**Before coding:** Compare [MiniZinc](https://www.minizinc.org/), [CLP(FD)](https://www.swi-prolog.org/pldoc/man?section=clpfd) and [Modelica's acausal equations](https://modelica.org/). Distinguish narrowing a domain, eliminating an unknown algebraically and searching remaining assignments. Decide how integer restrictions interact with Floor's floating-point numbers, division and rounding.

**Prototype and tests:** Extend the [equation solver](../src/lang/semantics/solve.ts) only after recording the current candidate counts. Narrow supported finite domains until stable, branch on remaining choices, then check answers forwards. Compare with exhaustive search on small random systems, the `(6, 4)` example, five queens (10 solutions), tied optima, inconsistent bounds and unconstrained variables.

**Pass when:** No valid answers are lost, no invalid ones added, all optimal ties survive and premise order does not change results. Demonstrate fewer explored candidates on representative workloads. Do not promise that propagation alone will solve an unbounded simultaneous system.

### 7. Optional solver integration

**Goal:** Use specialized search only where earlier benchmarks show a need. Keep the language embeddable and the default runtime independent of external solvers.

**Before coding:** Compare one representative task per backend: MiniZinc for discrete optimization, clingo for stable models, [Z3](https://microsoft.github.io/z3guide/) for symbolic constraints. Check licensing, browser/Wasm availability, binary size, startup, cancellation, numerical semantics and deterministic replay. Select one backend only if there is a concrete workload and deployment target.

**Prototype and tests:** Follow the [embedding contract](embedding.md). A host receives a bounded problem and snapshot ID, returns data plus a completion status, and records the result for replay. Revalidate returned candidates before acting. A feasible result is not proof of optimality or completeness. Test missing backend, timeout, cancellation, stale snapshot, malformed result, contradictory answers and varied enumeration order.

**Pass when:** Small complete results match the independent reference, incomplete results are labeled, replay needs no solver, and a host without the integration still runs ordinary Floor programs. Never let solver latency block a normal tick or a solver write actor state directly.

## Verification and handoff

1. **Capture the baseline first.** Turn experiments A to C into regression fixtures before changing the language. Keep negative tests for unsupported cases. Compare actual rows, not just counts. For the census, independently iterate integer masks and check the mathematical definitions directly, without Floor's planner.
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
