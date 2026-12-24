# Open questions

Everything about Floor that waits for a decision, in one place. What needed none is done. Each question has a **suggestion**, so "yes to section 1, except 1.2" is a complete answer. Sizes are S, M and L.

The reasons are behind the links. When a question is answered, the decision goes there and the question leaves this list. The answers so far are in the roadmap's [decisions](relation-roadmap.md#decisions), the last ones in [22](relation-roadmap.md#22-a-type-can-have-a-second-name) and [23](relation-roadmap.md#23-one-notation).

- [1. What the five examples need](#1-what-the-five-examples-need)
- [2. Small ones](#2-small-ones), raised by the exercises
- [3. Later](#3-later): not needed yet, and why

**Start with** [1](#1-what-the-five-examples-need). Most of this comes from [A smaller core](core.md).

## 1. What the five examples need

A test can now have [a setup of its own](language.md#a-setup-of-its-own). These build on it.

**1.1 Can a test try many?** The same setup once for each answer to a query, and then ask which of them work. It would find a story's missing scene, a puzzle's bad clue and a strategy's worst opponent. **[The design](try-many.md)** has all five examples side by side, with their answers.
*Options:* a query asked in another world, `knows(@dov, _) given { at "Choice" { who <- go(to) } }`; or `for query` at the start of a test, with or without a way to keep rows of each run.
**Suggestion:** the first. With it come [three smaller decisions](try-many.md#to-decide): the word, whether `without … { expect … }` goes, and whether a test can ask what was rejected. (M)

**1.2 Can a fact hold a function that has a name?** `Player(copy)` works and `fact strategy(copy)` doesn't, so the dilemma [names every strategy twice](core.md#smaller-a-strategy-in-a-fact).
*Options:* functions with a name, compared by name; no functions, as now.
**Suggestion:** yes, for functions with a name. A lambda has nothing to be compared by. (S–M)

## 2. Small ones

| | Question | Suggestion | Size |
|---|---|---|---|
| 2.1 | **Should `number("x")` be an error?** Text from outside can't be read safely: `digit` gives an `Option`, and `number` stops the program | `Some(n)` or `None`, like `digit`. Three programs use it | S |
| 2.2 | **Should a lookup be able to say what was missing?** `price[item]` gives `None`, and `Result` wants a reason | A function for any option: `price[item].or_error(NoPrice(item))`. Nothing new for lookups | S |
| 2.3 | **Should equal messages in a tick be counted?** `received(@b, hit(1))` is one row however often it was sent | No. A message that has to be told apart can carry what makes it different. Reopen when an example can't | S |
| 2.4 | **How deep may a call that isn't a tail call go?** Several hundred to 3,000, depending on the host | Leave it until a second runtime. Loops don't need it any more, and an interpreter with its own stack is slower | M |
| 2.5 | **Should more than `print` be known to the tools?** They have `print`, and what [the front matter](language.md#what-a-runtime-offers) names | No. A longer list would be one that no real runtime has | |

## 3. Later

These can wait, and most should: 1.1 may answer some of them. They keep their suggestions.

| | What | Suggestion | Waits for | Size |
|---|---|---|---|---|
| 3.1 | **Give a rule an input**: ten puzzles carry a name through every row ([example](exercism.md#4-a-rule-cant-be-given-an-input)) | [A setup of its own](language.md#a-setup-of-its-own) covers tests. A function that asks a rule needs more | | L |
| 3.2 | [Hypothetical queries](foundations.md#23-higher-order-logic-in-three-strengths): `why not p assuming q` | The mechanism is there: a run with other facts. It needs a way to ask in the console | | M |
| 3.3 | **Find a plan**: [`choose`](effects.md#next-steps), or several [stable models](logics.md#what-to-do-next-cheapest-first) | Try many (1.1) finds one when there are few candidates. This is for when there are too many | 1.1 | L |
| 3.4 | [Failure as facts](foundations.md#44-failure-as-facts-links-monitors-and-supervisors): a supervisor written as rules | Next in line after this list. [Events](language.md#events) show the way | | M |
| 3.5 | [Type parameters and function types](foundations.md#12-parametric-types): `type Tree(a)`, `(Number) -> Number` | [Second names](language.md#a-second-name-for-a-type) have parameters, and so do `Option` and `Result`. For new types, wait for an example that needs one | | M |
| 3.6 | [Totality](foundations.md#11-totality-functions-that-rules-call-must-terminate): a rule can't call a function that may never end | Less pressing, now that a runaway loop is stopped | | M |
| 3.7 | [Effects in interfaces](effects.md#next-steps), and [warnings about who can affect whom](foundations.md#45-object-capabilities) | Two programs have an interface. Wait for more | | S each |
| 3.8 | [Catch-all handlers](foundations.md#42-catch-all-handlers-and-forwarding) and [protocols](foundations.md#46-protocols-which-messages-in-which-order) | Wait for an example | | M each |
| 3.9 | **What should `"n{x}" = "n3"` give?** Both `3` and `"3"` print as `3` ([equations](equations.md#next-steps)) | A number where a type says so, and text otherwise | | M |
| 3.10 | **A rule that can't be listed**, `rule square(x, x * x)`, as one to ask with `x` known ([equations](equations.md#next-steps)) | An experiment. It would bring `fn` and `rule` closer | | M–L |
| 3.11 | **Solve two equations together**, `x + y = 10, x - y = 2`, without a domain ([roadmap](relation-roadmap.md#open-questions)) | Yes, for linear ones with exact answers | | M |
| 3.12 | **What is in scope without an import?** Every library is, in this repository ([modules](design-next.md#modules)) | Only the prelude, once the names have settled | | S |
| 3.13 | **Import a whole file** | Under a prefix only: `from "dice.floor" as dice` | | M |
| 3.14 | **How many ticks should a host keep?** All of them today: [10 to 25 KB a tick](experiments.md#varying-one-input) in a small game | A number the host sets | A host that runs for long | M |
| 3.15 | **Warn about `at` when a host drives the ticks**, where `at 3` means "after the third input" ([more](embedding.md#what-the-prototype-exposed)) | From the component builder | | S |

## Not questions

Work that needs no decision, only a reason to do it. None of it changes what a program does:

- `None.map(f)` is read as a field of a class called `None`. It has to be written `(None).map(f)`.
- The remaining built-ins in [compiled functions](embedding.md#what-isnt-covered-yet). They run in the interpreter today.
- [Updating](logics.md#what-to-do-next-cheapest-first) a group with undefined facts instead of recomputing it, and less work on [removals from dense graphs](design.md#open-questions-and-next-steps).
- Checking only what changed, a formatter, and the playground on top of the [editor's tools](tooling.md#not-there-yet).
