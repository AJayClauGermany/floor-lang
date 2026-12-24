# How should Floor look? A survey of other languages

Floor's meaning and its notation are separate (see [design.md](design.md#three-layers)). The parser turns text into a semantic model, and the printer turns the model back into text, so the same program can be written in more than one way. **What came of it:** Floor has [one notation](relation-roadmap.md#23-one-notation), chosen with this survey. The others described here still work, and are no longer extended.

This document looks at how other languages write the ideas Floor has. The goal is to find notations that people coming from those languages already know, so they can spend their effort on the concepts rather than the syntax.

Every finding below became an option you can switch in the playground's **Syntax** tab, or with `--syntax` / `--convert` on the command line. The [last sections](#what-changed-the-recommended-preset-the-default) say which options we recommend, and describe a separate challenge: a syntax where every keyword is two letters and every operator is one character.

## Contents

- [The concepts](#the-concepts)
- [The languages](#the-languages)
- [Findings, concept by concept](#findings-concept-by-concept)
- [What changed: the Recommended preset](#what-changed-the-recommended-preset-the-default)
- [The other presets](#the-other-presets)
- [The two-letter challenge](#the-two-letter-challenge)
- [Adding a form](#adding-a-form)

## The concepts

Floor has about twenty ideas that need a notation. Some are found in most languages (functions, conditionals), and some in only a few (rules, ticks).

| Paradigm | Concepts |
|---|---|
| General | blocks, comments, string interpolation |
| Functional | functions, lambdas, conditional expressions, pattern matching, chained calls, operators, algebraic data types, record spread |
| Logic | relations, facts, rules, negation, comprehensions and aggregates, constraints (`never`, `warn`), live queries (`show`) |
| Objects | actors, state, updating state, message handlers, sending messages, creating actors, interfaces, `self` |
| Reactive | reactions (`when`), the clock (`now`), scheduled input (`at`), adding and removing facts |

## The languages

The selection followed these rules:

- up to four languages per paradigm, with no language used twice;
- three popular languages;
- up to two languages for each combination of paradigms.

Within each group we picked languages that write things differently from each other, so that each one adds a new data point.

| Group | Languages | Why these |
|---|---|---|
| Functional | Haskell, OCaml, Gleam, Koka | Haskell and OCaml are the two big syntax families (indentation with `\x ->`, and `fun x ->` with `match ... with`). Gleam is a modern braces-and-pipes design aimed at being easy to learn. Koka has dot-call syntax (`xs.map(f)` means `map(xs, f)`) and effect handlers. |
| Logic | Prolog, Soufflé, clingo (ASP), Rego | Prolog is the original. Soufflé is industrial Datalog. clingo has integrity constraints (headless rules) and `#count` aggregates. Rego (Open Policy Agent) is the most widely deployed Datalog-like language today, and its v1 syntax moved from bare `allow { ... }` to `allow if { ... }`. |
| Object-oriented | Smalltalk, Eiffel, Ruby, Java | Smalltalk has message sending in its purest form. Eiffel has contracts and `do ... end`. Ruby has blocks with `\|x\|`. Java is the classic braces-and-`class` language. |
| Reactive | Esterel, Lustre, Svelte (runes), Excel | Esterel has synchronous ticks and `emit`. Lustre has dataflow equations over time (`pre`, `->`). Svelte has `$state` / `$derived` / `$effect`. Excel is the most widely used reactive language there is. |
| Popular | Python, JavaScript/TypeScript, SQL | These are what most learners already know. SQL is also the most familiar logic-like language. |
| Functional + logic | Flix, Curry | Flix embeds Datalog rules as first-class values in a functional language. Curry is Haskell plus free variables and non-determinism. |
| Functional + OO | Scala, F# | Both mix `match` with classes and methods. F# also has agents (`MailboxProcessor`). |
| Functional + reactive | Elm, Lucid | Elm has The Elm Architecture (messages in, new model out). Lucid is dataflow with `fby` ("followed by"). |
| Logic + OO | CodeQL, Logtalk | CodeQL classes are sets of values defined by predicates, much like Floor interfaces are relations. Logtalk adds objects and `::` messages to Prolog. |
| Logic + reactive | Dedalus, Eve | Dedalus is Datalog in time (`@next`, `@async`), very close to Floor's ticks. Eve has blocks that `search` and `commit`. |
| OO + reactive | QML, Lingua Franca | QML has property bindings and `onSignal` handlers. Lingua Franca has reactors with logical time, `state`, `input` and `output`. |
| Functional + logic + OO | Oz/Mozart, LogiQL | Oz has dataflow variables, classes and ports. LogiQL (LogicBlox) has delta rules `+p(x)` and `-p(x)` for inserting and removing facts. |
| Functional + logic + reactive | DDlog, Dyna | DDlog is incremental Datalog with Rust-like functions. Dyna has weighted rules with aggregators (`+=`, `min=`). |
| Functional + OO + reactive | Elixir, Swift | Elixir has processes, `send`/`receive`, `\|>` and `do ... end`. Swift has the `actor` keyword, `protocol` and `@Observable`. |
| Logic + OO + reactive | Bloom, Drools | Bloom (Bud) is Datalog with time-stepped merges (`<=` now, `<+` next tick, `<~` async). Drools has production rules (`when ... then`, `insert`, `retract`). |
| All four | Verse | Verse combines functional logic (failure, `for`, `if (X := ...)`), classes, and concurrency (`spawn`, `race`, `sync`). |

## Findings, concept by concept

Each table shows the notations found. The **Option** line names the switch in the Syntax tab, with Floor's original (classic) choice first.

### Blocks

| Style | Languages |
|---|---|
| `{ ... }` | Java, JavaScript, Gleam, Koka, Scala 2, Swift, Soufflé, DDlog, Flix, Rego, Lingua Franca, QML |
| indentation | Python, Haskell, F#, Elm, Scala 3, Curry, Lustre (partly) |
| `do ... end` / `... end` | Ruby, Elixir, Eiffel, Lucid, Esterel, Oz, Drools |

Braces are the most widely known. Indentation is what Python users expect, and Haskell and F# users too. `do ... end` is what Ruby and Elixir users expect.

**Option** `blocks`: braces, indent, end.

### Comments and interpolation

`//` (C family, Gleam, Soufflé, Flix, CodeQL), `#` (Python, Ruby, Elixir, Rego, Verse), `--` (Haskell, Elm, Lua, SQL, Eiffel, Lustre), `%` (Prolog, clingo, Oz). Interpolation is written `{x}` (Python f-strings, C#, Rust `format!`), `${x}` (JavaScript, Kotlin, Scala `s""`, Dart) or `#{x}` (Ruby, Elixir).

**Options** `comments`: slash, hash, dash. `interpolation`: brace, dollar, hash.

### Functions and lambdas

| Notation | Languages |
|---|---|
| `x => x + 1` | JavaScript, C#, Scala, Java (`->`) |
| `\x -> x + 1` | Haskell, Elm, Curry |
| `fun x -> x + 1` | OCaml, F#, Erlang (`fun(X) -> ... end`) |
| `lambda x: x + 1` | Python |
| `\|x\| x + 1` | Ruby blocks, Rust, Smalltalk (`[:x \| x + 1]`) |
| `fn(x) { x + 1 }` | Gleam, Koka, Elixir (`fn x -> x + 1 end`) |

For named functions, the keyword varies: `def` (Python, Ruby, Scala, Elixir, Flix), `function` (JavaScript), `fn` (Rust, Gleam, Koka), `fun` (Kotlin, OCaml for lambdas), or no keyword at all (Haskell, Elm, Curry, Verse: `f(x) = ...`).

**Options** `lambda`: arrow, backslash, python, bars. The `fn` keyword can be `fn`, `def`, `fun`, `function` or none.

### Conditional expressions

`if c then a else b` (Haskell, OCaml, Elm, F#), `c ? a : b` (C family, JavaScript, Java, Swift), `a if c else b` (Python), `if c { a } else { b }` (Rust, Gleam, Scala, Kotlin), `IF(c, a, b)` (Excel).

**Option** `conditional`: then, ternary, python.

### Pattern matching

| Notation | Languages |
|---|---|
| `match x { P => e, ... }` | Rust, Scala (`case P =>`), C# (`switch`), Gleam (`case x { P -> e }`) |
| `if x is: { P => e, ... }` | Floor |
| `case x of P -> e` | Haskell, Elm, Curry, Erlang (`case X of P -> E end`), Elixir (`case x do p -> e end`) |
| `match x: case P: ...` | Python 3.10+ |
| `match x with \| P -> e` | OCaml, F# |

**Option** `match`: rust, haskell, python, if.

Floor accepts `if x is: { 1 => "one", < 10 => "small", n => "other: {n}" }` alongside `match`.
The colon introduces an arm list. The subject is evaluated once and the first matching arm wins.
`<`, `<=`, `>` and `>=` abbreviate guards. For other tests, give the subject a short local name:
`n if n % 2 = 0 => "even"`. A final `else =>` discards the value like `_ =>`.

For one pattern, use `if result is Some(x) then x else 0` or `if result is Some(x) { emit print(x) }`.
For independent conditions, use `if { cold => "coat", wet => "umbrella", else => "hat" }` with a final `else`.
These forms also work in rule equations, e.g. `rule band(x, y) if input(x), y = if x is: { > 10 => 1, else => 0 }`.

### Chaining calls

There are three families:

| Family | Notation | Languages |
|---|---|---|
| Nested calls | `sum(map(xs, f))` | Python's builtins, Lisp, SQL, Excel |
| Pipes | `xs \|> map(f) \|> sum` | F#, OCaml, Elm, Elixir, Gleam, R (`\|>`), Flix |
| Methods | `xs.map(f).sum()` | JavaScript, Java, Ruby, Scala, Swift, Kotlin, Koka, C# LINQ |

Koka's insight is the important one. `x.f(a)` can simply mean `f(x, a)`: there's no object, method lookup or `this`. The same holds in D, Nim and Rust's trait methods. Floor's parser does exactly this, so the method form costs nothing in the semantic model.

**Option** `chains`: pipe, nested, method. All three produce the same model; only the printer's choice differs.

### Operators

| Concept | Notations |
|---|---|
| and, or, not | `and/or/not` (Python, Haskell `not`, SQL, Lua, CodeQL), `&& \|\| !` (C family, JavaScript, Java, Swift, Rust) |
| equality | `==` (most), `=` (SQL, OCaml, F#, Prolog unification, Excel, Verse) |
| not equal | `!=` (C family, Python), `<>` (SQL, OCaml, F#, Excel), `/=` (Haskell), `\=` (Prolog) |
| in a list | `x in xs` (Python, SQL, AsciiMath, Typst), `xs.contains(x)` (Java, Rust, Swift), `x ∈ xs` (mathematics) |
| between two values | `a <= b < c` (mathematics, Python, Raku, Julia), `a <= b && b < c` (most) |
| concatenation | `++` (Haskell, Elm, Elixir lists), `+` (Python, JavaScript, Java), `^` (OCaml strings), `<>` (Elixir strings, Gleam), `&` (Excel), `\|\|` (SQL) |
| spread / rest | `...xs` (JavaScript), `*xs` / `**d` (Python), `..xs` (Rust), `\| rest` (Prolog, Erlang) |

Floor keeps only `<` and `>` for ordering in its model. `a != b`, `a <= b` and `a >= b` are written as `not (a = b)`, `not (a > b)` and `not (a < b)`. To make these always agree, comparison is total, NaN included. `a <= b < c` is an `and`, marked so that it prints as it was written. Minimal and Lisp write it out.

**Options** `logicOps`: words, c, single (`& | !`). `definition`: equals (`=`), is (`is`). `equality`: double (`==`), single (`=`). `comparisons`: full, minimal (no `!=`, `<=`, `>=`). `concat`: plusplus, caret. `spread`: dots, star.

### Facts and rules

| Notation | Languages |
|---|---|
| `head :- body.` | Prolog, Soufflé, clingo, DDlog, Flix, Dedalus, Logtalk |
| `head if { body }` / `head if body` | Rego v1, Verse (`if (...)`) |
| `head <- body.` | LogiQL |
| `predicate p() { body }` / `where` | CodeQL, SQL (`CREATE VIEW ... WHERE`) |
| `rule "n" when body then ... end` | Drools |
| `path(x) min= ...` | Dyna |

`:-` is the most common spelling among logic languages. It is also the single least familiar token for anyone who hasn't used Prolog. Rego, which is used far more widely than any other language in this group, added `if` to every rule in v1 so that policies read as English. Writing the neck as `if` costs nothing: `rule ancestor(a, d) if parent(a, m), ancestor(m, d)` reads as a sentence.

On keywords before clauses, Prolog and Datalog write bare clauses, while Floor writes `fact` and `rule` so that a learner can see which is which. Both are available.

**Options** `rules`: neck, if. `clauseKeywords`: on, off.

### Negation, comprehensions and aggregates

Negation is `not` (Floor, clingo, Rego, CodeQL, SQL `NOT EXISTS`, Python), `\+` (Prolog) or `!` (Soufflé, Flix).

Comprehensions and aggregates:

| Notation | Languages |
|---|---|
| `[x \| x <- xs, p]` | Haskell, Erlang, Curry, Rego (`[x \| some x in xs; p]`) |
| `[x for x in xs if p]` | Python, Elixir (`for x <- xs, p, do: x`), Scala (`for ... yield`), Verse (`for`) |
| `#count{ X : p(X) }` | clingo |
| `count : { p(x) }` | Soufflé |
| `findall(X, p(X), L)` | Prolog |
| `SELECT COUNT(*) FROM ... WHERE ...` | SQL |

Floor's comprehensions are queries, so `[c | parent(p, c)]` already works as an aggregate (`len([...])`). Python's `for` form becomes `[c for parent(p, c)]`, read as "c, for each answer to parent(p, c)", and `[x for x in xs if x > 2]` reads exactly as Python does.

**Option** `comprehension`: bar, for.

### Constraints

Floor's `never` rolls back a tick that breaks a rule, and `warn` only flags it. Similar ideas elsewhere:

- integrity constraints: clingo's headless `:- body.` and LogiQL's `->`;
- Eiffel's `invariant`, and SQL's `CHECK` and `ASSERTION`;
- Rego's `deny contains msg if ...`, which comes with a message, like Floor's.

**Vocabulary**: never as `never`, `invariant` or `constraint`.

### Actors and objects

| Concept | Notations |
|---|---|
| the thing | `actor` (Swift, Akka, Pony), `class` (Java, Python, Ruby, Scala, CodeQL, Oz), `reactor` (Lingua Franca), `object` (Logtalk, Scala) |
| state | `state` (Lingua Franca, React), `var` (Swift, Scala), `attr` (Ruby `attr_reader`), bare fields (Java, JavaScript, Python) |
| update | `:=` (Smalltalk, Eiffel, Pascal, Go, Rego, Verse `set x =`), `=` (C family, Python, Ruby), `<-` (OCaml and F# fields) |
| `self` | `self` (Smalltalk, Python, Ruby, Swift, Rust), `this` (Java, JavaScript, C#, Scala), `Current` (Eiffel) |
| handler | `on msg(x)` (QML `onClicked`, Lingua Franca `reaction`), `def msg(x)` (Python, Ruby), `receive` (Erlang, Elixir), `handle_cast` (Elixir GenServer) |
| send | `pid ! msg` (Erlang, Elixir), `obj msg: x` (Smalltalk), `obj::msg` (Logtalk), `ch <- v` (Go), `obj.msg(x)` (most OO), `{Send P M}` (Oz) |
| create | `spawn` (Erlang, Elixir, Verse), `new C(...)` (Java, JavaScript), `C.new` (Ruby), `C(...)` (Python, Swift) |
| interface | `interface` (Java, TypeScript), `protocol` (Swift, Elixir), `trait` (Scala, Rust), `: I` (C#, Kotlin), `implements` (Java, TypeScript) |

The most important finding: **for an OO programmer, `self.balance = self.balance + x` and `@bank.audit(self)` look like ordinary method code**, even though Floor's model is very different (state is a series of immutable values, and sends are delivered next tick). The parser desugars `self.field` into a reference to the actor's state and `x.msg(...)` into an asynchronous send. Floor's checker still explains where the meaning differs, for example that a send arrives next tick.

**Options** `send`: arrow, dot, bang. `assign`: walrus, equals, self. `implements`: colon, keyword. `spawn`: decl (`spawn @a = C()`), assign (`@a = new C()`). **Vocabulary**: actor (`actor`, `class`, `object`, `reactor`), interface (`interface`, `protocol`, `trait`), state (`state`, `var`, `attr`, none), on (`on`, `def`, `receive`, none), spawn (`spawn`, `new`) and self (`self`, `this`, `me`).

### Reactions and time

| Concept | Notations |
|---|---|
| react to a change | `when` (Floor, Drools), `$effect` (Svelte), `every ... do` (Esterel), `on` (QML signal handlers), triggers (SQL), subscriptions (Elm) |
| next tick / time | `@next` (Dedalus), `<+` (Bloom), `pre` / `->` (Lustre), `fby` (Lucid), `after` (Lingua Franca) |
| effects | `emit` (Esterel), `output` (Lingua Franca), `Cmd` (Elm) |
| add / remove facts | `insert` / `retract` (Drools, Prolog `assert`/`retract`), `INSERT` / `DELETE` (SQL), `+p(x)` / `-p(x)` (LogiQL deltas), `<+` / `<-` (Bloom) |
| live queries | `show` (Floor), `$derived` (Svelte), property bindings (QML), cells (Excel), materialised views (SQL) |

Dedalus and Bloom confirm Floor's model: updates take effect at the next tick, and sends are asynchronous. Their notations (`<+`, `@next`) are compact but unfamiliar. Of all of them, only `insert` and `delete` are widely known.

**Options** `updates`: words, signs (`+fact`, `-fact`). **Vocabulary**: insert (`insert`, `assert`), retract (`retract`, `delete`), emit (`emit`, `effect`, `output`), when (`when`, `whenever`, `upon`). Relations can be `rel`, `relation` or `table`, and types `type`, `data` or `enum`.

### Imports

| Notation | Languages |
|---|---|
| `from random import choice` | Python |
| `import { choice } from "random"` | JavaScript, TypeScript |
| `use random::choice` | Rust, PHP |
| `import random (choice)` | Haskell |

**Option** `imports`: from (the file first), names (the names first). Both orders can be read in every syntax; the option picks the one that is printed. **Vocabulary**: use (`use`, `import`)

## What changed: the Recommended preset (the default)

The **Recommended** preset builds on classic Floor. The survey suggested familiar ways to write rules and calls. The [equation solver](equations.md) also gave us a reason to distinguish definitions from equality:

| Change | Classic | Recommended | Evidence |
|---|---|---|---|
| Definition | `fn square(x) = x * x` | `fn square(x) is x * x` | Like the mathematical ≔, `is` tells the reader which side is being defined. |
| Equality in expressions | `square(4) == 16` | `square(4) = 16` | The same `=` as in a query, `square(x) = 16`. Knowing both sides turns the equation into a test. |
| Rule neck | `rule p(x) :- q(x)` | `rule p(x) if q(x)` | Rego v1, Verse, plain English. `:-` is the least familiar token in the language. |
| Comprehensions | `[x \| x in xs, x > 2]` | `[x for x in xs if x > 2]` | Python, the most widely taught language. Elixir, Scala and Verse use `for` too. |
| Chains | `xs \|> map(f) \|> sum` | `sum(xs.map(f))` | Method chains are known from JavaScript, Java, Python, Ruby, Swift and Kotlin. Koka shows they can mean plain calls. |
| Relations | `rel` | `relation` | DDlog. A full word helps first-time readers. |
| Removing facts | `retract` | `delete` | SQL. `retract` is Prolog and Drools jargon. |

Recommended still accepts `=` in definitions and `==` in expressions and queries. To change just the definition spelling, set `definition: equals` instead of `definition: is` in front matter. The other presets keep their existing defaults.

What we kept, and why:

- **Braces**: the most widely known block style. Indentation is one click away.
- **`match` with `=>`**: Rust, Scala and C# use it. It also keeps one arrow for one idea, since lambdas use `=>` too.
- **`:=` for state updates**: `n := n + 1` relates two states, not two equal values in one state. Smalltalk, Eiffel and Pascal also use `:=` for assignment.
- **`<-` for sends**: like Go's channel send, it shows the message going somewhere, and it looks different from a call, because it is not one (it arrives next tick).
- **`and`/`or`/`not`**: Python's words for Boolean operations.
- **`fact`, `rule`, `never`, `warn`, `when`, `actor`**: these name Floor's concepts. Respelling them as `class` or `def` helps people with recognition, but hides that an actor is not a class and a handler is not a method. The Python-like and JavaScript-like presets do that respelling for people who want it.

Recommended is Floor's default syntax: the examples, the reference, the guide, the command line and the playground all use it. Classic Floor remains available as a preset, and `npm run floor -- file.floor --syntax classic` runs older programs.

## The other presets

| Preset | For people who know | It reads like |
|---|---|---|
| Recommended (Floor itself) | most languages | `rule ancestor(a, d) if parent(a, d)`, `[x for x in xs if x > 2]` |
| Subject-first | mathematical definitions and Datalog | `square(x) is x * x`, `parent("Ada", "Ben")`, `ancestor(a, d) if parent(a, d)` |
| Classic Floor (the original) | Prolog, ML | `rule ancestor(a, d) :- parent(a, d)`, `@ana <- go("cave")` |
| Python-like | Python | indentation, `#`, `def`, `class Savings(owner) implements Account:`, `self.balance = ...`, `@bank.audit(self)`, `lambda x: ...`, `match/case` |
| JavaScript-like | JavaScript, TypeScript, Java | `function`, `class`, `x => ...`, `c ? a : b`, `&&`, `${}`, `this.x = v`, `@a = new C()` |
| Ruby/Elixir-like | Ruby, Elixir | `do ... end`, `#{}`, `\|x\| ...`, `case x of P -> ...`, `def`, `attr` |
| Haskell/ML-like | Haskell, Elm, OCaml | indentation, `--`, `\x -> ...`, `case ... of`, `data`, functions without a keyword |
| Two-letter | the challenge below | `ty`, `fn`, `mt`, `ac`, `on`, `me`, `!`, `&`, `\|` |

All presets produce the same semantic model for every example, keep comments in order, print stably, and run with identical histories. `tests/syntax.test.ts` checks this, plus 40 random combinations of options.

A file names its syntax in front matter: a preset, then any of these options and spellings (`syntax: python`, `lambda: arrow`, …). Without front matter a file uses the latest default. A number pins a version: `syntax: 1` is classic Floor, `syntax: 2` is the earlier Recommended preset with `=` definitions and `==` comparisons, `syntax: 3` is today's notation with [the older forms](language.md#older-forms), and `syntax: 4` is today's Recommended preset. See [learn.md](learn.md#front-matter).

### Subject-first

Choose **Subject-first** in the playground or put `syntax: subject-first` in front matter. It combines `clauseKeywords: false` and an empty `fn` keyword with `subjectFirst: true`. This last option shortens types (`Color is Red | Blue`), functions (`square(x) is x * x`), aliases (`friends is knows`), specializations (`route is reach(road)`) and named spawns (`@ana is Player()`).

The parser uses the declaration's shape, not the names in scope. `ready()` asserts a fact; `relation ready()` declares a schema. `child(c, p) is parent(p, c)` defines a function; use `relation child(c, p) is parent(p, c)` for a writable alias. `child(c, p) if parent(p, c)` derives rows instead.

### Marks on names

Try **Syntax > Binding sigils** in the playground to rewrite a program without changing its meaning. This option is independent of the two-letter `minimal` syntax preset. Set `sigils: minimal` or `sigils: explicit` in front matter, or preview a conversion without changing the source file:

```bash
npm run floor -- examples/10-roundtrip.floor --convert recommended --sigils explicit
```

| `sigils` | Query | Passing a function | Actor state |
|---|---|---|---|
| `current` (default) | `point(x)` | `xs.map(square)` | `n := n + 1` |
| `minimal` | `point(?x)` | `xs.map(&square)` | `n := n + 1` |
| `explicit` | `point(?x)` | `xs.map(&square)` | `$n := $n + 1` |

The two opt-in profiles still accept unmarked names. The printer marks query variables throughout their scope, not parameters or local bindings. `&` marks a named function used as a value, including a computed relation, not a direct call or a stored table. `$` marks actor-owned state, including transition fields, not public queries such as `Counter.n(@ana, ?value)`. Concrete actor identities always use `@`. Use `--sigils` without `--convert` to run a file without front matter in that profile.

## The two-letter challenge

The challenge: every keyword must be exactly two ASCII letters, and every operator exactly one ASCII symbol. So `if` and `=` are fine, but `and` and `:-` are not.

### Keywords

| Concept | Word | Mnemonic |
|---|---|---|
| type | `ty` | **ty**pe |
| fn | `fn` | Rust, Gleam |
| let | `my` | Perl |
| else, then | `el`, `th` | |
| match | `mt` | **m**a**t**ch |
| true, false | `tt`, `ff` | logic notation |
| show | `sh` | |
| rel, fact, rule | `rl`, `ft`, `ru` | (with clause keywords off, facts and rules are bare: `parent("Ada", "Ben")`, `ancestor(a, d) if parent(a, d)`) |
| never, warn | `no`, `nb` | "no!" and *nota bene* |
| for | `ea` | **ea**ch |
| actor, interface, implements | `ac`, `tr`, `is` | **tr**ait |
| state, pub | `st`, `pb` | everything is private until `pb` |
| on (handler), when | `on`, `on` | the same word: handlers only occur inside actors, reactions only at the top level |
| spawn, self | `mk`, `me` | **m**a**k**e |
| insert, retract | (signs) | `+fact`, `-fact`, as in LogiQL |
| emit | `io` | input/output |
| now | `nw` | |
| from, use (imports) | `fr`, `us` | |
| fixed words | `if`, `in`, `at`, `of`, `do` | already two letters |

### Operators

| Classic | Two-letter | Idea from |
|---|---|---|
| `:-` | `if` | Rego, and a two-letter keyword is allowed |
| `<-` (send) | `!` | Erlang, Elixir |
| `:=` (update) | `=` | C family |
| `==` | `=` | SQL, OCaml, Prolog |
| `!=`, `<=`, `>=` | `!(a = b)`, `!(a > b)`, `!(a < b)` | — |
| `and`, `or`, `not` | `&`, `\|`, `!` | |
| `++` | `^` | OCaml strings |
| `...` | `*` | Python |
| `=>` (match arm) | `:` | Python's `case P:`, with the `case` word left out |
| `x => e` | `\|x\| e` | Rust, Ruby, Smalltalk |
| `\|>` | `.` (method chains) | Koka |
| `insert p(x)` | `+p(x)` | LogiQL |

Here is a handler and a reaction from the story example:

```
ac Character(pb name) {
  pb st mood = Calm
  pb st place = "village"
  pb on go(to) {
    place = to;
    +went(me, to, nw)
    io narrate("{name} goes to the {to}.")
  }
}
on together(a, b), knows(a, s), !knows(b, s), Character.name(a, teller) {
  b ! learn(s, teller)
}
```

### What it costs

It works: every example converts and runs identically, and a test lexes the printed examples and checks every keyword and operator token. But it shows where multi-character operators earn their keep:

- **`<=` becomes `!(a > b)`.** This is harder to read. It needed comparisons to be total (NaN included), so that `!(a > b)` and `a <= b` always agree.
- **`=` means three things**: equality in expressions, a binding in queries (`n = len(...)`), and a state update in handlers. Position tells them apart, but a reader has to know the positions.
- **`|` means three things**: or, the comprehension bar, and lambda bars. The parser decides by position, and the printer adds parentheses where needed (`[(a | b) | x in xs]`).
- **`+fact` after an expression needs `;`.** In a braces block, a line starting with `+` or `-` could continue the previous expression. The printer inserts the `;` automatically.
- **Two-letter words are opaque.** `nb` and `lo` mean nothing until you're told. The point of the challenge is that the *concepts* stay visible, because each has its own word; it is not a readability win.

The challenge is useful as a stress test. It proves that the semantic model has no hidden dependency on any particular token, and it pushed several of the design's fixes: total comparison, statement separators, and position-based parsing of `=` and `|`.

## Adding a form

A new part of the language is designed in Floor's own notation and nowhere else:

1. Read it in the parser and write it in the printer. The other presets share both, so they write it the same way. A new keyword goes into `CLASSIC_WORDS`, where every preset finds it, and into the list in `tests/syntax.test.ts` of words that Two-letter leaves alone.
2. Lisp has a parser and printer of its own (`lisp-*.ts`). Give it the form if that takes a few lines. If not, `fail` with a message that Lisp can't write it, and leave Lisp out where the tests go through the presets.
3. Put the form in [examples/00-learn.floor](../examples/00-learn.floor). `tests/learn.test.ts` tries that program in every preset, so a feature's own tests don't have to.

### Adding an option

There should be no need for more. If there is:

1. Add the field to `SyntaxOptions` in `src/lang/syntax/options.ts`, with its value in `CLASSIC` (which `RECOMMENDED` builds on), and describe it in `FEATURES` (title, help, and the languages each choice comes from).
2. Teach the lexer its tokens (`punctuation()`), the parser to read it, and the printer to write it. Desugar to the existing model: if you need a new kind of node in `core/model.ts`, it is probably a new concept rather than a new notation.
3. If some combinations can't work, say so in `validate()`.
4. Run `npm test`. The round-trip, run-history and random-combination tests will catch most mistakes.
