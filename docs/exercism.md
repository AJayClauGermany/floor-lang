# Exercism in Floor: what reads well, and what doesn't

[Exercism's shared problem set](https://github.com/exercism/problem-specifications) is a list of small tasks that people solve in every language. This page uses it to test Floor. Can Floor do ordinary things, and does the result read naturally to someone who didn't write it? The solutions are in [examples/exercism](../examples/exercism). They are for this repository, not for publishing on Exercism.

**Floor can do most of it.** 74 of the 139 current exercises are solved. Exercism's own test data passes in 1,179 of 1,184 cases across 72 of them, and the [five that fail](#the-five-cases-that-fail) are limits of the language. The other two (`react`, `robot-name`) have no data that fits, so they have only their own tests. The median solution is 9 lines.

**The one to fix first is the list comprehension.** It looks like Python's and means something else. Two of these solutions were wrong at first because of it, though they were written with the reference open.

## Where to start reading

These show the range. The question for each is whether you can follow it without help.

| Read | To judge |
|---|---|
| [bob](../examples/exercism/bob.floor), [collatz-conjecture](../examples/exercism/collatz-conjecture.floor) | Clauses with `if` guards |
| [matching-brackets](../examples/exercism/matching-brackets.floor), [bowling](../examples/exercism/bowling.floor) | List patterns. Is a name used twice clearly "the same value"? |
| [raindrops](../examples/exercism/raindrops.floor), [anagram](../examples/exercism/anagram.floor) | Method chains |
| [saddle-points](../examples/exercism/saddle-points.floor), [relative-distance](../examples/exercism/relative-distance.floor) | Rules, `forall` and `min` columns |
| [game-of-life](../examples/exercism/game-of-life.floor), [react](../examples/exercism/react.floor) | Time: `prev`, scenes and `when` |
| [bank-account](../examples/exercism/bank-account.floor), [circular-buffer](../examples/exercism/circular-buffer.floor) | Actors, blocks and `=>` transitions |
| [poker](../examples/exercism/poker.floor), [word-count](../examples/exercism/word-count.floor), [say](../examples/exercism/say.floor) | Where it starts to strain |

## What reads well

- **Rules that say the problem.** A saddle point is `forall tree(g, row, _, other) { other <= height }`, which is the sentence from the exercise. `react` nearly disappears: a computed cell is one rule.
- **Recursion that would need a cache elsewhere.** `change`, `knapsack`, `two-bucket` and `relative-distance` are a few rules with a `min` or `max` column. There is no queue, visited set or table to read past.
- **Clauses with patterns.** In `matching-brackets`, `closes([c, ...rest], [c, ...waiting])` says that the next bracket is the one being waited for. `wordy` matches `["multiplied", "by", m, ...rest]` directly.
- **Method chains.** `phrase.words().map(initial).join().upper()` reads in the order it happens, and your own functions fit in the chain.
- **Tests beside the code.** They were often the quickest explanation of a program.

## What gets in the way

In order of how much each would mislead a reader. The programs below are checked with the rest of the docs, so this page fails the tests when one of them stops being true.

### 1. A comprehension over a list isn't a list comprehension

It has one element for each distinct *solution*, sorted by its variables. So it drops repeats, changes the order, and can still give the same value twice:

```floor
test "a comprehension over a list" {
  expect [c for c in "hello".split("")] = ["e", "h", "l", "o"]   // sorted, and one l
  expect [x * 2 for x in [3, 1, 3]] = [2, 6]
  expect [n for f in [3, 5], n in [15]] = [15, 15]                // one for each f and n
}
```

That is right for a query over a relation, which has no order or repeats. The reference says "distinct solution" but doesn't mention sorting, and its "Over lists" example hides both. The first `sum-of-multiples` here counted 15 twice, for the last reason. The first `perfect-numbers` relied on repeats going away, called 6 abundant, and still passed the tests in its file.

The solutions use `map` and `filter` wherever order or repeats matter. *To decide:* see [the proposal](list-comprehensions.md), which keeps a list's order and repeats, and compares that with a warning and with two notations.

### 2. Text is awkward

A string isn't a list, and little works on it directly. 30 of the 74 solutions contain `.split("")`, and 15 of them `.join()`. There is no way to replace, slice, repeat or pad text, find a position, test an ending, or get a character's code:

```floor error
show "Floor".take(3)
```

*To decide:* let list functions and patterns work on strings, or add `chars`, `replace`, `slice`, `repeat`, `pad`, `endsWith` and `isDigit`. Five solutions spell out `"0123456789"` to recognize a digit, because `number("x")` is an error and not `None`.

### 3. Failure has no shared form

Seven solutions declare their own `type … is Ok(…) | Error(why)`. `Option` can be matched or given a default, but not mapped, so [space-age](../examples/exercism/space-age.floor) needs a whole `match` to divide by a number that might be missing:

```floor error
show Some(3).map(n => n + 1)
```

Seven solutions use `getOr` with a value that can never be used, such as `row.nth(c).getOr(0)`. A reader can't tell that from a real default. *To decide:* a built-in `Result`, `map` and `then` for both, and a lookup that is an error when it misses.

### 4. A rule can't be given an input

A function takes arguments. A rule doesn't: it sees one fixed world. So the ten puzzles solved with rules put a name on every row (`grid("one", rows)`, `tree(g, row, column, height)`), and that `g` is noise in every line:

```floor error
rule longer(words, w) if w in words, len(w) > 3
```

This decides which half of the language you write in. 51 solutions have no rules, actors or facts at all, sometimes only because an exercise starts with an argument. *To decide:* a way to ask a rule about given facts, such as "`change` when the till is this".

### 5. Recursion stops after 850 to 900 calls

There are no loops, and recursion is the natural way to write them. A tail call counts like any other, and the error blames the program: "does it call itself forever?" [prime-factors](../examples/exercism/prime-factors.floor) fails on 93819012551 for this reason. *To decide:* make tail calls free, or raise the limit.

### 6. Every list with positions starts with a helper

Nine solutions pair a list with `range(0, len(xs))`, six of them through their own `numbered` or `indexed`. Others define `windows`, `replace` and `spaces`. *To decide:* add these to `unstable_lists`.

### 7. A pair isn't a type, and a lambda can't open one

`zip` makes pairs, but `[a, b]` is a list of any length. So `fn differ([a, b])` warns that it doesn't handle `[]`, and most of the warnings in this folder are of that kind. A lambda takes only names, so the function also needs a name of its own:

```floor error
show zip([1, 2], [3, 4]).map(([a, b]) => a * b)
```

`xs.map(_ => 0)` isn't accepted either. *To decide:* patterns in lambdas, and a fixed-length list type.

### 8. Two messages in one tick can both pass a check

A handler reads tables as they were when the tick began. A guard such as `if enrolled[self, student] = None` therefore lets the same student in twice, and the second replaces the first:

```floor
relation enrolled(school key, student key, grade)
actor School() {
  pub on add(student, grade) if enrolled[self, student] = None { insert enrolled(self, student, grade) }
  pub on add(_, _) { }
}
spawn @school is School()
scene "Twice" { @school <- add("Jim", 3), @school <- add("Jim", 1) }
test "the second one wins" { expect enrolled(@school, "Jim", 1) }
```

This follows from snapshot reads, but nothing at the guard shows it. [grade-school](../examples/exercism/grade-school.floor) is written this way and passes only because each scene adds one student. The actor's own state would be safe. *To decide:* warn when a handler inserts a row that its own guard looked up.

### 9. Smaller things

- **No constants.** 11 solutions have a function without arguments, such as `fn alphabet() is …`.
- **No "either" pattern.** `match n { 1 | 2 => … }` is an error, so [protein-translation](../examples/exercism/protein-translation.floor) uses guards.
- **Constructors have no order.** `Low < High` is an error, so [poker](../examples/exercism/poker.floor) ranks hands with the bare numbers 0 to 8.
- **Whole-number division** is `floor(a / b)` every time.
- **A function can't build a table.** [word-count](../examples/exercism/word-count.floor) returns a list of pairs. Record fields can't be computed, or start with a capital.
- **Tests can't see `emit`.** [bank-account](../examples/exercism/bank-account.floor) records refusals as facts so that a test can check them.
- **`forall [i, x] in …`** isn't accepted, though `forall i in …` is.
- **`=>` in a handler** needs a record written out, not an `if` or a call that gives one.
- **`\r`, `\u…` and `1e3`** can't be written.

One is a bug. A rule's *variable* is taken for a function of the same name when the checker looks for cycles. This should compile, and does if the variable is renamed:

```floor error
relation worth(letter key, value)
fn points(letter) ! reads is worth[letter].getOr(0)
fact tile("A", 1)
rule worth(letter, points) if tile(letter, points)
```

## Idioms to choose between

I had to pick one of these each time. If a pick is wrong, it's better to say so before more programs copy it.

| Choice | Picked here | The alternative |
|---|---|---|
| Several cases | Clauses: `fn bob(said) if question(said) is …` | One `if … else if`, or one `match`. Clauses repeat the name, but each line stands alone |
| A chain or nested calls | `n.digits().sum()` | `sum(digits(n))`. Chains read well for data and oddly for numbers: `2.pow(3)` |
| A table of values | Facts if it is looked up, a list if its order matters | [allergies](../examples/exercism/allergies.floor) has facts, [secret-handshake](../examples/exercism/secret-handshake.floor) nearly the same thing as a list |
| Asking about an actor | Public state, read by rules | A reply to `sender`, which arrives a tick later and needs an actor to receive it |
| A row in a table | A list, `[value, letters]` | A record, which names its parts but takes more room |

## The five cases that fail

| Exercise | Case | Why |
|---|---|---|
| armstrong-numbers | 2 numbers of more than 30 digits | Numbers are 64-bit floats, and lose digits past about 16 without saying so |
| prime-factors | A six-digit prime factor | [Recursion depth](#5-recursion-stops-after-850-to-900-calls) |
| reverse-string | 2 with combining characters | `split("")` splits by UTF-16 unit, not by visible character |

## What was left out

65 exercises aren't solved. These are expectations, not results:

- **More of the same**, with nothing new to learn expected: affine-cipher, atbash-cipher, bottle-song, complex-numbers, crypto-square, custom-set, darts, difference-of-squares, dnd-character, eliuds-eggs, food-chain, hello-world, high-scores, isbn-verifier, killer-sudoku-helper, line-up, list-ops, matrix, rail-fence-cipher, the four resistor-colors, series, simple-cipher, square-root, strain, sublist, swift-scheduling, transpose, twelve-days.
- **Bigger, and worth trying next:** book-store, camicia, forth, go-counting, ocr-numbers, pov, prism, satellite, sgf-parsing, state-of-tic-tac-toe, zipper.
- **Search.** [zebra-puzzle](../examples/exercism/zebra-puzzle.floor) works, because its clues are written in an order that rules things out early. The same matters for alphametics: `SEND + MORE = MONEY` took 10 seconds with the letters in reading order, and half a second worked column by column by hand. "Order doesn't matter" holds for the answer, not for the wait. See [constraint propagation](relation-roadmap.md#6-constraint-propagation).
- **Needs something Floor lacks:** grains and variable-length-quantity (large whole numbers, bits), nth-prime and palindrome-products (long loops), gigasecond (dates), micro-blog (visible characters), intergalactic-transmission (bits), split-second-stopwatch (time that isn't ticks).
- **About another language's features, or given code to rework:** baffling-birthdays, dot-dsl, error-handling, grep, ledger, lens-person, linked-list, markdown, paasio, parallel-letter-frequency, piecing-it-together, rest-api, simple-linked-list, tree-building.

The 13 exercises that Exercism has deprecated aren't counted.

## How this was checked

Each solution has a few of Exercism's cases as `test`s, which `npm test` and `npm run check` run. All the current cases, without the ones Exercism marks as replaced, were run once with a separate script that isn't in this repository, against [commit b16732a](https://github.com/exercism/problem-specifications/tree/b16732a05e6796c6873c302e6df2a56d5fab140c). Function names and error values are Floor's own, so the script translated them. Where Exercism wants a mapping, `word-count` and `etl` were compared as sorted pairs.

```sh
npm run check -- examples/exercism
npm run floor -- examples/exercism/bowling.floor --test
```

The cases come from Exercism, under the [MIT License](https://github.com/exercism/problem-specifications/blob/main/LICENSE).
