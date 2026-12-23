# Exercism in Floor: what reads well, and what doesn't

[Exercism's shared problem set](https://github.com/exercism/problem-specifications) is a list of small tasks that people solve in every language. This page uses it to test Floor. Can Floor do ordinary things, and does the result read naturally to someone who didn't write it? The solutions are in [examples/exercism](../examples/exercism). They are for this repository, not for publishing on Exercism.

**Floor can do most of it.** 74 of the 139 current exercises are solved. Exercism's own test data passed in 1,179 of 1,184 cases across 72 of them. Of the [five that failed](#the-five-cases-that-failed), three pass now. The other two (`react`, `robot-name`) have no data that fits, so they have only their own tests. The median solution is 9 lines.

**The one to fix first was the list comprehension.** It looked like Python's and meant something else. Two of these solutions were wrong at first because of it, though they were written with the reference open. It has been [fixed since](list-comprehensions.md).

## Where to start reading

These show the range. The question for each is whether you can follow it without help.

| Read | To judge |
|---|---|
| [bob](../examples/exercism/bob.floor), [collatz-conjecture](../examples/exercism/collatz-conjecture.floor) | Clauses with `if` guards |
| [matching-brackets](../examples/exercism/matching-brackets.floor), [bowling](../examples/exercism/bowling.floor) | List patterns. Is a name used twice clearly "the same value"? |
| [raindrops](../examples/exercism/raindrops.floor), [anagram](../examples/exercism/anagram.floor) | Method chains |
| [saddle-points](../examples/exercism/saddle-points.floor), [relative-distance](../examples/exercism/relative-distance.floor) | Rules, `forall` and `min` columns |
| [game-of-life](../examples/exercism/game-of-life.floor), [react](../examples/exercism/react.floor) | Time: `prev`, named `at` blocks and `when` |
| [bank-account](../examples/exercism/bank-account.floor), [circular-buffer](../examples/exercism/circular-buffer.floor) | Actors, and tests with [a setup of their own](language.md#a-setup-of-its-own) |
| [poker](../examples/exercism/poker.floor), [word-count](../examples/exercism/word-count.floor), [say](../examples/exercism/say.floor) | Where it starts to strain |

## What reads well

- **Rules that say the problem.** A saddle point is `forall tree(g, row, _, other) { other <= height }`, which is the sentence from the exercise. `react` nearly disappears: a computed cell is one rule.
- **Recursion that would need a cache elsewhere.** `change`, `knapsack`, `two-bucket` and `relative-distance` are a few rules with a `min` or `max` column. There is no queue, visited set or table to read past.
- **Clauses with patterns.** In `matching-brackets`, `closes([c, ...rest], [c, ...waiting])` says that the next bracket is the one being waited for. `wordy` matches `["multiplied", "by", m, ...rest]` directly.
- **Method chains.** `phrase.words().map(initial).join().upper()` reads in the order it happens, and your own functions fit in the chain.
- **Tests beside the code.** They were often the quickest explanation of a program.

## What got in the way

In order of how much each misled a reader. Most of it has been fixed since, and the solutions use what came of it. The programs below are checked with the rest of the docs, so this page fails the tests when one of them stops being true.

### 1. A comprehension over a list wasn't a list comprehension

**Fixed:** `[x * 2 for x in [3, 1, 3]]` is now `[6, 2, 6]`. See [why and how](list-comprehensions.md). It had one element for each distinct *solution*, sorted by its variables, so it dropped repeats and changed the order. The first `sum-of-multiples` here counted 15 twice for that reason. The first `perfect-numbers` relied on repeats going away, called 6 abundant, and still passed the tests in its file.

### 2. Text was awkward

**Fixed:** a text has helpers with names. 30 of the 74 solutions contained `.split("")`, six wrote their own `replace`, `spaces` or `repeat`, and five spelled out `"0123456789"` to recognize a digit:

```floor
test "text" {
  expect "Zoë 👍🏽".chars() = ["Z", "o", "ë", " ", "👍🏽"]
  expect "a-b-c".replace("-", " ") = "a b c"
  expect str(7).pad_left(3, "0") = "007"
  expect ["7", "x"].map(digit) = [Some(7), None]
}
```

A character is what a reader sees as one, however it is stored, so `reversed` now passes Exercism's two cases with combining characters.

### 3. Failure had no shared form

**Fixed:** `Result` is built in, next to `Option`. Seven solutions declared their own `Ok` and `Error`. Both can be changed inside with `map`, and followed by another step that may fail with `and_then`:

```floor
fn half(n: Number): Result(Number, String) is if n % 2 = 0 then Ok(n / 2) else Error("{n} is odd")
test "steps that may fail" {
  expect Some(3).map(n => n + 1) = Some(4)
  expect half(12).and_then(half).and_then(half) = Error("3 is odd")
}
```

*Still open:* solutions use `getOr` with a value that can never be used, such as `row.nth(c).getOr(0)`. A reader can't tell that from a real default. A lookup that is an error when it misses would say so.

### 4. A rule can't be given an input

A function takes arguments. A rule doesn't: it sees one fixed world. So the ten puzzles solved with rules put a name on every row (`grid("one", rows)`, `tree(g, row, column, height)`), and that `g` is noise in every line:

```floor error
rule longer(words, w) if w in words, len(w) > 3
```

This decides which half of the language you write in. 51 solutions have no rules, actors or facts at all, sometimes only because an exercise starts with an argument. *To decide:* a way to ask a rule about given facts, such as "`change` when the till is this" ([later](questions.md#4-later)).

### 5. Recursion stopped after 850 to 900 calls

**Fixed for loops:** a call that is the last thing a function does takes its place, so a loop written as a function needs no more room for a million rounds than for one. [prime-factors](../examples/exercism/prime-factors.floor) finds the factors of 93819012551. A function that never ends is stopped by a limit on calls, which the host sets.

*Still there:* calls that wait for the one inside them, as in `1 + steps(n / 2)`, still run out of room after several hundred. The error says how to write it instead.

### 6. Every list with positions started with a helper

**Fixed:** `xs.numbered(1)` and `xs.windows(2)`. Nine solutions paired a list with `range(0, len(xs))`, six of them through their own helper.

### 7. A pair wasn't a type, and a lambda couldn't open one

**Fixed:** `[Number, String]` is a list of exactly those two, which `zip` and `numbered` give, and a lambda takes any pattern a clause does:

```floor
show zip([1, 2], [3, 4]).map(([a, b]) => a * b)
```

A function that opens a list still warns that it doesn't handle `[]` when nothing says how long the list is.

### 8. Two messages in one tick can both pass a check

A handler reads tables as they were when the tick began. A guard such as `if enrolled[student] = None` therefore lets the same student in twice, and the second replaces the first:

```floor
actor School() {
  pub relation enrolled(student key, grade)
  pub on add(student, grade) if enrolled[student] = None { insert enrolled(student, grade) }
  pub on add(_, _) { }
}
spawn @school is School()
at "Twice" { @school <- add("Jim", 3), @school <- add("Jim", 1) }
test "the second one wins" { expect School.enrolled(@school, "Jim", 1) }
```

This follows from snapshot reads, but nothing at the guard showed it. **Now it has a warning,** which says what to do: keep what is checked in the actor's own state, which each message sees as the last one left it. [grade-school](../examples/exercism/grade-school.floor) does that. Now that a table can have one owner, [it could work as state does](ownership.md#next-an-actor-sees-its-own-changes).


### 9. Smaller things

Fixed: constants (`let alphabet is …`), either-patterns (`"UUU" | "UUC"`), an order for constructors (`Low < High`), whole-number division (`div(a, b)`), `forall [i, x] in …`, and `\r`, `\u{…}` and `1e3`.

Still there:

- **A function can't build a table.** [word-count](../examples/exercism/word-count.floor) returns a list of pairs. Record fields can't be computed, or start with a capital.
- **`=>` in a handler** needs a record written out, not an `if` or a call that gives one.

## Idioms to choose between

I had to pick one of these each time. If a pick is wrong, it's better to say so before more programs copy it.

| Choice | Picked here | The alternative |
|---|---|---|
| Several cases | Clauses: `fn bob(said) if question(said) is …` | One `if … else if`, or one `match`. Clauses repeat the name, but each line stands alone |
| A chain or nested calls | `n.digits().sum()` | `sum(digits(n))`. Chains read well for data and oddly for numbers: `2.pow(3)` |
| A table of values | Facts if it is looked up, a list if its order matters | [allergies](../examples/exercism/allergies.floor) has facts, [secret-handshake](../examples/exercism/secret-handshake.floor) nearly the same thing as a list |
| Asking about an actor | Public state, read by rules | A reply to `sender`, which arrives a tick later and needs an actor to receive it |
| A row in a table | A list, `[value, letters]` | A record, which names its parts but takes more room |

## The five cases that failed

| Exercise | Case | Why | Now |
|---|---|---|---|
| armstrong-numbers | 2 numbers of more than 30 digits | Numbers are 64-bit floats, and lose digits past about 16 without saying so | Still fails |
| prime-factors | A six-digit prime factor | [Recursion depth](#5-recursion-stopped-after-850-to-900-calls) | Passes |
| reverse-string | 2 with combining characters | `split("")` split by UTF-16 unit, not by visible character | Passes |

## What was left out

65 exercises aren't solved. These are expectations, not results:

- **More of the same**, with nothing new to learn expected: affine-cipher, atbash-cipher, bottle-song, complex-numbers, crypto-square, custom-set, darts, difference-of-squares, dnd-character, eliuds-eggs, food-chain, hello-world, high-scores, isbn-verifier, killer-sudoku-helper, line-up, list-ops, matrix, rail-fence-cipher, the four resistor-colors, series, simple-cipher, square-root, strain, sublist, swift-scheduling, transpose, twelve-days.
- **Bigger, and worth trying next:** book-store, camicia, forth, go-counting, ocr-numbers, pov, prism, satellite, sgf-parsing, state-of-tic-tac-toe, zipper.
- **Search.** [zebra-puzzle](../examples/exercism/zebra-puzzle.floor) works, because its clues are written in an order that rules things out early. The same matters for alphametics: `SEND + MORE = MONEY` took 10 seconds with the letters in reading order, and half a second worked column by column by hand. "Order doesn't matter" holds for the answer, not for the wait. See [constraint propagation](relation-roadmap.md#6-constraint-propagation).
- **Needs something Floor lacks:** grains and variable-length-quantity (large whole numbers, bits), gigasecond (dates), intergalactic-transmission (bits), split-second-stopwatch (time that isn't ticks).
- **About another language's features, or given code to rework:** baffling-birthdays, dot-dsl, error-handling, grep, ledger, lens-person, linked-list, markdown, paasio, parallel-letter-frequency, piecing-it-together, rest-api, simple-linked-list, tree-building.

The 13 exercises that Exercism has deprecated aren't counted.

## How this was checked

Each solution has a few of Exercism's cases as `test`s, which `npm test` and `npm run check` run. All the current cases, without the ones Exercism marks as replaced, were run once with a separate script that isn't in this repository, against [commit b16732a](https://github.com/exercism/problem-specifications/tree/b16732a05e6796c6873c302e6df2a56d5fab140c). Function names and error values are Floor's own, so the script translated them. Where Exercism wants a mapping, `word-count` and `etl` were compared as sorted pairs.

```sh
npm run check -- examples/exercism
npm run floor -- examples/exercism/bowling.floor --test
```

The cases come from Exercism, under the [MIT License](https://github.com/exercism/problem-specifications/blob/main/LICENSE).
