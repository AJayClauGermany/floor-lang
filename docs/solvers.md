# Solvers and the runtime

**Stage [6b](relation-roadmap.md#6b-interchangeable-solvers): the [first experiment](#first-experiment) is done, inside the runtime. Choosing solvers from outside is still a proposal.** Floor defines the relationships a solution must satisfy and which answers a query requires. The runtime chooses how to find them. The same Floor program should work with a slow reference implementation or a collection of specialists, without naming a solver in the source.

There is no public solver selection API today.

## What works today

In [the equation solver](../src/lang/semantics/solve.ts), `Solver.whyNot` checks whether an expression can run backwards given the unknowns. `Solver.solve` generates candidate bindings, evaluates the expression forwards to reject wrong answers and removes duplicates. The [query planner](../src/lang/semantics/interp.ts) tries to bind variables from other premises before resorting to inversion.

The [checker](../src/lang/semantics/checker.ts) creates an interpreter, which constructs one solver. The [runtime](../src/lang/semantics/runtime.ts) uses that same interpreter through the compiled program. The solver therefore influences **both which queries get a plan and how they run**. Replacing only the execution step cannot rescue a query rejected during compilation.

| Query | Current behaviour | What it tells us |
|---|---|---|
| `x * x = 16` | `-4` and `4` | An inverse can have several answers. |
| `x * x * x = 8` | Planning error | The polynomial inverter stops at degree two. This is not a proof that no root exists. |
| `x in range(0, 5), x * x * x = 8` | `2` | A finite domain lets the planner use forward evaluation instead. |
| `x + y = 10, x - y = 2` | Planning error | Neither premise alone binds an unknown. A solver for the pair would need to see both. |
| `x in range(0, 11), x + y = 10, x - y = 2` | `(6, 4)` | Binding one variable makes the existing solver sufficient. |
| `x in range(0, 1001), y in range(0, 1001), x + y = 10, x - y = 2` | `(6, 4)`, after 10 candidates | With domains for both, [narrowing](../src/lang/semantics/search.ts) uses the two equations together. |

These are observations about the prototype, not a promise that every meaningful equation can be enumerated. See [equations](equations.md#where-it-stops) for the current limits.

## Correct answers can still be incomplete

```floor
rule root(x) if x * x = 16
rule missing() if not root(-4)
```

In a local probe, substituting candidates `4, -4, 5, 4` for this equation produced exactly `-4, 4`. The forward check rejected `5` and duplicate removal handled the second `4`. Supplying just `4` also passed the forward check, but made `missing()` true. A reaction could now fire because a solver overlooked a row.

This is not just a risk with third-party solvers. Try these two rules together:

```floor
rule inverse(x) if x + 10000000000000000 = 10000000000000000
rule explicit(x) if x in [0, 1], x + 10000000000000000 = 10000000000000000
```

Today `inverse` finds only `0`. `explicit` finds both `0` and `1`: at this magnitude, floating-point addition rounds both sums to the same number. Subtraction proposes only `0`. Restricting the domain exposed a valid answer the inverse missed. **Forward checks establish that returned rows work, not that every row was found.**

For a finite domain, compare with every assignment evaluated forwards. For unrestricted numeric inversion, first decide what completeness means under Floor's number model. Do not treat the current inverter as a complete reference for all floating-point inputs.

## Proposed contract

Separate a malformed program from a well-formed request the runtime cannot execute. A runtime can still report the latter at planning time, before a tick runs. A portable core would specify the problems every conforming runtime must handle, not the algorithms it must ship. Start by testing finite, explicitly enumerable domains with total predicates. Unbounded domains and arbitrary recursive functions have no universal exhaustive fallback.

For an ordinary query asking for all rows, use these internal outcomes. They are not new Floor values or syntax.

| Outcome | What the runtime may do |
|---|---|
| Complete | Validate the bindings and publish the full result. Only a complete empty result establishes that there are no solutions in the requested domain. |
| Unsupported | Try another solver or report the unsupported operation and binding mode. |
| Partial or interrupted | Retain checked candidates as hints, then finish with another method or report incomplete search. A timeout is not an empty result. |
| Cannot enumerate | Explain why listing all rows is impossible, for example a known infinite result. A membership test may still be possible. |
| Evaluation error | Preserve the error and its location. Do not turn a failed evaluation into an absent fact. |

The runtime needs a reason to trust a completeness claim, such as exhaustive coverage or an algorithm validated for the exact fragment and numeric model. One witness can establish existence, but cannot justify negation, a total count, uniqueness or optimality. Do not expose a partial relation to rules, checks, watches or actors as if it were complete. Incomplete search is also distinct from [well-founded undefined truth](relation-roadmap.md#experiment-c-one-snapshot-several-answers).

## Choosing and combining solvers

1. **Plan with known capabilities.** Let the runtime or embedding host configure specialists and their priority. Keep the chosen capabilities stable for the lifetime of a plan, including cached queries. Do not mutate a compiled interpreter shared by other runs. Keep language checks such as names, types and ownership independent of solver choice.
2. **Try a specialist, then fall back.** Give it the expression, known bindings, requested unknowns and domain for one snapshot. On refusal, try the next method. If it only supplies candidates, the fallback must still cover anything it might have missed. A complete empty answer needs no retry.
3. **Combine constraints when needed.** An expression solver can invert `x * x = 16`. A group solver could address both linear equations above together. For `x * x = 16, x + y = 10, y > 10`, keep the pairs `(-4, 14)` and `(4, 6)` together until filtering leaves `(-4, 14)`. Only remove assignments proved impossible. This is the link to [stage 6 propagation](relation-roadmap.md#6-constraint-propagation).
4. **Keep the result independent of solver order.** Check candidates against the original expressions, deduplicate and preserve observable ordering. Solvers cannot change actor state or emit effects. Slow external jobs belong at the [stage 7 host boundary](relation-roadmap.md#7-optional-solver-integration), with snapshot identity, cancellation and replay.

A calculus specialist could take priority for a supported problem, but installing it must not redefine `=`. A numerical estimate, a symbolic root and an interval are different answers. For example, the current `x * x = 2` check rejects the nearest floating-point square root because its square is `2.0000000000000004`. Decide how to request and represent approximations before accepting them. A new mathematical operation needs a meaning independent of the library that implements it.

## First experiment

**Done.** The specialist became [narrowing](../src/lang/semantics/search.ts) ([stage 6](relation-roadmap.md#6-constraint-propagation)). It keeps the contract by never claiming an answer:

- It only leaves out values that some condition certainly rejects, and the reference method checks the rest. So duplicate or invalid candidates can't arise, and a mistake would show as a missing row. [The tests](../tests/search.test.ts) look for that against the reference.
- It declines one condition at a time: one with a fraction, a very large number, text or an unknown function narrows nothing, and is still checked.
- Through a rule, it takes over only where the reference can't: a relation that would pass 200,000 facts, known before the program runs or found while it does ([demand.ts](../src/lang/semantics/demand.ts)). On small relations, where both can run, [the tests](../tests/demand.test.ts) compare them.
- A cutoff rejects the tick, or is reported as `complete: false` to a host that asked for what was found so far. The host sets it.

This is what was asked of it:

Use one interpreter and two execution strategies for the same bounded query:

```floor
rule solution(x, y) if x in range(0, 101), y in range(0, 101),
  x + y = 10, x - y = 2
```

The reference tries all 10,201 pairs and checks both equations forwards. The specialist may derive a candidate directly, but must respect both domains. Both should return only `(6, 4)`. This tests whole-query planning: with both domains bound, the current planner can already reduce the equations to forward checks, so swapping just `Solver.solve` would not test the specialist. *(It tries 10.)*

- Compare zero, one and multiple solutions, repeated roots, reversed premise order and small generated integer domains. Record candidate counts separately from correctness.
- Force refusal, a partial answer, duplicate and invalid candidates, and a cutoff. Catch a falsely complete result by comparison with enumeration. Keep the rounding example as a separate regression case, not a claim that unrestricted inversion is solved.
- Compare the same program with and without the specialist through queries, negation, aggregates, watches and a reaction. Check the [observable history](purpose.md#language-and-runtime), including rollback and effects, not just the final rows.

**Pass when** every completed run agrees with the bounded reference, and every unfinished run either falls back successfully or reports that it did not finish without publishing partial facts. Only then decide whether to expose configuration publicly. A second runtime can later reuse these cases as conformance tests.
