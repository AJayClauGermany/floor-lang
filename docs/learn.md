# Learn X in Y minutes, where X = Floor

Floor is a small language that combines **functional**, **logic**, **object-oriented** and **reactive** programming. Each paradigm gets the one job it does best, and they all share one model of state: immutable facts that change only in discrete steps, called *ticks*.

This page is the whole language as one commented program. It runs, and its test passes:

```bash
npm run floor -- examples/00-learn.floor --ticks
```

```bash
npm run floor -- examples/00-learn.floor --test
```

In the playground, pick **Learn Floor in Y minutes** from the examples, then scrub through the ticks, click any fact to see why it holds, or change the syntax and watch the same program rewritten. For a slower start, the playground's **Tutorial** has fifteen short lessons with tasks that check themselves; [language.md](language.md) is the full reference.

The program uses Floor's default syntax, Recommended. Use `is` for definitions, `=` for equality in expressions and queries, and `:=` to update actor state. [The same program in every other syntax](#the-same-program-in-every-syntax) is below, and so is the [front matter](#front-matter) that tells Floor which syntax a file is in.

## The program

<!-- learn:begin (written by npm run learn from examples/00-learn.floor; edit that) -->
```floor
// Learn Floor in Y minutes: the whole language in one program.
//
// Floor mixes four paradigms, and each gets the one job it does best:
//   functional   the maths: values and pure functions
//   logic        state and knowledge: facts, rules, queries
//   objects      boundaries and side effects: actors and messages
//   reactive     time: ticks, reactions, live queries
// They share one model of state: immutable facts that change only between
// steps called ticks. This file runs, top to bottom:
//   npm run floor -- examples/00-learn.floor --ticks
//   npm run floor -- examples/00-learn.floor --test
// It is written in Floor's default syntax. docs/learn/ has the same file in
// every other syntax, each one saying which it is in its front matter.

// ── 1. Values ────────────────────────────────────────────────────
// This is a line comment. `show` prints a value when the program loads.
/* This is a block comment. */

show 42                          // numbers are 64-bit floats: 3, 2.5, -1
show "one plus one is {1 + 1}"   // strings put any expression in braces
show true and not false          // booleans; conditions must be booleans
show [1, 2, 3] ++ [4]            // lists, joined with ++
show {name: "Ana", age: 31}      // records
show Some(3)                     // Some(x) or None: there is no null
show @ana                        // a reference to an actor (made below)
show 7 % 3 = 1 and 2 * 3 >= 5    // arithmetic and comparisons
show "Floor " + 1                // + joins a string with anything

// Every value is immutable. Equality is structural.
show [1, {a: 2}] = [1, {a: 2}]

// ── 2. Functions ─────────────────────────────────────────────────
// A function is one expression. Functions are pure: same input, same output.
fn square(x) is x * x
fn fact_of(n) is if n <= 1 then 1 else n * fact_of(n - 1)    // recursion
fn hypot(a, b) is let s is square(a) + square(b) in sqrt(s)  // local names
show [square(4), fact_of(5), hypot(3, 4)]

// Anonymous functions, and closures that keep what they saw.
fn adder(n) is x => x + n
show adder(10)(5)
show [1, 2, 3].map((x) => x * 2)

// x.f(a) is just f(x, a), so calls chain from left to right.
show [1, 2, 3, 4, 5].filter(x => x % 2 = 1).map(square).sum()
show "a,b,c".split(",").reverse().join("-")

// Comprehensions build a list from every solution.
show [x * y for x in range(1, 4), y in range(1, 4) if x < y]

// Records copy with changes; they are never changed in place.
fn birthday(p) is {...p, age: p.age + 1}
show birthday({name: "Ana", age: 31})

// Some built-ins: len sum min max avg sort unique range fold first nth
// upper lower trim split join contains keys get has getOr typeOf, and more.
show [3, 1, 2].sort().first()
show fold([1, 2, 3], 0, (acc, x) => acc + x)
show typeOf("hi")

// A name for a value, worked out once.
let vowels is "aeiou"
show [c for c in "floor".chars() if vowels.contains(c)]

// Recursion is the loop. A call that comes last costs nothing, so this can
// go round as often as it likes. div rounds down, and % is what is left.
fn halvings(n, times) is if n <= 1 then times else halvings(div(n, 2), times + 1)
show halvings(1000, 0)

// ── 3. Types and pattern matching ────────────────────────────────
// An algebraic data type: a shape is one of these.
type Shape is Circle(r) | Rect(w, h)

fn area(s) is match s {
  Circle(r) => 3.14159 * r * r,
  Rect(w, h) if w = h => w * w,       // a guard
  Rect(w, h) => w * h,
}
show [Circle(1), Rect(2, 2), Rect(2, 3)].map(area)
show Rect(2, 3).h                     // fields can be read by name

// Patterns work on lists too: [] matches empty, [h, ...t] head and tail.
fn total(xs) is match xs {
  [] => 0,
  [h, ...t] => h + total(t),
}
show total([1, 2, 3])

// Types are inferred. Annotations are optional; annotated code is checked
// strictly. Number, String, Bool, Any, Fn, Option(T), [T], {x: T}, A | B.
type Size is Small | Large(extra: Number)
fn cost(base: Number, s: Size): Number is match s {
  Small => base,
  Large(extra) => base + extra,
}
fn half(n: Number): Option(Number) is if n % 2 = 0 then Some(n / 2) else None
show [cost(300, Small), cost(300, Large(50))]
show half(7).getOr(0)

// Ok or Error, when it matters what went wrong. and_then goes on if all is well.
// With one thing after `is`, `type` gives a type another name.
type Share is Result(Number, String)
fn share(n, among): Share is if among = 0 then Error("nobody") else Ok(n / among)
show share(12, 3).and_then(n => share(n, 2))
show share(12, 0).and_then(n => share(n, 2))

// ── 4. Facts and rules ───────────────────────────────────────────
// A relation is a set of rows. Facts are rows you state.
relation born(who: String, year: Number)
fact born("Ada", 1950), born("Ben", 1975), born("Cy", 2001), born("Dee", 2015), born("Eve", 1990)
fact parent("Ada", "Ben"), parent("Ben", "Cy"), parent("Ben", "Dee")

// A rule derives rows: the head holds for every answer to the body.
// Order in the body never matters: Floor plans each query.
rule adult(p) if born(p, y), 2026 - y >= 18
rule ancestor(a, d) if parent(a, d)
rule ancestor(a, d) if parent(a, m), ancestor(m, d)        // recursion

// Negation and aggregation (a comprehension over a query).
rule childless(p) if born(p, _), not parent(p, _)
rule kids(p, n) if parent(p, _), n = len([c for parent(p, c)])

// `or`, `not (…)` and `forall` combine queries.
rule related(a, b) if parent(a, b) or parent(b, a)
rule loner(p) if born(p, _), not (parent(p, _) or parent(_, p))
rule proud(p) if parent(p, _), forall parent(p, c) { adult(c) }

// Subject first: a.rel(b) is the same row as rel(a, b).
rule g.grandparent_of(c) if g.parent(m), m.parent(c)

// An alias is a second name for a relation, here with its columns swapped.
relation child_of(c, p) is parent(p, c)
rule sibling(a, b) if a.child_of(p), b.child_of(p), a != b

// `show` of a query is live: its answers are followed tick by tick.
show ancestor("Ada", who)
show kids(p, n)

// ── 5. Keys and best values ──────────────────────────────────────
// `key` columns: at most one row per key, and inserting replaces it.
relation price(item: String key, cents: Number)
fact price("bread", 300), price("cake", 450)

// rel[k] looks a row up: Some(value) or None.
rule priced(item, p.getOr(0)) if item in ["bread", "cake", "pie"], p = price[item]

// A min (or max) column keeps only the best row, even through recursion:
// shortest distances in two rules.
fact road("mill", "bridge", 2), road("bridge", "town", 3), road("mill", "town", 7)
fact start("mill")
relation dist(to, d: min)
rule dist(place, 0) if start(place)
rule dist(b, d + km) if dist(a, d), road(a, b, km)
show dist(to, d)

// ── 6. Checks ────────────────────────────────────────────────────
// `never` rolls the whole tick back if it ever has an answer.
// `warn` only reports it. {names} in the message are filled in.
never "{name} has flour for 20, not {n}" if Bakery.baked(b, n), n > 20, Bakery.name(b, name)
warn "Nothing sold yet at tick {t}" if now(t), t > 0, not sold(_, _, _)

// ── 7. Actors ────────────────────────────────────────────────────
// An actor owns its state and its tables; nobody else can write them. Others
// send messages, which arrive on the next tick. What an actor has is private
// until `pub`: rules can read it then, and others can send public messages.
// Everything outside actors, like `price` above, is the world: actors read it,
// and none can change it.
interface Shop { order(item, qty) }

actor Bakery(pub name: String) : Shop {
  pub state baked is 0                 // rules see Bakery.baked(b, n)
  pub state open is false
  state ovens is 2                     // private: only this actor sees it
  pub relation sold(item, qty, tick)   // a table of its own
  relation sold_out(item)

  // Several handlers for one message are clauses: the first whose
  // patterns and guard fit runs. `sender` is who sent it (an Option).
  pub on order(item, qty) if open and qty > 0 and not sold_out(item) {
    match price[item] {
      Some(cents) => {
        baked := baked + qty                 // change our own state
        insert sold(item, qty, now)          // add a row at the end of the tick
        sender <- receipt(item, qty * cents) // a message, delivered next tick
        emit print("{name} sells {qty} {item}")  // an effect for the outside world
      }
      None => { sender <- sorry(item) }
    }
  }
  pub on order(item, _) { sender <- sorry(item) }
  pub on open_up() {
    open := true
    delete sold_out(_)                     // remove rows: a new day
  }
  pub on close() { open := false }
  pub on run_out(item) { insert sold_out(item) }
  pub on hire(who: String) {
    let helper is spawn Customer(who)      // make an actor at the end of the tick
    helper <- want("cake", 1)
  }
}

actor Customer(pub name: String) {
  pub state spent is 0
  pub on want(item, qty) { @bakery <- order(item, qty) }
  pub on receipt(item, cents) { spent := spent + cents }
  pub on sorry(item) { emit print("{name} can't get {item}") }
}

// Named actors made at tick 0.
spawn @bakery is Bakery("Crumb")
spawn @ana is Customer("Ana")
spawn @ben is Customer("Ben")

// What actors have, in queries: Class.field(actor, value) for state, and
// Class.table(actor, …) for a table. Class(a) lists the actors.
rule spender(who, s) if Customer.name(c, who), Customer.spent(c, s), s > 0
rule customers(n) if n = len([c for Customer(c)])
rule sold(item, qty, t) if Bakery.sold(_, item, qty, t)
show spender(who, s)

// ── 8. Time ──────────────────────────────────────────────────────
// `when` runs its block once for each answer that *becomes* true.
when sold(item, qty, _), qty >= 5 { emit print("A big order of {item}!") }

// `prev` reads the last tick; `once` any tick so far. A rule that reads
// itself through `prev` remembers: here, since when a shop has been open.
rule just_opened(b) if Bakery.open(b, true), not prev Bakery.open(b, true)
rule ever_sold(item) if once sold(item, _, _)
rule open_since(b, t) if just_opened(b), now(t)
rule open_since(b, t) if prev open_since(b, t), Bakery.open(b, true)
show open_since(b, t)

// `at` blocks are input from outside, one scene per tick. `now` is the tick.
// They can have names in place of numbers, `at "Morning" { … }`: then they
// happen in the order they are written.
at 1 "Morning" {
  @bakery <- open_up()
  @ana <- want("bread", 2)              // her order reaches the bakery at tick 2
}
at 2 "Customers" {
  for Customer(c) { c <- want("bread", 1) }   // run once per answer
}
at 3 { @ben <- want("pie", 1) }
at 4 "A big order" { @ana <- want("cake", 5) }
at 6 "Too much" { @bakery <- order("cake", 12) }   // rolled back by `never`
at 7 "Closing time" {
  @bakery <- hire("Cleo")
  @bakery <- run_out("cake")
  @bakery <- close()
}

// ── 9. Effects ───────────────────────────────────────────────────
// Code never changes the world while it runs: it asks, and the tick decides.
// Functions are pure unless they declare more with `!`.
fn kids_of(p) ! reads is [c for parent(p, c)]    // may read facts
fn stamp(text) ! time is "{text} at tick {now}"   // may read the clock
rule many_kids(p) if parent(p, _), len(kids_of(p)) >= 2
when just_opened(b) { emit print(stamp("Open")) }

// Handlers may declare what they do, and Floor checks it.
actor Clerk() {
  pub on note(item: String) ! reads, emits { emit print("{item}: {price[item]}") }
}
spawn @clerk is Clerk()
at 5 { @clerk <- note("cake") }

// ── 10. Tests ────────────────────────────────────────────────────
// A test makes claims about the timeline. `at t` matches any tick, so a
// query can say when, and what comes before what.
test "the family and the bakery behave" {
  expect proud("Ada")                   // at the last tick
  expect not proud("Ben")
  expect sold("bread", 2, 2) at 2       // at tick 2
  expect sold("cake", 5, _) at t, t <= 5   // at some tick up to 5
  expect not sold("cake", 12, _)        // the `never` check stopped it
}
test "the bakery over time" {
  expect always Bakery(@bakery)                     // at every tick
  expect eventually spender("Ben", _)               // at some tick
  expect always not sold("pie", _, _)
  // whenever a shop opens, something is sold then or a tick later
  expect forall just_opened(_) at t { sold(_, _, _) at u, u >= t, u <= t + 1 }
  // nothing is sold before it is ordered: `received` reads messages
  expect forall sold(item, _, _) at t { received(@bakery, order(item, _)) at u, u <= t }
  expect always not emitted(print(""))              // and `emitted` effects
}

// A test can have its own setup. The program runs again from the start with
// what the test adds, and without what it leaves out: for this test only.
test "without the big order there is flour for twelve cakes" {
  without at 4
  expect sold("cake", 12, 6)
}
test "a new customer, and no price for bread" {
  spawn @cy is Customer("Cy")
  fact price("pie", 500)
  without price("bread", _)
  at 5 { @cy <- want("pie", 2) }
  expect sold("pie", 2, _) and not sold("bread", _, _)
}

// ── 11. Imports ──────────────────────────────────────────────────
// `from … use …` lists the names to bring in, from a library (a bare name)
// or another file (a path in quotes). Functions, relations, types and actor
// classes can be imported once their file marks them `pub`, as in
//   pub fn balance(till) is …
// Particular actors, ticks and checks stay behind.
//   from "till.floor" use Till, balance as takings
// `unstable_` marks a library that may still change. A random draw depends
// only on its seed, the last argument, so a run can always be replayed.
from unstable_random use roll, shuffle
show [roll(6, "a"), roll(6, "a"), roll(6, "b")]      // [2, 2, 4]
show ["pie", "cake", "bun"].shuffle("today")

// ── 12. Syntax and front matter ──────────────────────────────────
// Floor's meaning is kept apart from how it is written. A file can start
// with front matter that says which syntax it uses, as a preset and any
// single options:
//
//   ---
//   syntax: python
//   comments: slash
//   ---
//
// `syntax: 2` pins a version of the default syntax, so the file keeps
// reading the same if the default moves on. A file without front matter,
// like this one, is in the latest default.
```
<!-- learn:end -->

