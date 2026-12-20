# Experiments

Prototypes for research questions in the [relation roadmap](../docs/relation-roadmap.md). Nothing here is part of Floor: the parser, checker and runtime in `src/` never import it, and no Floor syntax reaches it. Each prototype exists to pin down a meaning with tests before anything is committed to the language, and may be deleted once its question is answered.

| File | Question | Tests | Write-up |
|---|---|---|---|
| [alternatives.ts](alternatives.ts) | Stage 3a, approach 3: can an expression carry its alternatives, as rows over the choices it depends on, beyond the query that made them? | [alternatives tests](../tests/alternatives.test.ts) | [Parallel values](../docs/parallel-values.md) |
| [scoped.ts](scoped.ts) | Stage 3a, approach 2: a scoped `let x where …` notation lowered into one ordinary Floor rule. | the same | the same |
