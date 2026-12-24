# Open questions

Everything about Floor that is left to decide, in one place. **Nothing waits for an answer now.** What is here can wait, and most of it should: each question has a **suggestion**, and some name what they wait for. Sizes are S, M and L.

The reasons are behind the links. When a question is answered, the decision goes there and the question leaves this list. The answers so far are in the roadmap's [decisions](relation-roadmap.md#decisions), the last ones in [25](relation-roadmap.md#25-a-row-can-hold-a-function-with-a-name) and [26](relation-roadmap.md#26-the-small-questions).

All that the [five examples](core.md#what-the-examples-lack) lacked is there: [actors with tables](language.md#who-may-change-what), tests with [a setup of their own](language.md#a-setup-of-its-own) that can [try many worlds](language.md#other-worlds), and [functions in rows](language.md#functions-in-rows).

## Later

| | What | Suggestion | Waits for | Size |
|---|---|---|---|---|
| 1 | **Give a rule an input**: ten puzzles carry a name through every row ([example](exercism.md#4-a-rule-cant-be-given-an-input)) | [A query in another world](language.md#other-worlds) covers tests: `solution(x) given { fact puzzle("…") }`. A function that asks a rule needs more | | L |
| 2 | [Hypothetical queries](foundations.md#23-higher-order-logic-in-three-strengths): `why not p assuming q` | The same form as in tests, `knows(@dov, s) given { … }`, [in the console](try-many.md#what-else-it-settles) and with `why not` in front of it | | M |
| 3 | **Find a plan**: [`choose`](effects.md#next-steps), or several [stable models](logics.md#what-to-do-next-cheapest-first) | [Trying many](try-many.md) finds one when there are few candidates. This is for when there are too many | An example with too many | L |
| 4 | [Failure as facts](foundations.md#44-failure-as-facts-links-monitors-and-supervisors): a supervisor written as rules | Next in line. [Events](language.md#events) show the way | | M |
| 5 | [Type parameters and function types](foundations.md#12-parametric-types): `type Tree(a)`, `(Number) -> Number` | [Second names](language.md#a-second-name-for-a-type) have parameters, and so do `Option` and `Result`. For new types, wait for an example that needs one | | M |
| 6 | [Totality](foundations.md#11-totality-functions-that-rules-call-must-terminate): a rule can't call a function that may never end | Less pressing, now that a runaway loop is stopped | | M |
| 7 | [Effects in interfaces](effects.md#next-steps), and [warnings about who can affect whom](foundations.md#45-object-capabilities) | Two programs have an interface. Wait for more | | S each |
| 8 | [Catch-all handlers](foundations.md#42-catch-all-handlers-and-forwarding) and [protocols](foundations.md#46-protocols-which-messages-in-which-order) | Wait for an example | | M each |
| 9 | **What should `"n{x}" = "n3"` give?** Both `3` and `"3"` print as `3` ([equations](equations.md#next-steps)) | A number where a type says so, and text otherwise | | M |
| 10 | **A rule that can't be listed**, `rule square(x, x * x)`, as one to ask with `x` known ([equations](equations.md#next-steps)) | An experiment. It would bring `fn` and `rule` closer | | M–L |
| 11 | **Solve two equations together**, `x + y = 10, x - y = 2`, without a domain ([roadmap](relation-roadmap.md#open-questions)) | Yes, for linear ones with exact answers | | M |
| 12 | **What is in scope without an import?** Every library is, in this repository ([modules](design-next.md#modules)) | Only the prelude, once the names have settled | | S |
| 13 | **Import a whole file** | Under a prefix only: `from "dice.floor" as dice` | | M |
| 14 | **How many ticks should a host keep?** All of them today: [10 to 25 KB a tick](experiments.md#varying-one-input) in a small game | A number the host sets | A host that runs for long | M |
| 15 | **Warn about `at` when a host drives the ticks**, where `at 3` means "after the third input" ([more](embedding.md#what-the-prototype-exposed)) | From the component builder | | S |
| 16 | **How deep may a call that isn't a tail call go?** [Several hundred to 3,000](language.md#loops), depending on the host | Leave it to the host. Loops don't need it any more, and an interpreter with its own stack is slower | A second runtime | M |

## Not questions

Work that needs no decision, only a reason to do it. None of it changes what a program does:

- `None.map(f)` is read as a field of a class called `None`. It has to be written `(None).map(f)`.
- The remaining built-ins in [compiled functions](embedding.md#what-isnt-covered-yet). They run in the interpreter today.
- [Updating](logics.md#what-to-do-next-cheapest-first) a group with undefined facts instead of recomputing it, and less work on [removals from dense graphs](design.md#open-questions-and-next-steps).
- Checking only what changed, a formatter, and the playground on top of the [editor's tools](tooling.md#not-there-yet).