## The same program in every syntax

Floor keeps what a program means apart from how it is written, so the program above can be written in any of these. Each file is generated from [examples/00-learn.floor](../examples/00-learn.floor), starts with front matter naming its syntax, and runs as the same program. When a syntax changes, the change shows up in these files.

| Syntax | File | In short |
|---|---|---|
| Recommended (the default) | [examples/00-learn.floor](../examples/00-learn.floor) | `is` for definitions, `=` for equality, `:=` for state updates, `if` rules, `for` comprehensions, method-style calls, `relation` and `delete` |
| Classic Floor | [learn/classic.floor](learn/classic.floor) | Floor as first designed: Prolog-style `:-` rules, ML-style functions, `\|>` pipes, `<-` for messages |
| Python-like | [learn/python.floor](learn/python.floor) | Indentation, `#` comments, `def` and `class`, `lambda`, `x if c else y`, `self.field = value` |
| JavaScript-like | [learn/javascript.floor](learn/javascript.floor) | Braces, `function` and `class`, arrow functions, `c ? a : b`, `&&`, `${}` templates, `this.x = v`, `new` |
| Ruby/Elixir-like | [learn/ruby.floor](learn/ruby.floor) | `do … end` blocks, `#{}` interpolation, `\|x\|` blocks, `case … of` with `->` |
| Haskell/ML-like | [learn/haskell.floor](learn/haskell.floor) | Indentation, `--` comments, `\x -> …` lambdas, `case … of`, `data` types, functions without a keyword |
| Two-letter | [learn/minimal.floor](learn/minimal.floor) | Every keyword is two letters and every operator one symbol |
| Subject-first | [learn/subject-first.floor](learn/subject-first.floor) | Start with names instead of declaration keywords where the shape is enough |

