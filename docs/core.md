# A smaller core

Two questions, asked together: **what do the [five examples](purpose.md#five-design-examples) still lack, and what does Floor have too much of?** Each example was taken one step further with the language as it is, and every construct was counted in the 92 example programs (74 exercises and 18 others).

**In short:** all five break down at the same place. Floor describes one world well, but it can't be asked what a slightly different one would do. One addition covers that, and seven things can go.

**Since then:** a test can have [its own setup](language.md#a-setup-of-its-own), and the first six cuts are made ([decisions 19 and 20](relation-roadmap.md#19-a-test-can-have-its-own-setup)). The rest is in [open questions](questions.md). The counts and sketches below are from before.

## What the examples lack

| Example | One step further | What happened |
|---|---|---|
| Dilemma | A tournament: every strategy against every other | [Works](experiments.md#a-tournament) in rules. But the game is then written twice, since the match with actors can't be played ten times over. And a strategy can be given to an actor, but not put in a fact |
| Elections | The smallest election in which plurality fails | [Works](experiments.md#the-smallest-election-that-goes-wrong): five ballots, out of 462 profiles, in under a second. "Now raise A on one ballot" means a second set of facts, and a column for the election in every rule |
| Story | Which scene gets the secret to Dov? | A test can leave a scene out, but not change one or add one. Trying twelve took [a second model](experiments.md#one-row-for-each-world) of the story, as rows |
| Game | How often does a tank beat two scouts? | Works in rules, with a column for the run in every one. With actors, only a host can run it 200 times |
| Puzzle | Take a clue away: is there still one solution? | Counting solutions works. Taking the clue away means editing the program and running it again by hand |

The last column has one cause. **A program is one world with one timeline**, and "what if?" needs another. There were three ways round it: a column for the world in every rule, a second copy of the program, or JavaScript.

Tests show it most. They feel odd because a test can only look at the one story its file tells. Two tests that need different beginnings have to share a timeline, so the exercises with an actor push every case through one list of scenes.

### Built: a test can have its own setup

What is written inside a test is true for that test only. It takes the declarations there already are, so there is no new word:

```floor sketch
test "a full buffer refuses" {
  spawn @b is Buffer(1)
  at 1 { @b <- write("a"), @b <- write("b") }
  expect Buffer.items(@b, ["a"])
}

test "without the clue in the corner there are two answers" {
  without clue(0, 0, _)
  expect count(2)
}

test "Dov hears of it if Ben goes to the harbour" {
  at "Choice" { @ben <- go("harbour") }         // in place of the scene with this name
  expect Character.knows(@dov, true)
}
```

- `fact`, `spawn` and `at` add to the program. A scene with the same name replaces the program's.
- `without` leaves out a scene, as now, or facts.
- The program is run again from the start, as `without` does today. So nothing in a test can touch the real run, and nothing about ticks, rules or actors changes.

### Then: try many

**Since then** this has [a design](try-many.md), which writes it another way. This was the first sketch.

The same, once for each answer to a query, and ask which of them work:

```floor sketch
test "who has to go where" {
  for who in [@ana, @ben, @dov], to in ["village", "harbour", "lighthouse"]
  at "Choice" { who <- go(to) }
  expect [[who, to] where Character.knows(@dov, true)] = [[@ben, "harbour"]]
}
```

| Example | What varies | What is asked |
|---|---|---|
| Dilemma | The two strategies | Who defects first, and the scores |
| Elections | One ballot | Does the winner change? |
| Story | One scene | Does Dov find out? |
| Game | The seed | How often does the tank win? |
| Puzzle | One clue | Is there still one solution? |

This is what [experiments/vary.ts](../experiments/vary.ts) does from outside in 60 lines, and 1,000 runs took it 0.4 s. How the last line is written is the open part. It would also settle three older questions, at least for now: giving a rule an input, asking `why not … assuming …`, and looking for a plan.

### Smaller: a strategy in a fact

`spawn @a is Player(copy)` works, and `fact strategy(copy)` is "Facts can't store functions". So the tournament needs a function that turns `"copy"` into `copy`, with one clause each. **A function with a name could be stored**: it is equal to itself and has an order, by its name. A lambda still couldn't be, because two that look alike can't be compared.

## What Floor has too much of

How many of the 92 programs use each form:

| Job | Ways to write it | Programs | Proposal |
|---|---|---|---|
| Define a relation by rules | `rule r(x) if q` | 32 | Keep |
| | `relation r(x) if q` | 3 | **Cut.** `rule` does the same, also with relations as parameters. `relation` then only says what the columns are |
| | `relation r(x) => e` | 1 | **Cut.** This is `fn` |
| Change an actor's state | `{ n := n + 1 }` | 15 | Keep |
| | `=> { n: n + 1 }` | 8 | **Cut.** It can't also send or emit, so handlers get rewritten when they grow |
| Give the program input | `at 3 { … }` | 9 | **Merge** into one: `at 3 { … }`, or `at "The storm" { … }` in the order written |
| | `scene "The storm" { … }` | 11 | The word goes |
| Show something | `watch query` | 16 | **Merge** into `show`, which takes a value or a query |
| | `show expr` | 4 | |
| Say when a test should hold | `at 3`, `at "name"` | 13 | Keep, and let the tick be a variable: `at t` |
| | `always`, `eventually` | 2 | Keep |
| | `by 6` | 1 | **Cut.** `at t, t <= 6` |
| | `leads to … within`, `only after` | 2 | **Cut.** `at t` says it |
| Ask about the past | `prev`, `once` | 6, 2 | Keep |
| | `historically`, `since` | 1 each | **Cut.** Both can be written with `prev`, in two rules |
| Write all of it | Nine notations | One, in all 92 | **One notation.** See below |

After this `=>` means one thing, "gives", in a lambda and in a `match`. Today it has four uses.

**Two that hide something.** They matter more than their number:

- **A name changes what is allowed.** `at 1 { insert log(…) }` may change facts, and `scene "x" { insert log(…) }` may not. Using a scene also makes every handler in the program keep to rows of its own. Nobody would guess that from a name. **Settled since:** [tables belong to actors](language.md#who-may-change-what), whatever a block is called.
- **`Class.field(x, v)`, `rel(x, v)`, `rel[x]` and `r.field`** all read something. The first two are the same thing, a relation, and are fine. But `rel[x]` gives `Some(v)`, `r.field` gives `v`, and `@ana.mood` is an error that has to be explained.

**The notations are the heaviest part**, though they add nothing to a program. Every new form has to be designed, printed and tested in all nine, and a reader who searches for help finds nine languages. They did their job, which was to choose one. The suggestion is to keep the layer that makes them possible, stop extending the other eight, and teach one. **Settled since:** [decision 23](relation-roadmap.md#23-one-notation).

**What stays, though it looks like repetition:**

- Clauses, `match` and `if`. Everyone who programs knows them, and each reads best somewhere.
- `xs.map(f)` and `[f(x) for x in xs]`. A comprehension also reads facts, and that is where Floor's halves meet.
- `f(x)` and `x.f()`, `friends(a, b)` and `a.friends(b)`. One idea, used everywhere.
- `never`, `warn` and `when`. They look alike because they are the same query with three outcomes.

## The core that is left

| | |
|---|---|
| **Values** | numbers, texts, lists, records, types with choices, functions |
| **Compute** | `fn`, `let`, `match` |
| **Know** | `relation`, `fact`, `rule`, and one query language |
| **Change** | `actor`, `state`, `on`; `:=`, `insert`, `delete`, `<-`, `emit` |
| **React** | `when`, `never`, `warn` |
| **Try** | `at`, `show`, `test` |

Six lines, each with one job. A concept that fits none of them needs a good reason.
