# Open questions

Everything about Floor that waits for a decision, in one place. What needed none is done. Each question has a **suggestion**, so "yes to section 1, except 1.2" is a complete answer. Sizes are S, M and L.

The reasons are behind the links. When a question is answered, the decision goes there and the question leaves this list. The answers so far are in the roadmap's [decisions](relation-roadmap.md#decisions), the last ones in [19](relation-roadmap.md#19-a-test-can-have-its-own-setup) and [20](relation-roadmap.md#20-one-way-to-write-each-thing).

- [1. What the five examples need](#1-what-the-five-examples-need)
- [2. One notation, one owner](#2-one-notation-one-owner)
- [3. Small ones](#3-small-ones), raised by the exercises
- [4. Later](#4-later): not needed yet, and why

**Start with** [2.2](#2-one-notation-one-owner), which the cuts left half done. Most of this comes from [A smaller core](core.md).

## 1. What the five examples need

A test can now have [a setup of its own](language.md#a-setup-of-its-own). These build on it.

**1.1 Can a test try many?** The same setup once for each answer to a query, and then ask [which of them work](core.md#then-try-many). It would find a story's missing scene, a puzzle's bad clue and a strategy's worst opponent.
*Options:* `for query` at the start of a test, with a way to list the cases that hold; or a list the host makes.
**Suggestion:** yes, once setups have been used for a while. How the answer is written needs a design with all five examples side by side. (M)

**1.2 Can a fact hold a function that has a name?** `Player(copy)` works and `fact strategy(copy)` doesn't, so the dilemma [names every strategy twice](core.md#smaller-a-strategy-in-a-fact).
*Options:* functions with a name, compared by name; no functions, as now.
**Suggestion:** yes, for functions with a name. A lambda has nothing to be compared by. (S–M)

**1.3 Can a type have a second name?** To say what a shape means here: `type Load is Result(String, LoadFault)`. Today that line would declare a type with one constructor, called `Result`.
*Options:*
- **The same type under another name.** `type Load is Result(…)` means that whenever there is only one thing on the right. A type with one constructor is then always written `record`.
- **A new type with the same shape**, which can't be mixed with the first. `record Celsius(value: Number)` does this today.
**Suggestion:** the first, with parameters allowed (`type Load(T) is Result(T, LoadFault)`). The second is there already. (S–M)

## 2. One notation, one owner

**2.1 Should Floor have one notation?** Every new form is designed, printed and tested in nine. All 92 example programs use one of them.
*Options:* keep all nine equal; keep the layer, teach one, and let the others fall behind; remove the others.
**Suggestion:** the second. New forms would be written the default way in every notation unless someone cares to do better. (S)

**2.2 Who may change a shared fact?** `at "The storm" { … }` makes every handler in the program [keep to its own rows](language.md#actor-only-checking), and may not change facts itself. `at 3 { … }` does neither. Since they are one word now, that is harder to guess than before. In a test, a named block doesn't switch it on.
*Counted:* 26 programs in the examples, exercises, experiments and docs have a handler that writes facts.

| Rule for every program | Programs that break | Floor's tests that fail |
|---|---|---|
| A handler writes only rows that start with `self` | 13 of 26 | 176 of 1,635, and two files that don't load |
| A relation is written by one actor class | 0 of 26 | 0 of 1,706 |

The 13 aren't careless. In nine, one actor looks after a table, such as a desk its loans. In four, the row starts with something else that names the actor, such as a room's name or the tick.
*Options:* own rows everywhere; one class for each relation; no rule, unless the host asks for one; or a line in the front matter.
**Suggestion:** one class for each relation, whatever a block is called, and `at` blocks may set facts up. It answers "who can change this?" with one name. It allows more than the rule for named blocks does: a character could then write another's row, which the story can't do now. `--actor-only` would stay for programs that want that checked. (S)

## 3. Small ones

| | Question | Suggestion | Size |
|---|---|---|---|
| 3.1 | **Should `number("x")` be an error?** Text from outside can't be read safely: `digit` gives an `Option`, and `number` stops the program | `Some(n)` or `None`, like `digit`. Three programs use it | S |
| 3.2 | **Should a lookup be able to say what was missing?** `price[item]` gives `None`, and `Result` wants a reason | A function for any option: `price[item].or_error(NoPrice(item))`. Nothing new for lookups | S |
| 3.3 | **Should equal messages in a tick be counted?** `received(@b, hit(1))` is one row however often it was sent | No. A message that has to be told apart can carry what makes it different. Reopen when an example can't | S |
| 3.4 | **How deep may a call that isn't a tail call go?** Several hundred to 3,000, depending on the host | Leave it until a second runtime. Loops don't need it any more, and an interpreter with its own stack is slower | M |
| 3.5 | **Should more than `print` be known to the tools?** They have `print`, and what [the front matter](language.md#what-a-runtime-offers) names | No. A longer list would be one that no real runtime has | |

## 4. Later

These can wait, and most should: 1.1 and 1.3 may answer some of them. They keep their suggestions.

| | What | Suggestion | Waits for | Size |
|---|---|---|---|---|
| 4.1 | **Give a rule an input**: ten puzzles carry a name through every row ([example](exercism.md#4-a-rule-cant-be-given-an-input)) | [A setup of its own](language.md#a-setup-of-its-own) covers tests. A function that asks a rule needs more | | L |
| 4.2 | [Hypothetical queries](foundations.md#23-higher-order-logic-in-three-strengths): `why not p assuming q` | The mechanism is there: a run with other facts. It needs a way to ask in the console | | M |
| 4.3 | **Find a plan**: [`choose`](effects.md#next-steps), or several [stable models](logics.md#what-to-do-next-cheapest-first) | Try many (1.1) finds one when there are few candidates. This is for when there are too many | 1.1 | L |
| 4.4 | [Failure as facts](foundations.md#44-failure-as-facts-links-monitors-and-supervisors): a supervisor written as rules | Next in line after this list. [Events](language.md#events) show the way | | M |
| 4.5 | [Type parameters and function types](foundations.md#12-parametric-types): `type Tree(a)`, `(Number) -> Number` | With 1.3. `Option` and `Result` have parameters already | 1.3 | M |
| 4.6 | [Totality](foundations.md#11-totality-functions-that-rules-call-must-terminate): a rule can't call a function that may never end | Less pressing, now that a runaway loop is stopped | | M |
| 4.7 | [Effects in interfaces](effects.md#next-steps), and [warnings about who can affect whom](foundations.md#45-object-capabilities) | Two programs have an interface. Wait for more | | S each |
| 4.8 | [Catch-all handlers](foundations.md#42-catch-all-handlers-and-forwarding) and [protocols](foundations.md#46-protocols-which-messages-in-which-order) | Wait for an example | | M each |
| 4.9 | **What should `"n{x}" = "n3"` give?** Both `3` and `"3"` print as `3` ([equations](equations.md#next-steps)) | A number where a type says so, and text otherwise | | M |
| 4.10 | **A rule that can't be listed**, `rule square(x, x * x)`, as one to ask with `x` known ([equations](equations.md#next-steps)) | An experiment. It would bring `fn` and `rule` closer | | M–L |
| 4.11 | **Solve two equations together**, `x + y = 10, x - y = 2`, without a domain ([roadmap](relation-roadmap.md#open-questions)) | Yes, for linear ones with exact answers | | M |
| 4.12 | **What is in scope without an import?** Every library is, in this repository ([modules](design-next.md#modules)) | Only the prelude, once the names have settled | | S |
| 4.13 | **Import a whole file** | Under a prefix only: `from "dice.floor" as dice` | | M |
| 4.14 | **How many ticks should a host keep?** All of them today: [10 to 25 KB a tick](experiments.md#varying-one-input) in a small game | A number the host sets | A host that runs for long | M |
| 4.15 | **Warn about `at` when a host drives the ticks**, where `at 3` means "after the third input" ([more](embedding.md#what-the-prototype-exposed)) | From the component builder | | S |

## Not questions

Work that needs no decision, only a reason to do it. None of it changes what a program does:

- `None.map(f)` is read as a field of a class called `None`. It has to be written `(None).map(f)`.
- The remaining built-ins in [compiled functions](embedding.md#what-isnt-covered-yet). They run in the interpreter today.
- [Updating](logics.md#what-to-do-next-cheapest-first) a group with undefined facts instead of recomputing it, and less work on [removals from dense graphs](design.md#open-questions-and-next-steps).
- Checking only what changed, a formatter, and the playground on top of the [editor's tools](tooling.md#not-there-yet).
