# The Floor specification

**This says what a Floor program means, for any runtime.** [purpose.md](../docs/purpose.md#language-and-runtime) puts it this way: Floor specifies what a program can observe, and the runtime chooses how to produce it. Here that is written as numbered rules, and [cases](conformance/README.md) that any runtime can be tested with, whatever language it is written in.

To learn Floor, read [Learn X in Y minutes](../docs/learn.md) or the [reference](../docs/language.md). They describe all that the JavaScript runtime can do. The specification is shorter and stricter, and it says which parts can be relied on.

## Two runtimes

| | JavaScript, in [src/lang](../src/lang) | Rust, not started yet |
|---|---|---|
| **For** | Trying out what Floor could be | Programs in production, later |
| **Has** | Everything, experiments too | What is stable, and the candidates |
| **May break a program** | At any time | When a candidate changes. Once a rule is stable, only with a new version of Floor |

Neither is the definition. **Where a runtime and a rule that isn't experimental disagree, the runtime is wrong.**

The Rust runtime starts as an experiment as well. It is conservative in what it takes on, not finished.

## Rules

A rule has a name, such as **[tick.send]**, and says how settled it is:

| | Means | A conservative runtime |
|---|---|---|
| *(stable)* | Decided. **No rule is stable yet** | Has it |
| *(candidate)* | It looks settled: it is simple, or it is what Floor is about, and nothing open is in its way. Nobody has gone through it to decide, so it may still change | Has it |
| *(no mark)* | **Experimental.** The JavaScript runtime does this, and it can change or go | Can leave it out. It then refuses a program that uses it, and says so. It never runs one with another meaning |
| *(open)* | Nothing is decided. The rule says what JavaScript does today | Does what it likes. A program shouldn't depend on it |

What no rule mentions is open too. If the reference has it, a rule for it is missing.

A case is as settled as the least settled of its rules. The cases of candidates are also written with a few things that aren't candidates themselves, so a runtime needs those to be tested: the [notation](1-notation.md), `show` and `at`, and `len`, `sum` and `map` of the prelude.

| Chapter | |
|---|---|
| [Notation](1-notation.md) | From text to a program, with the whole grammar |
| [Values](2-values.md) | What there is, when two are equal, their order, how they are written |
| [Functions](3-functions.md) | Expressions, patterns, functions and the prelude |
| [Relations](4-relations.md) | Facts, rules and queries |
| [Time and actors](5-time.md) | Ticks, messages, checks, reactions and effects |
| [Tests](6-tests.md) | `test` blocks |

## From an experiment to a stable rule

1. **Try it** in the JavaScript runtime. Nothing has to be written here yet.
2. **Write it down** as a rule without a mark, with cases. Often this is where it turns out that something was never decided.
3. **Make it a candidate** once it has stopped changing. By then:
   - it has a case that is about candidates only, also for what goes wrong,
   - and no *(open)* rule is about something a program using it would run into.
4. **Add it to the Rust runtime.** Its cases are there already, and fail until it is done. A second implementation is a good test of a rule.
5. **Make it stable** by a decision about that rule, with a line in [the roadmap's decisions](../docs/relation-roadmap.md#decisions).

A candidate can go back to being an experiment. A stable rule can only be made clearer, and get more cases: to change what it says is to break programs, and takes a new version of Floor.

## What a runtime has to do

**It conforms if it does what the stable rules and the candidates say, for every program.** The cases are examples of that. Passing them all is needed, and isn't proof.

What it can choose:

- **How it stores and computes anything.** It can use indexes, threads or compiled code, and recompute as much or as little as it likes.
- **How it words a message.** That a program is refused, and in which line, is specified. What the error says isn't.
- **Its limits**, on memory, on calls and on candidates. Reaching one is an error and never an answer: see [limits.error](#limits).
- **How a host talks to it.** Embedding isn't part of this yet.

## Laws

These follow from the rules together, and hold for every program and every runtime. [foundations.md](../docs/foundations.md#part-5-laws) says where they come from. A runtime with a clever engine should test them with random programs, which finds what cases don't.

- **[law.determinism]** *(candidate)* The same program with the same input at the same ticks has the same history.
- **[law.model]** *(candidate)* What rules derive at a tick depends only on the facts of that tick and the one before, not on how the runtime got there.
- **[law.atomic]** *(candidate)* A tick happens as a whole or not at all.
- **[law.commute]** *(candidate)* Messages to different actors can be handled in any order, or at the same time: the facts after the tick are the same. Effects and new messages are put in the order of [tick.order](5-time.md#one-tick) afterwards.
- **[law.delay]** *(candidate)* Nothing that happens in a tick changes what another actor sees in that tick.

## Limits

- **[limits.error]** *(candidate)* A runtime that reaches one of its limits, or finds that a function doesn't end, reports an error where a failed calculation would ([fail](5-time.md#when-something-fails)). It never takes an unfinished search for "there is none".
- **[limits.tail]** *(candidate)* A tail call takes no space. So a loop written as a function that ends by calling itself can go round any number of times that the limit on calls allows, and that limit is at least a million.
- **[limits.depth]** *(open)* How many calls that aren't tail calls can wait at once. In JavaScript it is several hundred to 3,000, depending on where it runs.

## Running the cases

```bash
npm run conform
```

This tests the JavaScript runtime. `--candidate` leaves out what is experimental, `--stable` also the candidates, and a command after `--` tests another runtime:

```bash
npm run conform -- --candidate -- ./target/release/floor conform
```

[conformance/README.md](conformance/README.md) says what that command has to do, and how to write a case.
