# Words from specifications and mathematics

**1 to 4 below are in the language now, and part of 6. The rest is a proposal.** This looks at two kinds of writing that aren't programming but are declarative too: languages for requirements, and languages for typing mathematics. Which of their words make Floor easier to understand?

**In short:** Floor already had most of the ideas, often under the same word. What it lacked was less than expected, and the best of it is small:

| | What | From | |
|---|---|---|---|
| 1 | [Errors that know the other word](#1-errors-that-know-the-other-word): `≤`, `mod`, `while`, `shall` | Both | **In** |
| 2 | [A failing case that is named plainly](#2-a-failing-case-named-plainly) | Gherkin | **In** |
| 3 | [`x in xs` wherever a condition can be](#3-x-in-xs-wherever-a-condition-can-be) | Mathematics | **In** |
| 4 | [`0 <= p <= 1`](#4-chained-comparisons) | Mathematics | **In** |
| 5 | [`must` and `should`](#5-must-and-should), next to `never` and `warn` | RFC 2119, EARS | Open |
| 6 | [Names in the library](#6-names-in-the-library): `product`, `gcd` and others. `ln` in place of `log` | Mathematics | **In**, but for `ln` |
| 7 | [`x^2`](#7-powers), once it can be solved backwards | Mathematics | Waits |

Each had to get past [one way to write each thing](relation-roadmap.md#20-one-way-to-write-each-thing), so each says what it replaces. [What not to take](#what-not-to-take) is the longer list. What was decided is in [decision 28](relation-roadmap.md#28-words-from-mathematics).

**How it was looked for.** About 75 snippets in these languages' words were given to Floor as it was, and the [92 example programs](../examples) were searched for what they worked around.

## What Floor has already

### EARS

[EARS](https://alistairmavin.com/ears/) gives a requirement one of five shapes, each with its own word. Floor has a place for all of them:

| EARS | Says | In Floor |
|---|---|---|
| *The system shall …* | Always so | `rule`, or `never` for what would break it |
| ***While** it is cold, …* | As long as a state lasts | `rule heating(r) if cold(r)` |
| ***When** it gets cold, …* | Once, at an event | `when cold(r) { … }` |
| ***Where** there is an alarm, …* | Only with a feature | A fact, `alarm(r)`, in the query |
| ***If** the sensor breaks, **then** …* | What must not happen, or how to answer it | `never`, `warn`, or a `when` |

```floor
actor Sensor(pub room) {
  pub state c is 20
  pub on read(x) { c := x }
}
spawn @hall is Sensor("hall")
spawn @attic is Sensor("attic")
fact alarm("attic")

rule cold(room) if Sensor.room(s, room), Sensor.c(s, c), c < 18
rule heating(room) if cold(room)                                  // While
when cold(room) { emit print("{room} got cold") }                 // When
when cold(room), alarm(room) { emit print("alarm: {room}") }      // Where
never "{room} reads {c}: is the sensor broken?" if                // If … then
  Sensor.room(s, room), Sensor.c(s, c), c > 60
```

**`when` and `while` are worth teaching together.** Floor's `when` is exactly the EARS one: it runs once, as the query *becomes* true. Someone who expects it to go on running is thinking of *while*, and that is a rule. The reference says "edge-triggered", which only helps those who know the word.

### Gherkin

| [Gherkin](https://cucumber.io/docs/gherkin/reference/) | In Floor |
|---|---|
| *Background* | The program itself |
| *Scenario* | `test "…" { }` |
| *Given* | `fact`, `spawn` and `without` in the test |
| *When* | `at 1 { … }` |
| *Then* | `expect` |
| *Scenario Outline* with *Examples* | `forall` over a list or facts, with `given { … }` where each case needs a run |

```floor more
test "only a room with an alarm raises one" {
  spawn @cellar is Sensor("cellar")                                       // Given
  at 1 { @cellar <- read(10), @attic <- read(10) }                        // When
  expect heating("cellar"), heating("attic"), not heating("hall")         // Then
  expect emitted(print("alarm: attic")) at 1, not emitted(print("alarm: cellar")) at 1
}
test "17 is cold and 18 isn't" {
  expect [c for c in [5, 17, 18, 30], heating("hall") given { at 1 { @hall <- read(c) } }] = [5, 17]
}
```

### Patterns over time

[Dwyer's patterns](https://matthewbdwyer.github.io/psp/patterns.html) sort what people ask of a system over time. NASA's FRET has [similar words](https://arxiv.org/pdf/2202.05816) in its requirements. A test can say each of the main ones:

| Pattern | In a test |
|---|---|
| Absence: never | `expect always not p(x)` |
| Universality: always | `expect always p(x)` |
| Existence: at some time | `expect eventually p(x)` |
| Response: `q` follows `p` within 2 | `expect forall p(x) at t { q(x) at u, t <= u <= t + 2 }` |
| Precedence: `q` only after `p` | `expect forall q(x) at t { p(x) at u, u <= t }` |

`p(x) at t` is every tick at which `p` holds. For the one at which it *becomes* true, [say so](language.md#queries-that-say-when). The last two had words of their own, `leads to … within` and `only after`. They were [cut](relation-roadmap.md#20-one-way-to-write-each-thing), and nothing here is a reason to bring them back.

## What to take, and what has been

### 1. Errors that know the other word

**In.** Floor did this already for its [older forms](language.md#older-forms) and for names in a library. Now it does for words and signs from elsewhere:

| Written | Floor said | It says now |
|---|---|---|
| `3 ≤ 4` | Unexpected character '≤' | … Write `<=` |
| `7 mod 3` | Expected a declaration (fn, let, type, …) but found 'mod' | There is no 'mod' here. Write `x % 3` |
| `2^3` | Expected a declaration (…) but found '^' | … Write `pow(x, 2)` |
| `gcd(12, 18)` | Unknown relation 'gcd'. Declare it with 'relation' … | … It is in unstable_numbers. To import it: … |
| `while cold(r) { … }` | Expected a declaration (…) but found 'while' | … For what is so as long as p is, write a rule: … |
| `must "…" if q` | Expected a declaration (…) but found 'must' | … For what has to be so, say what must never be: … |
| `expect never p(x)` | 'never' is a keyword … and can't start an expression | … Write `expect always not p(x)` |
| `expect exists p(x)` | Expected 'expect', 'without', a fact … | … Leave it out: a query asks whether there is an answer |

This is the way to take in a large vocabulary without adding any of it. Text pasted from a paper or a word processor is full of `≤`, `×` and `−`. [UnicodeMath](https://www.unicode.org/notes/tn28/) turns a typed `<=` into `≤`, and [AsciiMath](https://asciimath.org/) reads `<=` and `!=` as Floor does, so the plain spelling is one that many of these users type already. The words aren't reserved: a program can have a function called `mod`.

### 2. A failing case, named plainly

**In.** A table of cases is what Gherkin users will write first. When one failed, the report showed what Floor had made of the query, `(%empty([0 for [a, b] in …`, and only at the end which case it was. Now it is what was written, and the case:

> expect forall [a, b] in [[1, 2], [2, 5]] { double(a) = b } — it doesn't hold at tick 0, for a = 2, b = 5

### 3. `x in xs` wherever a condition can be

**In.** `∈` is `in` in AsciiMath and in [Typst](https://typst.app/docs/reference/symbols/sym/). Floor had it in a query, but not in a function, an `if` or a guard. There it was `xs.contains(x)`, which puts the list first.

```floor
fn days_in(month) is if month in [4, 6, 9, 11] then 30 else 31       // was: [4, 6, 9, 11].contains(month)
fn left(numbers, crossed) is numbers.filter(n => not n in crossed)   // was: not crossed.contains(n)
```

- **Evidence.** 14 of the 92 programs used `contains`, 18 times. 8 of those asked about a list, and the others about a text.
- **What it replaces.** A *difference*: the same condition was written in two ways, depending on where it stood. `contains` stays for text, and as a function to pass on.
- **What to watch.** `let x is e in body` uses the same word, so there a test for membership needs [brackets](language.md#in-a-list-and-between-two-values).

### 4. Chained comparisons

**In.** All of mathematics writes `0 ≤ p ≤ 1`. In Floor it was an error, so it was free to mean what everyone reads.

```floor sketch
expect forall p(x) at t { q(x) at u, t <= u <= t + 2 }      // was: u >= t, u <= t + 2
rule valid(s, p) if report(_, s, p), 0 <= p <= 1
```

- **Evidence.** Few programs needed it: 3 of the 92 have both bounds on one value. But one of the three is a deadline, which is what `u >= t, u <= t + 2` became when `within` was cut, and the pages that teach tests repeat it.
- **What it replaces.** The error, and saying the middle twice.
- **Only one way round**, `<` with `<=` or `>` with `>=`. `a < b > c` stays an error. So does `=` in a chain, because `p = x > 0` [once meant something else](language.md#definitions-equality-and-updates).
- **In a query it counts as two parts**, as if there were a comma. A search [narrows by its parts](language.md#queries): a search for three numbers under 400, kept in order by four bounds, took 0.6 s that way in a trial, and 1.0 s when the chain was one condition with `and`.

### 5. `must` and `should`

**Open.** It can say nothing new, so it waits until checks turn out to be hard to read.

A rule, a check and a requirement are easy to mix up, since all three are "what is so":

| | Says | Does |
|---|---|---|
| `rule shut(l) if moving(l)` | The doors of a moving lift *are* shut | **Makes** it so: the fact is there because of the rule |
| `never "…" if moving(l), not shut(l)` | There is *never* a moving lift with open doors | **Checks**: it changes nothing, and rejects a tick that breaks it |
| `must "…" if moving(l) { shut(l) }` | A moving lift's doors *must* be shut | The same check, said the other way round |

[RFC 2119](https://www.rfc-editor.org/rfc/rfc2119) has two strengths, each both ways. Floor has both strengths, one way:

| | Forbidden | Required |
|---|---|---|
| **The tick is rejected** | MUST NOT: `never` | MUST: *missing* |
| **It is only reported** | SHOULD NOT: `warn` | SHOULD: *missing* |

So a requirement has to be turned inside out before it can be written, and its reader has to turn it back. `must "…" if q { r }` would say it directly. It has the shape of `forall q { r }`, and the braces hold what has to be so:

```floor sketch
// today
rule invalid_report(c, s, p) if report(c, s, p), (p < 0 or p > 1)
never "Confidence {p} must be between zero and one" if invalid_report(_, _, p)

// with must
must "Confidence {p} must be between zero and one" if report(_, _, p) { 0 <= p <= 1 }
must "Lift {l} must have its doors shut to move" if moving(l) { shut(l) }
should "{room} should be between 16 and 24, not {c}" if reading(room, c) { 16 <= c <= 24 }
```

- **Evidence.** Of the 13 checks in the examples, 7 are requirements turned round. Two have a `not`, as in `not light_is_on()`. Five name a rule that collects what breaks them: `invalid_report`, `unpriced`, and a library `_gap` three times. The first one above even says "must" in its message. The other 6 are true prohibitions, such as a balance below zero, and `never` suits them.
- **What it means.** `must "m" if q { r }` is `never "m" if q` with one more part, that `r` has no answer. It needs nothing new behind the parser, and one line for each case that breaks it, with its values in the message.
- **What it costs.** Two words, and a second way to say what `never … if q, not r` says. That is the reason to doubt it. The case for it is that this isn't two spellings of one thought: a rule about what is *required* and one about what is *forbidden* are different sentences, and the RFC, EARS (*shall*) and FRET (*always* and *never*) all keep both.
- **If only one of the two,** `must`. `should` completes the table, but fewer programs miss it.
- **Not `shall`.** The RFC has it as another word for MUST. One is enough.

### 6. Names in the library

**In, but for `ln`.** [Typst's `calc`](https://typst.app/docs/reference/foundations/calc/) and AsciiMath's functions mostly had Floor's names already: `abs floor ceil round sqrt pow min max clamp`. The more specific ones are in a library that has to be imported, [`unstable_numbers`](language.md#the-standard-library): `product`, `gcd`, `lcm`, `factorial` and `binomial`.

- **Evidence.** `sum` had no partner: one exercise and two pages here defined `product`, and two more examples fold a product by hand. One exercise defined `gcd`, which is easy to get wrong for negative numbers. No example needs the other three, but they are what someone who looks for the first two expects next to them.
- **Why imported.** `product` is also a likely name for a *relation*, and [one exercise](../examples/exercism/react.floor) has it.
- **Not `fact`** for a factorial, as Typst has it: that is Floor's word for a fact. Trigonometry can wait for an example.
- **Still a proposal: `ln`, in place of `log`.** `log` means different things to different readers: base ten in Typst, and the natural one in Floor. `ln` can't be misread. For now, an unknown `ln` says where `log` is.

### 7. Powers

`x^2` is the same in all three mathematical notations, and `^` is free. It should bind as it does in mathematics: `-2^2` is `-4`, and `2^3^2` is `2^9`.

It isn't ready, though. `x * x = 16` [can be solved](equations.md) for `x`, and `pow(x, 2) = 16` can't. So `^` as another way to write `pow` would fail in the first equation anyone tries. First teach the solver a power with a whole number written out, then add the notation, and let the lessons on equations use it. `pow` stays as the function's name. 7 programs use one or the other (`pow` in 3, and `x * x` in 4).

## Words that mislead

These mean something else to someone who comes from one of these languages. None is worth changing. They are what a page for newcomers, and the errors above, should say.

| In Floor | Means there |
|---|---|
| `p => q` in a lambda or a `match` | "Implies". Write `forall p(x) { q(x) }` |
| `n := n + 1` changes state | `:=` *defines*. Floor's word for that is `is` |
| `range(1, n)` stops before `n` | A sum from `1` to `n` includes `n`. 5 of 23 ranges in the examples end in `+ 1` for this |
| `given { … }` comes after what it is about, and changes the world | *Given* comes first |
| `fact` | A factorial |
| `warn` reports a query that *has* an answer | SHOULD names what is wanted |

## What not to take

| | Why not |
|---|---|
| `≤ ∈ ∀ ∧ ×` as other spellings | Two ways to write everything, which [one notation](relation-roadmap.md#23-one-notation) has just ended, and few keyboards have them. The error says what to write, and an editor could *show* them |
| `Given`, `When`, `Then` | `when` is taken, by the EARS meaning. The blocks of a test do the same work |
| Steps in plain English | Gherkin ties each sentence to code elsewhere. In Floor the sentence *is* the code, which is worth more |
| `while` | A rule already is one |
| `within`, `until`, `before` | [Cut before](relation-roadmap.md#20-one-way-to-write-each-thing), as `at t` says them |
| MAY | Nothing to check. That something is *possible* is a test: `expect eventually`, or `given` |
| MUST in capitals | [RFC 8174](https://www.rfc-editor.org/rfc/rfc8174) needs them to tell a keyword from prose. In a program, its place does that |
| `exists`, `implies` | A query asks whether there is one, and `forall` is the other |
| `sum_(i=1)^n` | `sum([i * i for i in …])` has the same parts, and works for facts too |
| `\|x\|`, `n!`, `2x` | UnicodeMath needs a page to say which `\|` closes which, and `2x` breaks names |
| `{1, 2}` for a set | Braces are records and blocks. A relation is the set |

## To decide

1. **5** is the one with a real choice in it: is a requirement a different sentence from a prohibition, or a second way to write one? `never … not` does the work today.
2. **`ln`** in place of `log`, while the library is still `unstable_`.
3. **7** waits for the solver.
4. **Signs such as `≤` as notation, and operators that a program defines**: no for now. Look again if a program needs one.

## Sources

- Alistair Mavin, [EARS](https://alistairmavin.com/ears/). Cucumber, [Gherkin reference](https://cucumber.io/docs/gherkin/reference/).
- [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119) and [RFC 8174](https://www.rfc-editor.org/rfc/rfc8174), key words for requirements.
- Matthew Dwyer and others, [Specification patterns](https://matthewbdwyer.github.io/psp/patterns.html). [FRETish requirements](https://arxiv.org/pdf/2202.05816), for NASA's FRET. Its fields and timing words were checked in summaries, not in its grammar.
- [AsciiMath](https://asciimath.org/). Murray Sargent, [UnicodeMath](https://www.unicode.org/notes/tn28/), version 3.3. Typst, [`calc`](https://typst.app/docs/reference/foundations/calc/), [math](https://typst.app/docs/reference/math/) and [symbols](https://typst.app/docs/reference/symbols/sym/).
