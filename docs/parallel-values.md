# Parallel values: three approaches compared

Stage 3a of the [relation roadmap](relation-roadmap.md#3a-parallel-values-in-pure-expressions). **Status: research, with experimental prototypes. No language change.** The prototypes are in [experiments/](../experiments/README.md), and every claim marked *tested* below is a check in [the alternatives tests](../tests/alternatives.test.ts).

The question: can the alternatives a relation finds (`square(x, 16)` gives `-4` and `4`) be carried through ordinary expressions, beyond the query that produced them, without a separate programming model for "parallel values"?

The short answer: **yes, and the model that makes it work is the relational one Floor already has.** An expression with alternatives behaves as a relation whose rows are assignments of the choices it depends on. What is new in carrying it through expressions is not the meaning but *where the relation may go*: out of a query, into a function's result, into a stored value. That second part is first-class relations ([question 7](first-class.md)), not a new kind of number.

## The same example, three ways

```text
let x where square(x, 16)
let y = abs(x)
let z = x + 1
```

This is design notation, not valid Floor.

| | 1. Queries (today) | 2. Scoped bindings lowered into a query | 3. Alternative-valued expressions |
|---|---|---|---|
| Written as | `relation paired(x, y, z) if square(x, 16), y = abs(x), z = x + 1` | the notation above, lowered to that rule ([scoped.ts](../experiments/scoped.ts)) | `x`, `y`, `z` are values, each a relation over the choice `x` made ([alternatives.ts](../experiments/alternatives.ts)) |
| Identity of a choice | the variable `x` within one rule | the `let` that introduced it | a choice id carried by every value derived from it |
| Can it leave the scope? | only as rows of a named relation | only through `observe`, which is a relation | yes: returned, passed, kept |
| New concepts | none | one notation | a kind of value, a scope of constraints, rules for effects |

## What each behaviour needs, and who has it

Every row is tested in all the approaches that can express it.

| Behaviour | 1 | 2 | 3 | Notes |
|---|---|---|---|---|
| A choice used twice is one choice: `x - x` is `0` | yes | yes | yes | In 3, combining expressions joins their rows on shared choice ids. |
| `let y = x` keeps the choice | yes | yes | yes | Assigning a binding passes its identity, not a copy. |
| Two introductions are two choices: `x - y` is `-8, 0, 8` | yes | yes | yes | |
| A function called twice makes two choices | relation used twice | relation used twice | yes | Curry's call-time choice, per call, not per definition. |
| A deterministic function keeps the choice: `abs(x) - x` is `0, 8`, never `-8` | yes | yes | yes | |
| Observing `y` alone gives `4`, and `x`, `z` stay available | yes | yes | yes | Projection happens at observation only. |
| A constraint narrows every expression sharing its choice | yes | yes | yes | `where x > 0` leaves `(4, 4, 5)`. |
| Removing a constraint brings alternatives back | at a later tick | at a later tick | yes | In 1 and 2 the constraint is data (`not excluded(x)`); the earlier tick keeps its answer. |
| Comparison as a value (`x > 0` is `false, true`) vs as a constraint (`x` is `4`) | yes | yes | yes | Two different positions, not two meanings of `>`. |
| Zero, one and two answers (`square(x, -1)`, `(x, 0)`, `(x, 16)`) | yes | yes | yes | |
| No answers is not the value `None` | yes | yes | yes | |
| An error in one alternative doesn't hide the others | **no** | **no** | yes | Today one failing binding fails the rule's evaluation for that tick. See [findings](#findings-that-affect-floor-today). |
| A query no strategy supports is reported, not answered with nothing | yes, at compile time | yes | yes, as `unsupported` | |
| Undefined truth stays apart from false | yes | yes | yes | The well-founded semantics already does this. |
| A search cut off by a budget says so | n/a | n/a | yes, as `incomplete` | A witness found is not "no others". |
| A conditional evaluates only the branch taken | n/a | n/a | yes | Joined eagerly, an empty `else` would empty the result. |
| Effects need one value | `when` iterates explicitly | collect first | refused with a reason | Never pick one alternative, never repeat an effect implicitly. |
| Ordinary values, functions and lists unchanged | yes | yes | yes | A known value is a relation with one row and no choices. |
| A constraint narrows a large domain before listing it | planner | planner | yes, for spans | `x` in `[0, 1000000]` with `x > 999995` visits 5 rows. |
| A reused choice costs one row per assignment, not a product | yes | yes | yes | 3 asks each expression for rows given the choices already made. |

A random test builds 25 scopes from roots and arithmetic and checks that approach 2, run by Floor, gives exactly the assignments approach 3 computes.

## The finding: an alternative-valued expression is a relation

The prototype for approach 3 needed no idea that Floor's relations don't already have:

| Parallel values | Relations |
|---|---|
| an expression with alternatives | a relation with one column per choice it depends on, plus its value |
| an ordinary value | a relation with one row and no choice columns |
| a deterministic function applied to it | the same function applied per row |
| combining two expressions | a natural join on the choices they share |
| a constraint | a selection on assignments, not on values |
| observing | a projection, done last |
| a fresh choice | a new column |
| reusing a choice | reusing a column |

So approach 3 is approach 2 with two differences: the choice columns are hidden, and the relation may outlive the scope that made it. This is why the [unifying goal](relation-roadmap.md#the-unifying-goal) looks reachable: ordinary, possible and constrained values are the same structure with different numbers of rows and columns, and weights and probabilities add a column to the same rows (stage 5's [weighted version of experiment D](relation-roadmap.md#5-evidence-and-aggregation)).

## Where approach 3 adds expressiveness, and what it costs

Approach 3 is worth more than approach 2 only where alternatives cross a boundary a query can't:

1. **Returned from a function.** `fn root(n) = let r where square(r, n) in r`. Today this is a relation `root(n, r)`, and the caller writes `root(16, r)` as a premise. In approach 3 the caller writes `root(16) + 1`.
2. **Passed to a higher-order function.** `xs.map(root)` where each element has alternatives.
3. **Stored.** In actor state, a fact or a message. This needs a relation to be a value that lives across ticks, which is question 7. The stored thing must say whether it is the live relationship or its rows at one tick.

Each of those costs something Floor would have to decide:

- **Identity across copies.** A choice id must survive assignment, function calls, storage and serialization, and must not be duplicated when an expression is inlined. Replay needs ids that are deterministic.
- **Equality.** Two alternative-valued expressions with the same rows: equal, or only if they share choices? Set semantics of relations needs an answer before such values can be stored in a row.
- **Effects.** A value with several alternatives can't be sent, written or emitted. The prototype refuses with a reason (`2 alternatives: collect, reduce or iterate over them explicitly`). The language would need the same check at compile time where it can, and at run time where it can't.
- **Laziness and budgets.** Endless domains need a budget, and a cut-off search must say `incomplete`. Floor's queries today are either planned completely or refused; a budget is a new kind of outcome.
- **Reactive updates.** An alternative-valued value that depends on relations must be re-evaluated when they change, or it is a frozen snapshot. That is the live-versus-frozen question of stage 1 again.

## Interactions

| With | Approach 2 | Approach 3 |
|---|---|---|
| Function calls | only deterministic functions inside the scope; a function that introduces a choice is a relation | per call: each call is a fresh choice; each use of its result is that one choice |
| Conditionals | `if` per binding, as today | per assignment, branch-local: only the taken branch's choices join |
| Assignment | `let y = x` is the same binding | the same value, with the same choice ids |
| Constraints | premises of the rule | a scope's selections on assignments; dropping one restores what only it excluded |
| Recursion | rules, with Floor's termination rules | recursion per assignment terminates as the function does; a recursive *choice* needs a budget |
| Reactive updates | the scope is a rule: incremental, as any rule | not designed; needs live relation values |
| Historical snapshots | queries at a tick, as any rule | not designed; a stored value would have to name its tick |
| Laziness | the planner | rows made on demand, given the choices already made; spans narrowed symbolically |

## Findings that affect Floor today

1. **An error in one binding loses every binding of that rule for the tick.** *(Settled since: it rejects the tick and names the row. See [decision 8](relation-roadmap.md#8-a-calculation-that-fails).)* `let q = 1 / (x - 4)` lowered into a rule gives no rows at all: the `x = -4` row is lost with the failing `x = 4` row, and the tick records `Division by zero`. Approach 3 keeps the good branch and reports the bad one with its assignment. This applies to any rule, not only to parallel values, so it is listed as an [open question](relation-roadmap.md#open-questions).
2. **Spans make symbolic narrowing cheap.** A choice drawn from integer spans can be narrowed by a constraint like `x > c` before listing, using the same interval operations as the library's `span_*` definitions. A constraint written as an opaque function can only filter what was listed, and runs out of budget. This is the smallest case of stage 6's propagation.
3. **A conditional must be branch-local.** Evaluating both branches and joining them is wrong when the untaken branch has no answers.
4. **Effects already iterate explicitly.** `when root(x) { emit … }` emits once per answer, because a reaction is a loop over its query's solutions. A scoped notation shouldn't change that, and a value with alternatives must not trigger an effect by itself.

## Related work

- **Curry** ([curry-lang.org](https://www.curry-lang.org/)): call-time choice. A variable bound to a nondeterministic expression denotes one value in all its uses. Matches the "same binding, same choice" behaviour, per call.
- **The Verse calculus** (Augustsson et al., 2023): choice, failure and `one`/`all` as the explicit ways out of a choice. Matches "effects need one value, or an explicit collection".
- **Icon** generators and McCarthy's `amb` (1963): alternatives produced lazily on demand, and backtracking. Matches the lazy rows and the budget.
- **Wadler, *How to replace failure by a list of successes*** (1985) and the list monad: an expression with alternatives as the list of its values. That loses the shared-choice identity unless the choices are kept, which is the point of rows over choices.
- **CLP(FD)** ([SWI-Prolog](https://www.swi-prolog.org/pldoc/man?section=clpfd)) and **MiniZinc**: domains narrowed by constraints before labelling (enumeration). Matches the span narrowing, and is stage 6.
- **Provenance semirings** (Green, Karvounarakis and Tannen, 2007): a row annotated with how it was derived. Choice ids are provenance of a simple kind, and weights are a semiring annotation (stage 5).
- **ProbLog** and **WebPPL**: probabilistic choices whose identity decides which outcomes are correlated. Two draws are independent only if they are two choices, as `x - y` here.

## Recommendation

1. **Adopt the semantics now, as the reference:** an expression with alternatives means the relation of its compatible assignments; identity is the binding; projection happens at observation. Stages 4, 5, 5b and 6 should keep their world, assignment and evidence ids by the same rule. This needs no syntax.
2. **Approach 2 is cheap, and its value is outside rules.** Inside a rule body `let x where q` is just the premise `q`, so the notation only pays for itself in expression positions: the console, `show`, function bodies and tests. It needs a decision on where it may appear ([open question](relation-roadmap.md#open-questions)).
3. **Defer approach 3** until first-class relations are designed. Alternatives that leave a scope *are* relation-valued values; building them twice, once as "parallel numbers" and once as relations, would be two models for one thing.
4. *(Done.)* **Fix or document the per-binding error behaviour** (finding 1) independently: it affects evidence and weights wherever one hypothesis's arithmetic can fail.
