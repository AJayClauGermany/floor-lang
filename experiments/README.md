# Experiments

Prototypes for research questions in the [relation roadmap](../docs/relation-roadmap.md) and for proposals. Nothing here is part of Floor: the parser, checker and runtime in `src/` never import it, and no Floor syntax reaches it. Each prototype exists to pin down a meaning with tests before anything is committed to the language, and may be deleted once its question is answered.

| File | Question | Tests | Write-up |
|---|---|---|---|
| [alternatives.ts](alternatives.ts) | Stage 3a, approach 3: can an expression carry its alternatives, as rows over the choices it depends on, beyond the query that made them? | [alternatives tests](../tests/alternatives.test.ts) | [Parallel values](../docs/parallel-values.md) |
| [scoped.ts](scoped.ts) | Stage 3a, approach 2: a scoped `let x where …` notation lowered into one ordinary Floor rule. | the same | the same |
| [vary.ts](vary.ts), [match.floor](match.floor) | Can a host vary one input at a time, stop at an observation and replay a run, with what there is? | [experiments tests](../tests/experiments.test.ts) | [What the examples showed](../docs/experiments.md#varying-one-input) |
| [tally.ts](tally.ts), [measure.ts](measure.ts) | What does counting cost, over a list, rows or grouped counts? | the same | [Counting ballots](../docs/experiments.md#counting-ballots) |
| [owned.ts](owned.ts) | Can a table belong to an actor, as its state does, so that nobody else can change it? | [owned tests](../tests/owned.test.ts) | [Who owns what](../docs/ownership.md) |
| [library/text-and-lists.floor](library/text-and-lists.floor) | Which helpers should a library have, so that programs stop writing their own? | in the file, and [comprehensions tests](../tests/comprehensions.test.ts) | [Other changes](../docs/list-comprehensions.md#other-changes-the-solutions-suggest) |
| [preview/](preview) | How would the other changes look in the playground's editor? Run `npx vite experiments/preview`. | none | the same |
