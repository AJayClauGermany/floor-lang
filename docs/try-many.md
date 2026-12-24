# Trying many

**A design, not in the language yet.** It answers [question 1.1](questions.md#1-what-the-five-examples-need): can a test try many cases, and say which of them work?

**In short:** let a test ask a query *in another world*, the way it can already ask one at another tick. One new form, `q given { … }`, where the braces hold [the setup a test can have today](language.md#a-setup-of-its-own):

```floor sketch
expect knows(@dov, _) at 4                                               // at another tick
expect knows(@dov, _) given { at "Ben comes to help" { @ana <- go("harbour") } }   // in another world
```

Nothing else is new. *All of them*, *some*, *which* and *how many* are what `forall`, a query, a comprehension and `len` say already.

The blocks marked *proposed* below don't run yet. Their answers do: [a prototype](../experiments/given.ts) runs each world separately, and [a test](../tests/given.test.ts) checks every answer given here.

## The five examples

Each has a program that runs today, and one question that it can't be asked.

### Puzzle: is every clue needed?

```floor
// A small sudoku: 1 to 4 once in each row, column and quarter.
fact clue(0, 0, 1), clue(0, 1, 2), clue(1, 1, 4), clue(2, 0, 2), clue(2, 3, 3), clue(3, 3, 1)

fn orders([]) is [[]]
fn orders(xs) is [[x, ...rest] for x in xs, rest in orders(xs.filter(y => y != x))]
let rows is orders([1, 2, 3, 4])
fn apart(a, b) is a.zip(b).all(([x, y]) => x != y)
fn quarters(a, b) is len((a.take(2) ++ b.take(2)).unique()) = 4

rule row(r, xs) if r in range(0, 4), xs in rows, forall clue(r, c, v) { xs.nth(c) = Some(v) }
rule answer([a, b, c, d]) if
  row(0, a), row(1, b), apart(a, b), quarters(a, b),
  row(2, c), row(3, d), apart(c, d), quarters(c, d),
  apart(a, c), apart(a, d), apart(b, c), apart(b, d)
rule answers(n) if n = len([g for answer(g)])

test "one answer" { expect answers(1) }
```

*Proposed:*

```floor sketch
test "every clue is needed" {
  expect forall clue(r, c, v) { answers(n) given { without clue(r, c, v) }, n > 1 }
}
```

It fails, and a `forall` that fails already names the case: `it isn't so for r = 0, c = 1, v = 2`. The other five are needed.

### Story: which scene gets the secret to Dov?

With [The Lighthouse](../examples/05-story.floor) as it is. *Proposed:*

```floor sketch
test "who has to go where" {
  expect [[who, to] for Character(who), to in ["village", "harbour", "lighthouse"],
      knows(@dov, _) given { at "Ben comes to help" { who <- go(to) } }]
    = [[@ana, "harbour"], [@ben, "lighthouse"], [@cara, "harbour"], [@cara, "village"], [@dov, "lighthouse"]]
}
```

Twelve worlds, and the five that work. [A model of the story, written by hand as rows](experiments.md#one-row-for-each-world), gave the same five and took 25 lines.

### Dilemma: who defects first, and who wins?

```floor
// What each strategy does next, having seen the other's moves, oldest first.
fn choose("copy", seen) is seen.last().getOr("C")
fn choose("grudge", seen) is if seen.contains("D") then "D" else "C"
fn choose("sly", seen) is if len(seen) = 2 then "D" else seen.last().getOr("C")
fn choose(_, _) is "D"
fact strategy("copy"), strategy("grudge"), strategy("sly"), strategy("mean")

fn payoff("C", "C") is 3
fn payoff("C", "D") is 0
fn payoff("D", "C") is 5
fn payoff(_, _) is 1

actor Player(strategy) {
  pub state score is 0
  pub state move is choose(strategy, [])
  state seen is []
  pub relation turn(round, mine, theirs)
  pub on play(other, rounds) {
    for Player.move(other, theirs), len(seen) < rounds {
      insert turn(len(seen) + 1, move, theirs)
      score := score + payoff(move, theirs)
      seen := seen ++ [theirs]
      move := choose(strategy, seen)
      self <- play(other, rounds)
    }
  }
}
// Whoever is there plays whoever else is.
at 1 { for Player(p), Player(q), p != q { p <- play(q, 10) } }
rule unprovoked(p, r) if Player.turn(p, r, "D", _), not (Player.turn(p, s, _, "D") and s < r)

test "copy against sly" {
  spawn @a is Player("copy")
  spawn @b is Player("sly")
  expect unprovoked(@b, 3), not unprovoked(@a, _)
}
```

*Proposed:*

```floor sketch
test "copy is nice, whoever it meets, and earns the most" {
  expect forall strategy(t) { not unprovoked(@a, _) given { spawn @a is Player("copy")  spawn @b is Player(t) } }
  expect [[sum([n for strategy(t), Player.score(@a, n) given { spawn @a is Player(s)  spawn @b is Player(t) }]), s] for strategy(s)].sort()
    = [[52, "mean"], [66, "sly"], [86, "grudge"], [95, "copy"]]
}
```

These are the totals of [the tournament in rules](experiments.md#a-tournament). There the game had to be written a second time, without actors. Here the match is the only one.

### Elections: does it pay to vote for someone else?

```floor
// Most first places wins. A tie goes to the first in the alphabet.
relation ballot(voter: Number key, order: [String])
fact ballot(1, ["Bea", "Ash", "Cy"]), ballot(2, ["Bea", "Ash", "Cy"]), ballot(3, ["Bea", "Cy", "Ash"])
fact ballot(4, ["Ash", "Cy", "Bea"]), ballot(5, ["Ash", "Bea", "Cy"])
fact ballot(6, ["Cy", "Ash", "Bea"]), ballot(7, ["Cy", "Ash", "Bea"])

fn orders([]) is [[]]
fn orders(xs) is [[x, ...rest] for x in xs, rest in orders(xs.filter(y => y != x))]
fn above([x, ...rest], a, b) is if x = a then a != b else if x = b then false else above(rest, a, b)
fn above([], _, _) is false

rule firsts(c, len([v for ballot(v, [c, ..._])])) if c in ["Ash", "Bea", "Cy"]
rule elected(c) if [[_, c], ..._] = [[-n, d] for firsts(d, n)].sort()

test "Bea wins, with three first places" { expect elected("Bea") }
```

*Proposed:*

```floor sketch
test "two voters would do better by not saying what they think" {
  expect [voter for ballot(voter, honest), other in orders(["Ash", "Bea", "Cy"]), elected(now_wins),
      elected(would_win) given { without ballot(voter, _)  fact ballot(voter, other) },
      above(honest, would_win, now_wins)].unique() = [6, 7]
}
```

This is the one that decides between the designs. It asks about **two worlds at once**: who wins now, and who would win then.

### Game: how strong does the tank have to be?

```floor
// A tank against two scouts. Everyone still standing fires each turn, at the first enemy.
from unstable_random use roll
relation seed(n: Number)

actor Unit(pub side: String, power: Number, armour: Number) {
  pub state health is armour
  pub on fire(turn) {
    // Unit.health is from before this turn, so that nobody gains by being first
    for seed(s), Unit.health(self, h), h > 0, [target, ..._] = [e for standing(e, x), x != side].sort() {
      target <- hit(roll(power, [s, turn, self]))
    }
  }
  pub on hit(n) { health := max(0, health - n) }
}
rule standing(u, side) if Unit.side(u, side), Unit.health(u, h), h > 0
rule won(side) if standing(_, side), forall standing(_, x) { x = side }

spawn @scout1 is Unit("blue", 5, 9)
spawn @scout2 is Unit("blue", 5, 9)
at 1 { }
when now(t), not won(_), standing(u, _) { u <- fire(t) }

test "a weak tank loses" {
  spawn @tank is Unit("red", 10, 5)
  fact seed(1)
  expect won("blue")
}
```

*Proposed:*

```floor sketch
test "it takes about 30 armour to win more often than not" {
  expect [[armour, len([s for s in range(0, 100), won("red") given { spawn @tank is Unit("red", 10, armour)  fact seed(s) }])] for armour in [20, 25, 30]]
    = [[20, 8], [25, 31], [30, 61]]
}
```

The seeds are in the test, so the count is the same each time. It says what happened in these hundred games. It is an estimate of anything else.

## Three ways to write it

The story again, in the two other forms worth considering.

**A. A test with cases.** `for` at the start, and every `expect` has to hold in each case:

```floor sketch
test "nowhere else will do for Ben" {
  for to in ["village", "harbour"]
  at "Ben comes to help" { @ben <- go(to) }
  expect not knows(@dov, _)
}
```

**B. A test with cases that keeps rows.** What is worth knowing about each run becomes a row, and the rest of the test asks about the rows:

```floor sketch
test "who has to go where" {
  for Character(who), to in ["village", "harbour", "lighthouse"] {
    at "Ben comes to help" { who <- go(to) }
    rule works(who, to) if knows(@dov, _)
  }
  expect [[who, to] for works(who, to)] = [[@ana, "harbour"], …]
}
```

| | A. Cases | B. Rows | C. `given` |
|---|---|---|---|
| Is it so in all of them? (puzzle, dilemma) | **Yes**, shortest | Yes, in two steps | Yes, `forall` |
| Which, or how many? (story, game) | No | Yes | Yes, a comprehension or `len` |
| Two worlds compared (elections) | No | Yes: the program's own rows are there too | Yes, next to each other |
| Several questions about the same worlds | Yes | **Yes**, written once | The setup is written again (the run is shared) |
| New things to learn | `for` in a test | `for` and `rule` in a test, and what is inside or outside | One word after a query |
| Works outside a test | No | No | Yes: [the console](#what-else-it-settles) |

**Suggestion: C.** It is the smallest, and the only one that combines with everything else. A can't ask three of the five questions. B can ask all of them, and is the one to come back to if tests end up repeating the same long setup.

## What it means

- **`q given { … }` is `q`, asked at the end of another run**: this test's program with that setup on top, run again from the start. With a tick, `q at t given { … }`, it is asked at that tick of that run.
- **It belongs to the one query before it.** `clue(r, c, v), answers(n) given { … }` takes the clue from here and the answers from there. For more, use brackets: `(p(x) and q(x)) given { … }`.
- **Names work as in any query.** What the setup uses has to get a value from the rest of the query, like the names in a condition: one world for each value. What `q` finds comes out: `answers(n) given { … }, n > 1`. A name that nothing gives a value is an error.
- **A setup is what it is today:** `fact`, `spawn`, `at` and `without`. There is no `given` inside another.
- **A comprehension in a test can say `at` and `given`.** It can't say `at` today. *Which* and *how many* need it.
- **A world that breaks isn't a "no".** If a run stops with an error or at a limit, the `expect` fails and says for which case. Otherwise a count would quietly be too low.
- **Not in rules.** A rule that asked about another run would start one at every tick, and each of those would start more. A test looks at runs that are over.
- **A failure can be replayed.** It names the case, and prints the setup with its values, to paste into a test of its own.

## What it costs

Each world is a run. With the prototype, which compiles the program again for every world:

| Example | Worlds | Compiling | Running |
|---|---:|---:|---:|
| Puzzle | 6 | 0.11 s | 0.04 s |
| Story | 12 | 0.67 s | 0.12 s |
| Dilemma | 16 | 0.20 s | 0.07 s |
| Elections | 42 | 0.24 s | 0.02 s |
| Game | 300 | 3.7 s | 0.5 s |

So the values should go in when a run starts, with one program compiled for each `given`. That leaves 10 ms a world or less. The work is in `without clue(r, c, v)`, which picks its facts when compiling today.

**A limit of 1,000 worlds a test**, which a host can change, counted before any of them runs: "this asks about 4,096 worlds". It never tries only some of them.

**It is not a search.** Every case is run in full, and nothing is learned from one about the next. Three free scenes in the story are 1,728 worlds, and four are 20,736. Beyond that, [finding a plan](questions.md#3-later) is its own question.

The size is M: a form after a query in the parser and printer, worlds in the [evaluator for `at`](../src/lang/semantics/moments.ts), which already joins queries over several ticks, and values that go in at the start.

## What else it settles

- **"What if?" in the console**, [question 3.2](questions.md#3-later): `knows(@dov, s) given { … }` in the playground, and `why not` in front of it. It is the same form, and a step of its own after tests.
- **`without … { expect … }` can go.** It is `expect … given { without … }`. The examples use it four times. That leaves one way to ask about another world.
- **An input for a rule**, [question 3.1](questions.md#3-later), for tests: `solution(x) given { fact puzzle("…") }`.

## What it doesn't

**A scene that is rejected can't be seen.** "Which scenes keep the story consistent *and* reach the ending?" needs both halves. When a `never` rejects a tick, the test sees the tick before it, as if nothing had been tried. No `expect` can ask, with or without `given`. A relation like [`received` and `emitted`](language.md#events) would do: `rejected(message)`, for tests only, at the tick it happened. (S)

**Strategies are still names in a text.** `choose("copy", seen)` would be `copy(seen)` if [a fact could hold a function with a name](questions.md#1-what-the-five-examples-need).

## To decide

1. **The form:** `given`, as here? Or A or B?
2. **The word:** `given` is what [Gherkin](https://cucumber.io/docs/gherkin/reference/) calls the setup of a test. But probability uses it for what is *observed*, and this *changes* something. `with { … }` has no such trouble, and reads worse with `without` inside it. *Suggestion:* `given`.
3. **Cut `without … { expect … }`** once this is there? *Suggestion:* yes.
4. **`rejected(message)` in tests?** *Suggestion:* yes, with this. The story needs it.
