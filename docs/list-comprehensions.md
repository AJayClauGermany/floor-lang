# List comprehensions keep order and repeats

**Status: decided and implemented (option A), December 2026.** This records why. [The reference](language.md#queries) says what the language does now, and [the tests](../tests/comprehensions.test.ts) check it. "Today" below means before the change. It follows from [writing Exercism's exercises in Floor](exercism.md), and the [last part](#other-changes-the-solutions-suggest) covers what else they suggest, which is still open.

To see those other suggestions in the playground's editor:

```sh
npx vite experiments/preview
```

## The question

What does someone who doesn't know Floor expect this to give?

```floor sketch
test "today" {
  expect [x for x in [3, 1, 3]] = [1, 3]
  expect [c for c in "hello".split("")].join() = "ehlo"
}
```

Most will say `[3, 1, 3]` and `"hello"`. A comprehension gives one element for each distinct solution, sorted. That is right for facts, which have no order or repeats. A list has both, and loses them without a word. A `for` block does the same: told `["R", "A", "A", "L"]`, a robot does `A`, `L`, `R` (*tested*).

## The rule

> **A list gives every element, in order. Facts come sorted, each once.** With several sources, the first one written changes slowest.

There is no new notation, and no special case for mixing the two:

```floor sketch
[x for x in [3, 1, 3]]                              // [3, 1, 3]
[who for owns(who, _)]                              // ["al", "bo"], as today
[[who, job] for owns(who, "car"), job in ["wash", "drive"]]
// [["al", "wash"], ["al", "drive"], ["bo", "wash"], ["bo", "drive"]]
```

To drop repeats or sort, say so: `xs.unique()`, `xs.sort()`.

What it gains (*tested*):

- **Three laws that a reader already assumes.** `[x for x in xs]` is `xs`, `[f(x) for x in xs]` is `xs.map(f)`, and `[x for x in xs, p(x)]` is `xs.filter(p)`. None of them holds today.
- **Pairs open where they are used.** `[a * b for [a, b] in zip(xs, ys)]` becomes safe, so a helper function with a name isn't needed.
- **`[1 for _ in xs]` counts elements.** Today it is always `[1]`, unless `xs` is empty.

## What it would change

The prototype rewrites each `x in xs` to carry the element's position, then runs today's Floor. With it on:

| | Result |
|---|---|
| 175 programs in the README, docs, examples and tutorial | 3 change: `perfect-numbers`, `word-count`, and the block in [exercism.md](exercism.md#1-a-comprehension-over-a-list-wasnt-a-list-comprehension) that shows today's behaviour |
| The other tests | 1 more fails, on the wording of an error that the rewrite itself changes. (This leaves out the check that `src/` never imports an experiment, which this trial had to do) |
| Comprehensions over facts (52 of 87) | None change |

`perfect-numbers` and `word-count` relied on repeats being dropped, and would say `unique`. Five solutions get simpler. Here is `robot-simulator`, now and then:

```floor sketch
for [i, letter] in zip(range(0, len(instructions)), instructions.split("")) { self <- step(letter) }

for letter in instructions.split("") { self <- step(letter) }
```

The seven rewritten solutions are now the ones in [examples/exercism](../examples/exercism).

## What it costs

**The order of a query's items would matter in one more case.** `x in xs` gives `x` its values if nothing before it has. Otherwise it asks whether `x` is in the list. So these would differ in repeats, and today they don't (*tested*):

```floor sketch
[x for x in [2, 1, 2], good(x)]    // [2, 1, 2]: go through the list, keep the good ones
[x for good(x), x in [2, 1, 2]]    // [1, 2]: go through the good ones, keep those in the list
```

Each reads correctly from left to right, but [the reference](language.md#queries) says that order doesn't matter. It would still hold for rules, `when`, checks and watches, whose answers are sets. For a list, today's order already decides the sorting. No program in the repository has the second form.

**A sum can change without an error**, in a program that relied on repeats being dropped: `sum([x for x in [2, 2, 2]])` goes from 2 to 6. For one release, a hint marks each sum or count over a list that isn't known to be free of repeats.

**How it works:** each `x in xs` that goes through a list carries the element's position as a hidden variable (`Interp.places`). Solutions were already told apart and sorted by their variables, so nothing else had to change, and incremental aggregates over facts and a list count the same way. `or`, `forall` and `not (…)` are compiled to comprehensions over lists, and keep their meaning.

## The alternatives

| | A. One rule for each source | B. Two notations | C. A warning |
|---|---|---|---|
| Lists | `[x for x in xs]`, in order | the same | sorts and drops repeats, and the editor says so |
| Facts | `[who for owns(who, _)]` | `[who where owns(who, _)]` | `[who for owns(who, _)]` |
| Can a reader tell which it is? | By `in` | By the word | By `in`, once they know |
| Existing programs | 2 to fix | All 52 comprehensions over facts to rewrite | None |
| Both sources in one | Works | Which word? | Works, sorted |

**Recommended: A**, because the expected reading becomes the right one. B is clearer about which half of the language you are in, but the editor can show that without new syntax: colour `for` as functional when it goes through a list and as logic when it goes through facts.

This didn't reopen [decision 5](relation-roadmap.md#5-comprehensions-aggregation-and-evidence-identity), which keeps one element per distinct answer for relations. That stays.

## What was decided

1. **A is the direction.**
2. **`for` blocks change with it**, or the same words would mean two things.
3. **`x in xs` reads left to right.** The alternative was that a list always repeats, even as a test, so that `x in stop_words` would count a word twice if the list has it twice.

**Later: more kinds of collection.** Lists and relations are two corners of a square. A collection can keep an order or not, and allow repeats or not:

| | Keeps repeats | Each element once |
|---|---|---|
| **Keeps an order** | A list | A unique list: `xs.unique()` gives one, but it is an ordinary list, so nothing keeps it unique |
| **No order** | A bag. Floor has none: name the column that tells rows apart ([decision 12](relation-roadmap.md#12-defaults-that-now-stand)) | A set: a relation with one column |

What a comprehension gave before was a fifth thing, a sorted list without repeats: a set, written down. Whether sets and unique lists become types of their own is open. Nothing here stands in the way: a set would go through its elements as a relation does, sorted and each once.

## Other changes the solutions suggest

In the order I would do them. The preview shows those marked *shown*, before and after.

| | Change | Why | Size |
|---|---|---|---|
| 1 ✓ | **Fix the false cycle error**: a rule variable is taken for a function of the same name | [A bug](exercism.md#9-smaller-things), so there is nothing to design | Small |
| 2 | **Text and list helpers**: `chars digit replace repeat pad_left pad_right numbered windows` (*shown*) | `split("")` is in 30 of 74 solutions, and six write their own `numbered` | A library. [A draft](../experiments/library/text-and-lists.floor) works today |
| 3 | **`and_then` and `map` for options, and a shared `Result`** (*shown*) | Seven solutions declare the same `Ok \| Error` type | `and_then` is in the draft. `map` needs the built-in one to accept options |
| 4 | **Free tail calls**, or a higher limit. (An error that names the limit is done) | Loops stop after 850 to 900 steps, and the message blames the program | Medium, in the interpreter |
| 5 | **Warn when a handler inserts a row that its own guard looked up** | [Two messages in one tick can both pass](exercism.md#8-two-messages-in-one-tick-can-both-pass-a-check), and nothing shows it | Small, a check |
| 6 | **Either patterns**: `"UUU" \| "UUC"` (*shown*) | Guards with `contains` hide what is really a table | Small, notation |
| 7 | **Constants**: `let alphabet is …` (*shown*) | 11 solutions use a function without arguments | Small, notation |
| 8 | **Patterns in lambdas**: `([x, y]) => x != y` (*shown*) | Clauses, `match` and `for` take them already. Less needed if A is accepted | Small, notation |
| 9 | **Rules with an input** (*shown*, as a direction only) | Ten puzzles carry a name through every row, because rules see one fixed world | Large. Needs its own design, beside [hypothetical worlds](relation-roadmap.md#4-hypothetical-worlds) |

1 is done, and the rest are among the [open questions](questions.md#1-everyday-programs). 1 to 5 add no syntax. 6 to 8 each make one more form legal, so they are worth deciding together.
