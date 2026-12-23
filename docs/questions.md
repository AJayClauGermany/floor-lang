# Open questions

Everything about Floor that waits for a decision, in one place. What needed none is done. Each question has a **suggestion**, so "yes to section 1, except 1.4" is a complete answer. Sizes are S, M and L.

The reasons are behind the links. When a question is answered, the decision goes there and the question leaves this list. The answers of earlier rounds are in the roadmap's [decisions](relation-roadmap.md#decisions).

- [1. Everyday programs](#1-everyday-programs): names and small notation, mostly from solving [74 exercises](exercism.md)
- [2. What a program means](#2-what-a-program-means)
- [3. Equations, search and probability](#3-equations-search-and-probability)
- [4. What comes next](#4-what-comes-next): the larger pieces, and their order
- [5. Libraries, files and hosts](#5-libraries-files-and-hosts)

**Start with** [1.1](#1-everyday-programs) to 1.4, which the most programs meet; [2.1](#2-what-a-program-means), where a program can be wrong without a sign; and [4.1](#4-what-comes-next), which several other pieces wait for.

## 1. Everyday programs

| | Question | Options | Suggestion | Size |
|---|---|---|---|---|
| 1.1 | **How should text be taken apart?** 30 of 74 solutions have `.split("")`, and there is no way to replace, repeat or pad. [Why](exercism.md#2-text-is-awkward) | Helpers with names: `chars digit replace repeat pad_left pad_right`. Or let list functions and patterns work on text | Helpers, as [drafted](../experiments/library/text-and-lists.floor). A text that is also a list makes `len` and `++` harder to explain | S |
| 1.2 | **Which list helpers?** Six solutions write their own `numbered` | `numbered` and `windows`, in `unstable_lists` | Both, as drafted: `["a", "b"].numbered(1)` is `[[1, "a"], [2, "b"]]` | S |
| 1.3 | **One form for failure?** Seven solutions declare the same `Ok` and `Error` type, and `Some(3).map(…)` is an error. [Why](exercism.md#3-failure-has-no-shared-form) | A built-in `Result`; `map` and `and_then` for it and for `Option`; a lookup that fails when it misses | `Result(T, E)` with `Ok` and `Error`, and both functions. Leave the failing lookup until `and_then` has been used | S–M |
| 1.4 | **Should tail calls be free?** Loops stop after about 850 steps in Node. [Why](exercism.md#5-recursion-stops-after-850-to-900-calls) | Free tail calls, with a limit on steps instead of depth; or a higher limit, which needs an interpreter that doesn't use the host's stack | Free tail calls first. They also remove most of the difference between an interpreted and a compiled function ([finding 12](embedding.md#what-the-prototype-exposed)). A limit on steps is needed with them: see 5.8 | M |
| 1.5 | **Either patterns?** `"UUU" \| "UUC" => …` | Allow `\|` between patterns that bind the same names | Yes | S |
| 1.6 | **Constants?** 11 solutions have a function without arguments | `let alphabet is …` at the top of a file | Yes | S |
| 1.7 | **Patterns in lambdas?** `([x, y]) => x * y` and `_ => 0` | Allow what a clause allows | Yes, with 1.5 and 1.6: the three are one kind of change | S |
| 1.8 | **A type for pairs?** `[a, b]` is a list of any length, so matching a pair warns about `[]` | A list type with a fixed length, `[Number, String]`; or tuples as their own value | The fixed-length list type. It adds no new value | M |
| 1.9 | **Small notation:** `1e3`, `\r` and `\u{…}` in text, `forall [i, x] in …` | Allow each | Yes to all four. None has another reading | S |
| 1.10 | **Whole-number division?** `floor(a / b)` every time | A function `div(a, b)`; an operator | `div`, rounding down. `%` takes the sign of its left side (`-7 % 3` is `-1`), so say whether it should change with it | S |
| 1.11 | **Do constructors have an order?** `Low < High` is an error | In the order they are declared; or never | In declared order, for constructors without fields | S |

## 2. What a program means

**2.1 Should a guard that looks up what its handler inserts be warned about?** Two messages in one tick both see the table as it was, so both can pass `if enrolled[self, student] = None`. The second replaces the first, and nothing shows it ([example](exercism.md#8-two-messages-in-one-tick-can-both-pass-a-check)).
*Options:* a warning; a `never`-like key that refuses the second row; nothing.
**Suggestion:** a warning when a handler inserts into a relation that its own guard or `if` looks up under the same key. It names the fix: keep it in the actor's state. (S)

**2.2 Should a failed calculation be undefined instead of rejecting the tick?** Everything that doesn't depend on it could go on ([decision 8](relation-roadmap.md#8-a-calculation-that-fails)).
**Suggestion:** no, for now. Checks, sums and reactions over an undefined row each need an answer first, and a rejected tick names the row to fix.

**2.3 Can a rule be given an input?** A function has arguments, but a rule sees one fixed world. Ten puzzles therefore carry a name through every row ([example](exercism.md#4-a-rule-cant-be-given-an-input)), and so does each [row for a world](experiments.md#one-row-for-each-world).
*Options:* a query with facts of its own, `change(coin) given { fact till(5) }`; a block of rules that takes relations and is used like a function; or leave the name in the row.
**Suggestion:** design it together with hypothetical queries (4.3), because "what would follow from these facts" is the same question. (L)

**2.4 Should `now` in a rule mean `now(t)`?** Rules write `now(t)` and everything else writes `now` ([effects](effects.md#next-steps)).
**Suggestion:** yes. The error that says so today already knows the answer. (S)

**2.5 Should sets and unique lists be types?** A set is a relation with one column, and `xs.unique()` is an ordinary list ([background](list-comprehensions.md#what-was-decided)).
**Suggestion:** not yet. No solution needed one that a relation or `unique` didn't give.

**2.6 When does the hint about repeats go?** It marks a sum or count over a list that may have repeats. It was added for one release, for programs from before [comprehensions kept them](list-comprehensions.md#what-was-decided).
**Suggestion:** remove it with the next version of the syntax. (S)

## 3. Equations, search and probability

**3.1 What should `"n{x}" = "n3"` give?** Both `3` and `"3"` print as `3`, so a text with holes can't run backwards without choosing ([equations](equations.md#next-steps)).
*Options:* only text; only where a type says what `x` is; both answers.
**Suggestion:** where a type says so, and text otherwise. Never both: a program that only wants text would get a number as well. (M)

**3.2 What becomes of a rule that can't be listed?** `rule square(x, x * x)` is an error. It could be a relation to ask with `x` known, which is what a function is ([equations](equations.md#next-steps)).
**Suggestion:** try it as an experiment, and compare the errors a learner sees. It is the largest step towards one kind of definition. (M–L)

**3.3 May a program declare an inverse?** `fn celsius(f) is … inverse c => …`, checked forwards.
**Suggestion:** wait for an example that can't be solved from its body.

**3.4 Should a relation that can be listed be worked out where it is used?** ([Question 1](relation-roadmap.md#open-questions) of the roadmap.) Listing 40,000 pairs takes 290 ms, and keeping one of them 0.3 ms.
**Suggestion:** no. Choosing for the program makes speed hard to predict, and the condition can be written in the query.

**3.5 Should two equations be solved together without a domain?** `x + y = 10, x - y = 2` (roadmap question 2).
**Suggestion:** yes, for linear equations with whole-number or exactly representable answers, and only when the answer checks forwards. It is the first thing people try. Otherwise the error stays. (M)

**3.6 Is 10 million candidates the right limit?** (Roadmap question 4.) A few seconds on a laptop.
**Suggestion:** keep it. The playground could use a lower one.

**3.7 A better word than `connex`?** (Roadmap question 5.) "Any two are related, one way or the other."
*Options:* `connex`, `comparable`, `connected`.
**Suggestion:** `comparable(r, d)` and `comparable_gap`. "Connected" means something else for graphs. (S)

**3.8 Should the most likely assignment be found one variable at a time?** (Roadmap question 6.)
**Suggestion:** a library relation that gives the best assignments, when an example is too large to go through. None is yet.

**3.9 Can a model's variables be data?** A chain with a variable for each day (roadmap question 7). [Late reports](experiments.md#news-that-arrives-late) are a second example that would use it: the track there has three moments because the rule does.
**Suggestion:** next, if probability is a direction to follow. Otherwise leave it. (L)

**3.10 Should `log` and `exp` be Floor's own?** `pow` now gives the same bits on every host. `log` and `exp`, in `unstable_probability`, still come from the host.
**Suggestion:** yes, before that library loses `unstable`. (S)

## 4. What comes next

These have designs. Each needs a yes, and some a name. They are in the order I would do them.

| | What | What it gives | To decide | Size |
|---|---|---|---|---|
| 4.1 | [Events as facts](foundations.md#33-events-as-facts): messages and effects that rules and tests can read | `expect emitted print(_)`, "acted while dead", no manual logging | How a message is written as a value, and whether `event` marks a relation | S–M |
| 4.2 | [Declared effects](effects.md#next-steps): `effect print(msg: String)` | Typos in `emit` are found, and a test can answer an effect | Whether declaring is required; the word | S–M |
| 4.3 | [Hypothetical queries](foundations.md#23-higher-order-logic-in-three-strengths): `why not p assuming q` | "What if?" without a copy of the program | The word, and whether only the console has it | M |
| 4.4 | [Failure as facts](foundations.md#44-failure-as-facts-links-monitors-and-supervisors) | A supervisor written as rules | What restarting keeps. Needs 4.1 | M |
| 4.5 | [Type parameters and function types](foundations.md#12-parametric-types) | `type Tree(a)`, `(Number) -> Number` | Lower case for type variables, as in Elm | M |
| 4.6 | [Totality](foundations.md#11-totality-functions-that-rules-call-must-terminate) | A rule can't call a function that may never end | Error or warning. A search over numbers is rarely provable | M |
| 4.7 | [Effects in interfaces](effects.md#next-steps) | A send to any account is checked | Whether an actor may do more than its interface says | S |
| 4.8 | [Capability warnings](foundations.md#45-object-capabilities) | Who can affect whom | Whether naming `@ana` in a handler deserves a warning. Most examples do | S |
| 4.9 | [`--coordination`](foundations.md#47-distribution-what-calm-says-about-floor) | Which parts could run apart | Whether distribution is a direction yet | S |
| 4.10 | [Catch-all handlers](foundations.md#42-catch-all-handlers-and-forwarding) and [protocols](foundations.md#46-protocols-which-messages-in-which-order) | Proxies, and the order of messages | Notation. The first needs 4.1 | M each |
| 4.11 | Finding a plan: [`choose`](effects.md#next-steps), or several [stable models](logics.md#what-to-do-next-cheapest-first) | "Does any order of scenes work?" | Whether it stays in tests and queries, outside the tick. Writing [worlds as rows](experiments.md#one-row-for-each-world) works, by hand; reading a program as a model of itself would do it for you | L |
| 4.12 | [Relations and functions as values in facts](first-class.md#recommendation) | A rule chosen by data | Nothing until an example needs it | L |

**4.13 Is Floor itself the next thing to ask about?** The five [examples](purpose.md) now have answers for one step each, without new language. The other way to choose from this table is to pick one of them and take it further.

## 5. Libraries, files and hosts

| | Question | Suggestion | Size |
|---|---|---|---|
| 5.1 | **What is in scope without an import?** Every library is, in this repository. [More](design-next.md#modules) | Only the prelude, once the names in section 1 have settled. The error can say which import is missing | S |
| 5.2 | **Can a file pass on what it imported?** `pub from "dice.floor" use roll` | Yes, as written. A library can't be split without it | S |
| 5.3 | **Can a whole file be imported?** | Yes, under a prefix only: `from "dice.floor" as dice`. A bare import hides where a name comes from | M |
| 5.4 | **Can a file pass on its checks?** `never` and `warn` have no names | No. Pass on the gap relation, and let each program decide to forbid it | |
| 5.5 | **More kinds of visibility, or another place for `pub`?** | No. Nothing has needed them | |
| 5.6 | **Packages and versions?** | Not until a second repository wants a library | L |
| 5.7 | **How many ticks should a host keep?** All of them today: [10 to 25 KB a tick](experiments.md#varying-one-input) in a small game | A number the host sets. `why` then says that a cause is too old, while `once` and `historically` keep working, since they are stored | M |
| 5.8 | **Should the interpreter have a budget of steps?** Only compiled functions do | Yes, with 1.4, counted alike in both so that they stop at the same place | S–M |
| 5.9 | **Should `at` be warned about when a host drives the ticks?** There, `at 3` means "after the third input". [More](embedding.md#what-the-prototype-exposed) | A warning from the component builder | S |
| 5.10 | **What to build after that?** Rules compiled to WebAssembly, or a second runtime in Rust. [More](embedding.md#next-steps) | Neither, while the language is still changing | L each |

## Not questions

Work that needs no decision, only a reason to do it. None of it changes what a program does:

- The remaining built-ins in [compiled functions](embedding.md#what-isnt-covered-yet). They run in the interpreter today.
- [Updating](logics.md#what-to-do-next-cheapest-first) a group with undefined facts instead of recomputing it, and less work on [removals from dense graphs](design.md#open-questions-and-next-steps).
- Checking only what changed, a formatter, and the playground on top of the [editor's tools](tooling.md#not-there-yet).