The comments in those files are the ones written for the default syntax, so where they name a keyword or an operator, read it in the file's own spelling.

To convert any program yourself, with front matter on the result:

```bash
npm run floor -- examples/05-story.floor --convert python
```

## Front matter

A file can start with *front matter*: a few lines between two `---` lines that say which syntax the rest of the file is in. Floor reads it before anything else and parses the file in that syntax, so tools never have to guess the notation from the code.

```floor
---
syntax: python        # a preset, or a version of the default syntax
blocks: braces        # then any single option, on top of it
words:                # and any keyword's spelling
  fn: fun
  state: ""           # quotes for an empty spelling
---
fun double(x) = x * 2
```

- **`syntax`** is a preset: `recommended`, `subject-first`, `classic`, `python`, `javascript`, `ruby`, `haskell` or `minimal`. Or it is a number, a *version of the default syntax*.
- **Options**, one per line, change single features on top of it. Their names and values are the ones in the playground's Syntax tab and in `SyntaxOptions`: `blocks` (`braces`, `indent`, `end`), `comments` (`slash`, `hash`, `dash`), `interpolation`, `lambda`, `conditional`, `match`, `chains`, `logicOps`, `definition` (`is`, `equals`), `equality` (`single`, `double`), `comparisons`, `concat`, `spread`, `rules`, `subjectFirst` (`true`, `false`), `clauseKeywords` (`true`, `false`), `comprehension`, `send`, `assign`, `implements`, `spawn`, `updates`. [syntax-survey.md](syntax-survey.md) lists every choice.
- **`words:`** respells keywords, one indented `concept: spelling` per line.
- **`effects:`** names the [effects of the runtime](language.md#what-a-runtime-offers) the program is for, and **`steps:`** gives it [more room for loops](language.md#loops).
- Front matter looks the same whatever syntax the file is in: `#` comments, `key: value`, values bare or quoted. It must be the very first thing in the file. Errors in it point at its own lines, and the program's line numbers are the file's.

### Versions of the default syntax

A file **without** front matter is in the latest default syntax. The default is allowed to keep improving, so a file that wants to stay as it is can name a version instead of a preset:

| Version | Is | |
|---|---|---|
| `syntax: 1` | Classic Floor | Floor's first default: `:-` rules, `[x \| query]` comprehensions, `\|>` pipes, `rel` and `retract` |
| `syntax: 2` | | `if` rules, `[x for query]` comprehensions, method-style calls, `relation` and `delete` |
| `syntax: 3` | Previous default | Version 2 with `is` for definitions and `=` for equality in expressions and queries. State updates still use `:=` |
| `syntax: 4` | Recommended | The current default: version 3 with [fewer ways to say the same](language.md#older-forms) |

When the default changes again it gets the next number, and `syntax: 4` goes on reading exactly as it does today. Nobody has to name the notation they use: no front matter means "the current default", and a number means "the default as it was then". `--convert recommended --pin` writes `syntax: 4` rather than `syntax: recommended`.

A syntax only chooses the notation. The same program written in two syntaxes is the same program: Floor checks this whenever it converts one.
