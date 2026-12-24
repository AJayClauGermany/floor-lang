# What the design examples showed

[The purpose of Floor](purpose.md#recommended-priorities) proposes experiments, and the [roadmap](relation-roadmap.md) leaves some comparisons open. These are the ones that needed no decision, with what came out. Nothing here changed the language.

Every Floor program below is checked with the documentation, and its tests have to pass. [tests/experiments.test.ts](../tests/experiments.test.ts) checks the rest. The host code is in [experiments/](../experiments/README.md).

| Question | Answer |
|---|---|
| Can a counterexample be found and replayed with ordinary rules? | Yes, for [a repeated game](#who-defected-first), [a strategy that fails late](#a-strategy-that-fails-late) and [elections](#a-voting-rule-that-passes-over-the-favourite). |
| How far do rules alone go? | Through [a tournament](#a-tournament), and [every election](#the-smallest-election-that-goes-wrong) of up to five ballots. |
| Does varying one input need anything new? | [No](#varying-one-input). `runUntil` and one compiled program are enough. |
| Does counting rows need its own notation, for speed? | [No](#counting-ballots). Rows are quick to change. Counts per kind are quick at any size. |
| Can a scenario be a row instead of a run? | [Yes](#one-row-for-each-world), and it agrees with replaying the story, also when looking for a missing scene. It has to be written as a model of its own, though. |
| What does news that arrives late do? | [The right thing](#news-that-arrives-late), if a report says what time it is about. |
| Does array programming explain alternatives? | [Mostly](parallel-values.md#compared-with-array-programming): alternatives are named axes, but conditions make the array ragged. |

## Counterexamples

### Who defected first

Both players of [the dilemma](../examples/12-dilemma.floor) score 15, and the score can't say that only Bob defected without being provoked. One row for each move can. The row is written where the move is played, because `move` already holds the next one when the tick ends.

```floor
fn payoff(mine, theirs) is
  if mine = "C" then (if theirs = "C" then 3 else 0)
  else (if theirs = "C" then 5 else 1)

actor Player(opening) {
  pub state move is opening
  pub state score is 0
  state played is 0
  // one row for each move: against whom, in which round, and what they saw
  pub relation turn(opponent, round: Number, move: String, seen: String)
  pub on play(other, remaining) {
    for Player.move(other, seen), remaining > 0 {
      score := score + payoff(move, seen)
      played := played + 1
      insert turn(other, played, move, seen)
      if remaining > 1 {
        move := seen
        self <- play(other, remaining - 1)
      }
    }
  }
}
spawn @alice is Player("C")
spawn @bob is Player("D")
at 1 { @alice <- play(@bob, 6), @bob <- play(@alice, 6) }

rule provoked(p, q, r) if Player.turn(p, q, r, _, _), Player.turn(p, q, s, _, "D"), s < r
rule niceness_gap(p, q, r) if Player.turn(p, q, r, "D", _), not provoked(p, q, r)
show niceness_gap(p, q, r)

test "the same score, and only Bob defected first" {
  expect Player.score(@alice, 15), Player.score(@bob, 15)
  expect always not niceness_gap(@alice, _, _)
  expect niceness_gap(@bob, @alice, 1)
  expect not niceness_gap(@bob, _, r), r > 1
}
```

The same move twice is two rows, since the round is in the row. A tick that is rejected writes none.

This is a measurement, so it isn't a `never`: rolling the round back would change the game.

### A strategy that fails late

A match only tests a strategy against one opponent. Keep the choice in a function, and every history up to a length can be a row:

```floor
// What each strategy does next, having seen these moves of its opponent, oldest first.
fn choose(strategy, seen) is match strategy {
  "copy" => if seen = [] then "C" else getOr(last(seen), "C"),
  "grudge" => if contains(seen, "D") then "D" else "C",
  "sly" => if len(seen) = 2 then "D" else getOr(last(seen), "C"),
  _ => "C",
}
fact strategy("copy"), strategy("grudge"), strategy("sly")

// Everything an opponent can have done in fewer than 6 rounds, including nothing yet.
rule history([]) if true
rule history([m, ...h]) if history(h), len(h) < 5, m in ["C", "D"]

rule niceness_gap(s, h) if strategy(s), history(h), choose(s, h) = "D", not contains(h, "D")
rule nice(s) if strategy(s), not niceness_gap(s, _)
show niceness_gap(s, h)

test "sly defects unprovoked in round 3, and only there" {
  expect 63 = len([h for history(h)])
  expect nice("copy"), nice("grudge"), not nice("sly")
  expect niceness_gap("sly", ["C", "C"])
  expect 1 = len([h for niceness_gap("sly", h)])
}
```

`niceness_gap("sly", ["C", "C"])` is the failing prefix: two rounds of cooperation, then a defection. That is every opponent of fewer than 6 rounds, and says nothing about round 7. The histories double with each round, so this reaches about 15 rounds (1.4 seconds). A search over lists isn't narrowed; only one over whole numbers is.

### A tournament

Every strategy against every other, for ten rounds. There are no actors: a row holds what both have played so far, and a rule adds a round.

```floor
fn choose("copy", _, theirs) is theirs.last().getOr("C")
fn choose("grudge", _, theirs) is if theirs.contains("D") then "D" else "C"
fn choose("sly", _, theirs) is if len(theirs) = 2 then "D" else theirs.last().getOr("C")
fn choose(_, _, _) is "D"
fact strategy("copy"), strategy("grudge"), strategy("sly"), strategy("mean")

fn payoff("C", "C") is 3
fn payoff("C", "D") is 0
fn payoff("D", "C") is 5
fn payoff(_, _) is 1

rule game(a, b, [], []) if strategy(a), strategy(b)
rule game(a, b, mine ++ [choose(a, mine, theirs)], theirs ++ [choose(b, theirs, mine)]) if
  game(a, b, mine, theirs), len(mine) < 10
rule score(a, b, sum(mine.zip(theirs).map(([x, y]) => payoff(x, y)))) if game(a, b, mine, theirs), len(mine) = 10
rule total(a, sum([s for score(a, b, s)])) if strategy(a)
rule winner(a) if total(a, s), s = max([t for total(_, t)])

test "copying wins, though it never beats anyone" {
  expect winner("copy"), total("copy", 95), total("grudge", 86), total("sly", 66), total("mean", 52)
  expect [a for score("copy", a, s), score(a, "copy", t), s > t] = []
}
```

This is the shortest form of the game, and it shares nothing with [the match between actors](../examples/12-dilemma.floor) but the payoffs. [A smaller core](core.md#what-the-examples-lack) asks how to write it once.

### A voting rule that passes over the favourite

```floor
// How many voters share each order of preference.
relation votes(profile: String, order: [String], n: Number)
fact votes("seven", ["A", "B", "C"], 3), votes("seven", ["B", "C", "A"], 2), votes("seven", ["C", "B", "A"], 2)

// One row for each ballot, so that two alike are still two.
rule ballot(p, [order, k], order) if votes(p, order, n), k in range(0, n)
rule rank(p, b, c, i) if ballot(p, b, order), i in range(0, len(order)), nth(order, i) = Some(c)
rule candidate(p, c) if rank(p, _, c, _)

rule prefer(p, a, b, len([1 for rank(p, v, a, i), rank(p, v, b, j), i < j])) if candidate(p, a), candidate(p, b), a != b
rule beats(p, a, b) if prefer(p, a, b, n), prefer(p, b, a, m), n > m
rule beats_all(p, a) if candidate(p, a), forall candidate(p, b), b != a { beats(p, a, b) }

// Two ways to choose. A tie elects everyone in it.
rule firsts(p, c, len([1 for rank(p, v, c, 0)])) if candidate(p, c)
rule plurality(p, c) if firsts(p, c, n), n = max([m for firsts(p, _, m)])
rule points(p, c, sum([2 - i for rank(p, v, c, i)])) if candidate(p, c)
rule borda(p, c) if points(p, c, n), n = max([m for points(p, _, m)])

// The Condorcet criterion, for any way to choose: who should have won, and didn't.
rule condorcet_gap(winner, p, c) if beats_all(p, c), not winner(p, c)

test "plurality can pass over a candidate who beats everyone" {
  expect prefer("seven", "B", "A", 4), prefer("seven", "B", "C", 5)
  expect beats_all("seven", "B")
  expect plurality("seven", "A"), not plurality("seven", "B")
  expect condorcet_gap(plurality, "seven", "B")
  expect not condorcet_gap(borda, "seven", _)
}
```

A beats nobody and wins, with three first places out of seven. `condorcet_gap` takes any relation that elects someone, so the same property tests both rules. Finding no gap in Borda here is one profile, not a proof: Borda has gaps on others.

`rank(p, v, c, 0)` names the ballot `v`. With `_` in its place, equal ballots would count once.

### The smallest election that goes wrong

The seven ballots above were made up to fail. Listing every election of up to five ballots finds the smallest that does. A profile is a list of orders by number, sorted, so that the same ballots in another order aren't counted again.

```floor
let orders is [["A", "B", "C"], ["A", "C", "B"], ["B", "A", "C"], ["B", "C", "A"], ["C", "A", "B"], ["C", "B", "A"]]
fn order(i) is orders.nth(i).getOr([])
rule profile([]) if true
rule profile([i, ...rest]) if profile(rest), len(rest) < 5, i in range(0, 6), i <= rest.first().getOr(5)

fn above([x, ...rest], a, b) is if x = a then true else if x = b then false else above(rest, a, b)
fn above([], _, _) is false
fn firsts(p, c) is len(p.filter(i => order(i).first() = Some(c)))
fn prefer(p, a, b) is len(p.filter(i => order(i).above(a, b)))

fact candidate("A"), candidate("B"), candidate("C")
rule plurality(p, c) if profile(p), candidate(c), forall candidate(d) { firsts(p, c) >= firsts(p, d) }
rule beats_all(p, c) if profile(p), candidate(c), forall candidate(d), d != c { prefer(p, c, d) > prefer(p, d, c) }
rule gap(p, c) if beats_all(p, c), not plurality(p, c)

test "five ballots are enough, and four aren't" {
  expect 462 = len([p for profile(p)])
  expect 5 = min([len(p) for gap(p, _)])
  expect gap([0, 0, 3, 5, 5], "B")     // first places: A 2, B 1, C 2
}
```

This covers every election of up to five ballots over three candidates, with a tie electing everyone in it. It says nothing about six.

### More support can lose

A property can also compare two elections. More support should never make a winner lose, but in a runoff it can:

```floor
fn top(order, left) is getOr(first(filter(order, c => contains(left, c))), "")
fn tally(ballots, c, left) is sum(map(ballots, b => if top(b.order, left) = c then b.n else 0))
// Whoever has the fewest first places goes, until one is left.
fn runoff(ballots, left) is
  if len(left) <= 1 then left
  else let fewest is min(map(left, c => tally(ballots, c, left)))
  in runoff(ballots, filter(left, c => tally(ballots, c, left) > fewest))

relation votes(profile: String, order: [String], n: Number)
fact votes("before", ["A", "B", "C"], 6), votes("before", ["C", "A", "B"], 5), votes("before", ["B", "C", "A"], 4), votes("before", ["B", "A", "C"], 2)
// The last two voters move A up, and change nothing else.
fact votes("after", ["A", "B", "C"], 8), votes("after", ["C", "A", "B"], 5), votes("after", ["B", "C", "A"], 4)
fact raised("before", "after", "A")

rule elected(p, c) if votes(p, _, _), c in runoff([{ order: o, n: n } for votes(p, o, n)], ["A", "B", "C"])
rule monotonicity_gap(p, q, c) if raised(p, q, c), elected(p, c), not elected(q, c)

test "in a runoff, more support can make the winner lose" {
  expect elected("before", "A"), elected("after", "C")
  expect monotonicity_gap("before", "after", "A")
}
```

## Varying one input

[experiments/vary.ts](../experiments/vary.ts) is a host of 60 lines. It compiles [a match](../experiments/match.floor) once, starts a new runtime for each case, and sends it that case's messages. Each run stops when `unprovoked(who, round)` has an answer, and says how it ended.

| Changed from two copying players that open with C | Ended | First unprovoked defection |
|---|---|---|
| Nothing | `idle` | |
| Bob holds a grudge | `idle` | |
| Bob is sly | `match` | Bob, round 3 |
| Bob always defects, but opens with C | `match` | Bob, round 2 |
| Bob opens with D | `match` | Bob, round 1 |
| Alice opens with D | `match` | Alice, round 1 |
| Bob is sly, with a budget of 3 ticks | `limit` | |

- **Only `match` says something about the question.** `idle` and `limit` say that this run had no answer as far as it went.
- **A run is its messages.** Sending them again gave the same history, so a failing case can be kept as data.
- **Grouping hides things.** The two mixed openings end 15 to 15 and fall in one group by score, but in two by who defected first.

**What a run costs.** 1,000 separate runs of six rounds took 0.4 s with one compiled program. Keeping every tick costs memory in proportion:

| Rounds | Ticks kept | Time | Memory |
|---:|---:|---:|---:|
| 50 | 53 | 7 ms | 0.6 MB |
| 200 | 203 | 25 ms | 3.2 MB |
| 800 | 803 | 157 ms | 19 MB |

That is 10 to 25 KB a tick here, where each player also carries a list of all it has seen. A batch of short runs doesn't need another way to store history. A service that runs for weeks would.

## Counting ballots

Three ways to keep the same ballots over four candidates, each asked for first places, all twelve head-to-head counts and the winners. They agreed with a direct tally in JavaScript on 0 to 301 ballots, with equal ballots and ties, and after one more ballot. Node 22, median of three:

| Ballots | Kept as | Count them all | Count one more | Memory |
|---:|---|---:|---:|---:|
| 1,000 | One list in an actor | 138 ms | 142 ms | 0.2 MB |
| | A row for each ballot and candidate | 106 ms | 0.6 ms | 2.8 MB |
| | A count for each order | 4 ms | 0.6 ms | 0.3 MB |
| 4,000 | One list | 428 ms | 554 ms | 0.4 MB |
| | Rows | 337 ms | 0.4 ms | 11 MB |
| | Counts | 4 ms | 0.6 ms | 0.2 MB |
| 16,000 | One list | 2.2 s | 2.5 s | 1.8 MB |
| | Rows | 1.9 s | 0.4 ms | 47 MB |
| | Counts | 3 ms | 0.5 ms | 0.3 MB |

The direct tally took 0.4, 1.5 and 5 ms.

- **A list is counted again in full** each time it changes, since the engine sees one new value.
- **Rows make a change cheap at any size**, because an aggregate over facts is kept up to date. They cost about 3 KB a ballot.
- **Counts for each order need no more than 24 rows here**, and give the same answers. This is the thing to do when who voted doesn't matter.

So `len([1 for …])` isn't slow, and a word for counting would be for reading, not for speed. The mistake to help with is the other one, `_` where a ballot should be named. A [hint](relation-roadmap.md#5-comprehensions-aggregation-and-evidence-identity) covers it.

`experiments/measure.ts` makes these tables.

## One row for each world

`given { without "Ben comes to help" }` replays [The Lighthouse](../examples/05-story.floor) without a scene. The other way to ask what if is a column for the world, with every rule carrying it:

```floor
// The plot of the story, one row for each thing the author makes happen.
relation input(id: String, scene: Number, who: String, does: String, what: String)
fact input("Dov to the harbour", 1, "Dov", "go", "harbour"), input("Ana to the lighthouse", 1, "Ana", "go", "lighthouse")
fact input("Cara to the lighthouse", 1, "Cara", "go", "lighthouse"), input("Cara sees", 2, "Cara", "see", "")
fact input("Ben comes to help", 3, "Ben", "go", "lighthouse"), input("Ben to the harbour", 4, "Ben", "go", "harbour")
fact input("Cara dies", 5, "Cara", "die", "")
rule person(c) if input(_, _, c, _, _)
rule scene_number(t) if t in range(0, 9)

// A world leaves out one of them, or nothing.
rule world("nothing") if true
rule world(id) if input(id, _, _, _, _)
rule left_out(id, id) if world(id)
rule happens(w, t, c, does, what) if world(w), input(id, t, c, does, what), not left_out(w, id)

rule place(w, 0, c, "village") if world(w), person(c)
rule place(w, t, c, p) if happens(w, t, c, "go", p)
rule place(w, t + 1, c, p) if place(w, t, c, p), scene_number(t + 1), not happens(w, t + 1, c, "go", _)
rule dead(w, t, c) if happens(w, s, c, "die", _), scene_number(t), t >= s

// An account fades, and a retelling keeps three quarters of what the teller still believes.
rule account(w, t, c, 1) if happens(w, t, c, "see", _)
rule account(w, t + 1, b, 0.75 * p) if believes(w, t, a, p), place(w, t, a, at), place(w, t, b, at), a != b,
  not dead(w, t, a), not dead(w, t, b), not told(w, t, b), scene_number(t + 1)
rule told(w, t, c) if account(w, s, c, _), scene_number(t), s <= t
rule believes(w, t, c, p) if account(w, s, c, first), scene_number(t), s <= t, p = first / (1 + (t - s) / 64), p >= 0.5

rule learns(w, c) if believes(w, _, c, _)
show possibly(world, learns, c)
show necessarily(world, learns, c)
show learns(w, "Dov")

test "what Dov's knowing hangs on" {
  expect learns("nothing", "Dov")
  expect possibly(world, learns, "Ben"), not necessarily(world, learns, "Ben")
  expect not learns("Ben comes to help", "Dov")
  expect not necessarily(world, learns, _)
}
```

The test runs the story itself with each of these inputs taken out, and compares who ever knows the secret. All eight agree. Two of them aren't obvious: Dov still learns it if Cara never goes to the lighthouse, because she then tells Ben in the village. And nobody learns it in every world, as Cara might not have seen it.

| | Replaying | A row for each world |
|---|---|---|
| Written | Once, as the story | Again, as a model of what matters to the question |
| Asks about all worlds at once | No: a program for each, compared outside | Yes, with `possibly` and `necessarily` |
| Can touch the real world | No | No: rows have no actors, messages or effects |
| Can be wrong about the story | No | Yes, wherever the model differs from it |

So replaying is right for "was it this scene?", and worlds are for choosing among many. Having both checked against each other is the safeguard. Doing it automatically, so that a program could be read as a model of itself, is an open question.

**Finding a scene** is the same question with other worlds. A test can [ask it of the story itself](try-many.md#story-which-scene-gets-the-secret-to-dov). As rows it goes like this. Suppose the third scene isn't written: one person goes somewhere, and Dov has to learn the secret. That is twelve candidates, and the program above needs four more rules:

```floor more
rule choice([who, to]) if person(who), to in ["village", "harbour", "lighthouse"]
rule world(w) if choice(w)
rule left_out(w, "Ben comes to help") if choice(w)
rule happens([who, to], 3, who, "go", to) if choice([who, to])

test "the scenes that get the secret to Dov" {
  expect [w for choice(w), learns(w, "Dov")] = [["Ana", "harbour"], ["Ben", "lighthouse"], ["Cara", "harbour"], ["Cara", "village"], ["Dov", "lighthouse"]]
}
```

Replaying the story with each of the twelve gives the same five. The author's own scene is one of them, and Cara going back to the village, where she would tell Ben, is easy to miss by hand. The model lists every candidate; [narrowing](language.md#queries) helps only when the choices are whole numbers.

## News that arrives late

The [boat](../examples/15-probability.floor) is tracked with `prev`: each tick takes in what was seen in that tick. A report about an earlier tick can't be used there. Taken as a new sighting, it would put the boat where it no longer is.

If the question is about a few moments, keep them all as variables, and let a report say which it is about:

```floor
// Where the boat was at 0, 1 and 2, all at once, so that news of any of them bears on the others.
fact berth(0), berth(1), berth(2), berth(3), berth(4)
fn near(x, y) is if x = y then 2 else if abs(x - y) = 1 then 1 else 0
rule drift(x, y, w / z) if berth(x), berth(y), w = near(x, y), w > 0, z = sum([near(x, o) for berth(o)])

// `about` is when the boat was seen, and has nothing to do with when the report arrives.
relation sighting(about: Number, x: Number)
fn reported(x, y) is if x = y then 0.8 else 0.05
rule fits(t, x, p) if t in range(0, 3), berth(x), p = fold([reported(x, y) for sighting(t, y)], 1, (a, b) => a * b)

rule path(a, b, c, 0.2 * p * q * u * v * w) if drift(a, b, p), drift(b, c, q), fits(0, a, u), fits(1, b, v), fits(2, c, w)
rule weight(0, a, sum([w for path(a, b, c, w)])) if berth(a)
rule weight(1, b, sum([w for path(a, b, c, w)])) if berth(b)
rule weight(2, c, sum([w for path(a, b, c, w)])) if berth(c)
rule boat(t, x, p) if normalize_by(weight, t, x, p)
show boat(2, x, p)

at 1 { insert sighting(2, 3) }
at 2 { insert sighting(0, 1) }   // news from before the last one
at 3 { delete sighting(0, 1) }   // it was a mistake

test "late news moves today's belief, and taking it back moves it back" {
  expect boat(2, 3, p), p > 0.7 at 1
  expect boat(2, 4, p), p < 0.03 at 2       // it can't have come that far
  expect boat(0, 1, p), p > 0.6 at 2
  expect boat(2, 4, p), p > 0.04 at 3
}
```

- When the report arrives makes no difference. The same reports in any order give the same beliefs, and they match a direct sum over the 125 paths.
- Taking a report back restores the earlier belief, since nothing is multiplied into yesterday's answer.
- The cost is a fixed number of moments. For a long track, a window of the last few, with what came before summed up in its prior, is the usual compromise. News from before the window is then lost.
