# Floor language reference

A file is in the latest version of Floor unless it starts with [front matter](learn.md#front-matter) that says otherwise: `syntax: 4` pins this version, and `syntax: 3` is the last one with [the older forms](#older-forms). What a program needs of its runtime is said in [comments](#comments-for-the-runtime). [Learn X in Y minutes](learn.md) has the whole language at a glance, as one program.

This reference describes the JavaScript runtime, with everything that is being tried out. [The specification](../spec/README.md) says how settled each part is, and is what any other runtime goes by. Nothing is final yet.

What a program means doesn't depend on how it is written, so Floor can show one in [other looks](learn.md#other-looks) too. This reference has only its own.

A Floor program is a list of top-level declarations, in any order. Comments are `// line` and `/* block */`. Statements and declarations need no separators; `;` is allowed.

## Definitions, equality and updates

| Written | Example | Meaning |
|---|---|---|
| `is` | `fn square(x) is x * x` | Define a name in terms of the right-hand side. |
| `=` | `square(4) = 16` | Compare two values in an expression. The result is `true` or `false`. |
| `=` | `square(x) = 16` | Find bindings that satisfy an equation in a query. Here `x` can be `-4` or `4`. |
| `:=` | `n := n + 1` | Update the actor's own field in a handler. The right-hand side reads the old value. |

`is` is contextual: it marks definitions in `fn`, `let`, `type`, relation aliases, initial `state` and named `spawn` declarations. Rules use `if`.

Floor also accepts `=` in definitions and `==` as an alias for `=` in expressions and queries.

When migrating queries from version 2, parenthesize a comparison or Boolean expression being bound as a value: `p = (x > 0)` or `p = (a and b)`. Since version 3, `=` has comparison precedence just like `==`, so `p = x > 0` is two comparisons in a row, which is an error, and `p = a and b` means `(p = a) and b`.

## Values

| Value | Examples | Notes |
|---|---|---|
| Number | `3`, `2.5`, `1e3` | 64-bit floats, and always finite: a calculation that is too large is an error |
| String | `"hi"`, `"total: {a + b}"` | `{expr}` interpolates; `\{` for a literal brace, `\n`, `\r`, `\t`, `\u{e9}` for other characters. [Made of characters](#text) as a reader sees them |
| Boolean | `true`, `false` | Conditions must be booleans: there is no truthiness |
| List | `[1, 2, 3]`, `[x, ...rest]` | |
| Record | `{name: "Ana", age: 3}`, `{...r, age: 4}`, `{name}` | Copy-with-changes via `...` |
| Constructor | `Calm`, `Angry(@ben)`, `Some(3)`, `None` | Declared with `type`; `Some`/`None` and `Ok`/`Error` are [built in](#a-value-or-what-went-wrong) |
| Actor reference | `@ana`, `self` | Identity of an actor |
| Function | `fn` declarations, `x => x + 1`, `(a, b) => a * b` | One with a name [can be stored in a row](#functions-in-rows); a lambda can't |

All values are immutable. Equality (`=`) is structural.

## Functional

```floor
type Shape is Circle(r) | Rect(w, h)
fn area(s) is match s {
  Circle(r) => 3.14159 * r * r,
  Rect(w, h) if w = h => w * w,
  Rect(w, h) => w * h,
}
show area(Rect(2, 3))
```

- `fn name(params) is expr` declares a pure function. Functions may be recursive and mutually recursive: [recursion is the loop](#loops).
- `let name is expr` at the top level defines a **constant**: `let vowels is "aeiou"`. Its value is worked out once, and like a function it can't read facts.
- Expressions: `if c then a else b`, `let pat is e in body`, `match e { pat [if guard] => e, ... }`, lambdas, calls, field access (`r.name`, or a constructor's field `Rect(2, 3).h`).
- Method-style calls: `x.f(a)` is the call `f(x, a)`, so calls chain left to right: `xs.filter(odd).map(square).sum()`. Nothing is looked up on `x`; any function works this way, and so does any relation (see [Subject first](#subject-first)).
- Operators, loosest first: `or`, `and`, `not`, comparisons `= != < <= > >=` and [`x in xs`](#in-a-list-and-between-two-values), `++` (join strings or lists), `+ -` (`+` joins a string with anything), `* / %`, unary `-`. `%` goes with [`div`](#whole-numbers).
- Comprehensions: `[expr for query]` builds a list from the solutions of a query ([see below](#queries)). Over a list it gives every element, in order: `[x * 2 for x in [3, 1, 3] if x > 1]` is `[6, 6]`. The query's items can be separated by `for`, `,` or `if`, so the Python form reads as you'd expect.
- `show expr` prints a value when the program loads.
- Functions are **pure**: the checker rejects a function that reads a relation, uses `now` or uses `self`, unless it declares `! reads` or `! time` (see [Effects](#effects)).

### Function clauses

Put patterns directly in the parameter list. As with actor handlers, Floor tries clauses in source order. The first clause whose arguments match and whose optional `if` guard holds supplies the result. A false guard tries the next clause; an error in the selected body does not.

```floor
fn length([]) is 0
fn length([_, ...rest]) is 1 + length(rest)

fn describe(Some(n)) if n < 0 is "negative"
fn describe(Some(_)) is "nonnegative"
fn describe(None) is "missing"

fn same(x, x) is true
fn same(_, _) is false
```

Repeated names in a pattern require equal values. The clauses form one function, so `map(xs, describe)` works as usual. All clauses take the same number of arguments. Type annotations must agree; declare `!` effects on every clause or none. Put a catch-all last. The checker warns about missing cases it can identify. An unmatched call raises an error, not `None`.

Computed relations (`relation ... => ...`) use the same ordered clauses. Ordinary relation rules (`relation ... if ...` without `=>`) still contribute **all** their answers, regardless of order.

```floor
fn safe_div(_, 0) is None
fn safe_div(a, b) is Some(a / b)
```

### Patterns

Used by `match`, `let`, `in`, `=` in queries, the parameters of functions, lambdas and handlers, and the arguments of relation atoms: `_`, a name (binds it, or compares if already bound; in a query, also if it is one of the program's constants or functions), a literal, `@ref`, `Ctor(p, ...)`, `[p, ...]`, `[p, ...rest]`. In a `match`, a function clause or a handler, `p | q` is **either** pattern, if both bind the same names.

```floor
fn protein(codon) is match codon {
  "UUU" | "UUC" => "Phenylalanine",
  "UAA" | "UAG" | "UGA" => "STOP",
  _ => "?",
}
fn weekend("Sat" | "Sun") is true
fn weekend(_) is false
test "patterns" {
  expect weekend("Sun"), not weekend("Mon")
  expect protein("UUC") = "Phenylalanine"
  expect [[1, 2], [3, 4]].map(([x, y]) => x * y) = [2, 12]
  expect forall [i, x] in ["a", "b"].numbered(0) { i < 2 }
}
```

### Loops

Recursion is the only loop. A **tail call**, one whose result is the caller's result, costs no space, so a loop can go round as often as it needs:

```floor
fn count_up(n, total) is if n = 0 then total else count_up(n - 1, total + 1)
show count_up(100000, 0)
```

A call that still has work to do afterwards, as in `1 + length(rest)`, has to be remembered. Several hundred to 3,000 can wait at once, depending on the host. Past that the error says to pass the result so far along, as above.

**A runaway loop is stopped, not waited for.** That is up to whoever runs the program: 10 million calls for one evaluation, unless the host says otherwise (`stepLimit`, or `--step-limit` on the command line). A program that needs more can say so in [a comment](#comments-for-the-runtime), `// runtime: steps 50000000`. The host's own limit still goes first.

### A value, or what went wrong

`Option(T)` is `Some(x)` or `None`, for what may be missing. `Result(T, E)` is `Ok(x)` or `Error(e)`, for what may fail and should say why. Both have two functions: `map` changes the value inside, and `and_then` goes on to a step that may fail too. Without a value they change nothing. `or_error` makes a `Result` of an `Option`, by saying what it means that nothing is there.

```floor
type Fault is NotANumber(text: String) | Negative(n: Number)
fn read(text: String): Result(Number, Fault) is
  number(text).or_error(NotANumber(text))
fn root(n: Number): Result(Number, Fault) is if n < 0 then Error(Negative(n)) else Ok(sqrt(n))

test "one failure stops the rest" {
  expect read("16").and_then(root).map(n => n + 1) = Ok(5)
  expect read("0").map(n => n - 1).and_then(root) = Error(Negative(-1))
  expect read("x").and_then(root) = Error(NotANumber("x"))
  expect Some(3).map(n => n + 1) = Some(4)
}

relation price(item: String key, cents: Number)
fact price("tea", 300)
fn cost(item, qty) ! reads is price[item].or_error("no price for {item}").map(c => c * qty)

test "a lookup that says what was missing" {
  expect cost("tea", 2) = Ok(600), cost("jam", 1) = Error("no price for jam")
}
```

### Text

Text is made of **characters as a reader sees them**. An accented letter, a flag or a family emoji is one, however many codes it is stored as. `len`, `chars`, padding and `split("")` all count this way. `reverse`, `take`, `drop` and the like are for lists, so ask for the characters first: `"abc".chars().reverse().join()` is `"cba"`. Whether a text should [be such a list itself](questions.md#later) is open.

```floor
test "text" {
  expect len("né 👨‍👩‍👧") = 4
  expect "añb".chars() = ["a", "ñ", "b"]
  expect "7".digit() = Some(7), "x".digit() = None
  expect number("-2.5") = Some(-2.5), number("2 or 3") = None
  expect [d for c in "1-2".chars(), c.digit() = Some(d)] = [1, 2]
  expect "a-b-c".replace("-", " ") = "a b c", "ab".repeat(2) = "abab"
  expect "7".pad_left(3) = "  7", "7".pad_left(3, "0") = "007"
}
```

`number` reads what a program could write as a number, with or without a `-` in front, and nothing else: not `""`, `" 7"` or `"0x10"`.

Which codes make one character is Unicode's to say, and it adds to them. So two hosts with different versions of Unicode can disagree about a new emoji.

### Whole numbers

`div(a, b)` divides and rounds down, and `a % b` is what is left, so `a` is always `div(a, b) * b + a % b`. With a positive `b` the rest is never negative: `-7 % 3` is `2`, and `div(-7, 3)` is `-3`.

### In a list, and between two values

```floor
fn days_in(month) is if month in [4, 6, 9, 11] then 30 else 31
fn chance(p) is 0 <= p <= 1
fn weekday(day) if not day in ["Sat", "Sun"] is true
fn weekday(_) is false
```

- **`x in xs`** says whether a list has a value. It goes wherever a condition can: in functions, `if`, guards and queries. In a query it can also [find `x`](#queries).
- It is for lists. A part of a text is `"floor".contains("oo")`.
- **`a <= b < c`** is `a <= b and b < c`. All of a chain goes the same way, `<` with `<=` or `>` with `>=`, and `=` can't be part of one.
- `let x is e in …` has an `in` of its own. To ask about a list there, use brackets: `let small is (n in [1, 2]) in …`.

### Order

Numbers, texts, booleans and lists can be compared with `<` and sorted. So can the constructors of a type without fields, in the order it declares them: with `type Level is Low | Medium | High`, `Low < High`. In a sorted list `None` is after every `Some(x)`, records go field by field, and actors by name, with `@person2` before `@person10`.

### Built-in functions

Every program has the **prelude**: `len empty contains map filter fold range count sum min max any all str show getOr and_then or_error`. `str` gives a value's display form and `show` its source form.

The others are in [libraries](#the-standard-library). The command line and the playground bring these into scope, so there they need no import:

| Library | Functions |
|---|---|
| `unstable_math` | `abs floor ceil round sqrt pow ln log div clamp avg` |
| `unstable_strings` | `upper lower trim split join startsWith number chars digit replace repeat pad_left pad_right` |
| `unstable_lists` | `find first last nth rest take drop reverse sort sortBy unique flatten zip numbered windows` |
| `unstable_values` | `keys get has` (records), `typeOf` |

`ln(x)` is the natural logarithm, and `log(x)` the one to base ten. For another base, divide: `ln(8) / ln(2)`. Only a number above 0 has a logarithm.

`min` and `max` take a list or several arguments. `first`, `last`, `nth` and `find` return `Some(x)` or `None`. `["a", "b"].numbered(1)` is `[[1, "a"], [2, "b"]]`, and `[1, 2, 3].windows(2)` is `[[1, 2], [2, 3]]`.

## Imports and libraries

```floor sketch
from unstable_random use roll, shuffle        // a library: a bare name
from "dice.floor" use Throw, points as worth  // a file: a path in quotes
use pick from unstable_random                 // either order can be read
```

**A definition is private to its file until `pub` makes it public**, as in Rust:

```floor
type Side is Heads | Tails                    // only this file can name it
pub fn toss(n) is if n % 2 = 0 then Heads else Tails
pub relation tossed(who, side)
pub actor Tosser(name) { }
```

`pub` goes before a function, relation, fact, rule, type, record, interface or actor class. A function or relation with several clauses needs it on one of them.

**An import lists names, and only those come in.** A definition brings whatever it needs with it, but the program can't name those helpers. In the State tab, `--types` and explanations, a private name shows the file it belongs to, like `dice/side`. `as` gives a definition another name, which must keep its capital or lack of one.

A file can pass on what it imports: `pub from "dice.floor" use roll`. So a library can be split into files and still be imported from one.

A path is relative to the file that writes it. An imported file can import too, from libraries or from other files, circles included. It can have its own front matter; without it, it is read in the program's syntax.

| Can be imported, if `pub` | Stays in its file |
|---|---|
| Functions | Particular actors (`spawn @ana`), and definitions that mention one |
| Relations, with their facts and rules, and aliases | `at` blocks |
| Types and records, with their constructors | `when`, `never`, `warn` |
| Interfaces and actor classes | `show`, `test` |

So importing from a file never runs it, and a file can have its own actors and tests for when it is the program. **Checks aren't imported either**: a `never` has no name to list, so a program that wants a file's invariant has to state it. Importing the relation of its counterexamples helps.

An imported relation is one relation, shared by every file that imports it. A fact or a rule for it in any of the program's files adds to it. An actor class brings its tables, but not the rows of particular actors. Anything else of the same name, such as a function or a second signature, is an error that suggests `as`.

**Importing the same thing twice is fine**, and so is importing what is in scope already. The second import changes nothing.

Names inside an imported file keep their meaning. If the program has its own `first` or `closure`, the file still gets the built-in one.

These are errors, each saying what to do: a missing file or name, a private definition, one name for two different things, a constructor without its type, a name that the other file itself imports without passing it on (import it from where it is defined), and `@ana` in a list. A file's definitions that nothing asks for are read but not checked. Run or test the file by itself to check all of it.

### The standard library

What a program can name without defining it comes in three layers:

1. **The prelude** is in every program: types such as `Number` and `Option`, `Some` and `None`, `now`, and the [functions](#built-in-functions) programs can hardly be written without. Importing one is an error that says so.
2. **The environment** is what whoever runs the program brings into scope. The JavaScript one, used by the command line and the playground, brings in every library except `unstable_numbers`, `unstable_random` and `unstable_probability`.
3. **Libraries** can be imported in any environment.

| Library | Holds |
|---|---|
| `unstable_math`, `unstable_strings`, `unstable_lists`, `unstable_values` | [Built-in functions](#built-in-functions) |
| `unstable_relations` | [The library of relations](#relations-that-take-relations): `closure`, `transitive`, … |
| `unstable_numbers` | Less common mathematics: `product gcd lcm factorial binomial` |
| `unstable_random` | Choices that look random |
| `unstable_probability` | [Weights as logarithms, and checks](#probability), for probability models |

**Names starting with `unstable_` can change or go in any version.** A library loses the prefix when it is finished.

To see what a program really depends on, run it with only the prelude, or with libraries you name. In the playground, tick **Prelude only** above the editor. A host passes [`env`](embedding.md#the-boundary-language-and-host).

```bash
npm run floor -- examples/14-imports/main.floor --env none
```

A name that is missing says where it is: `Unknown function or relation 'sqrt'. It is in unstable_math. To import it: from unstable_math use sqrt`. A program's own definition wins over one from the environment.

**`unstable_numbers`** has the names from mathematics that few programs need. They have to be imported, so `product` and the rest stay free for a program's own relations:

| Function | Gives |
|---|---|
| `product(xs)` | All the numbers of a list multiplied together. Of none, 1 |
| `gcd(a, b)`, `lcm(a, b)` | The greatest whole number that divides both, and the least that both divide |
| `factorial(n)` | How many ways there are to put `n` things in order |
| `binomial(n, k)` | How many ways there are to choose `k` of `n` things |

```floor
from unstable_numbers use product, gcd
show product([2, 3, 4])     // 24
show gcd(12, 18)            // 6
```

What takes a whole number gives an error for any other: `No clause of 'gcd' handles gcd(1.5, 2)`.

**`unstable_random`** makes choices that look random:

| Function | Gives |
|---|---|
| `uniform(seed)` | A number from 0 up to, but not including, 1 |
| `chance(p, seed)` | `true` with probability `p` |
| `between(lo, hi, seed)` | A whole number, both ends included |
| `roll(sides, seed)` | One roll of a die, `1` to `sides` |
| `pick(xs, seed)` | `Some(x)` for one element of a list, `None` if it is empty |
| `shuffle(xs, seed)` | The list in a random order |

**The seed is always the last argument, and the same seed always gives the same answer.** So these are ordinary pure functions: a run can be replayed and tested, and a rule can use them. A seed is any value except a function. Put in it whatever should make this draw different from the others:

```floor
from unstable_random use chance, roll
actor Fighter() {
  pub on attack(other) {
    let hit is chance(0.6, [now, self, "hit"])
    let damage is roll(8, [now, self, "damage"])
  }
}
```

Two calls with the same function and seed are the same draw: an actor that rolls twice in one tick needs something else in the seed, such as a counter. Different functions given one seed don't move together. 

Every run of the program is the same until a seed changes. For a different run each time, the host sends one: see [embedding.md](embedding.md#the-boundary-language-and-host). These draws are for games and simulations, not for secrets.

[13-random.floor](../examples/13-random.floor) and [14-imports](../examples/14-imports/main.floor) are examples to change.

## Logic

```floor
relation parent(p, child)                    // optional declaration: names the columns
fact parent("Ada", "Ben"), parent("Ben", "Cy")
rule ancestor(a, d) if parent(a, d)
rule ancestor(a, d) if parent(a, m), ancestor(m, d)
show ancestor(who, "Cy")
```

- A **relation** is a set of tuples. Base relations hold facts (from `fact`, `insert` and `delete`). At the top of a file they are the world, which no actor changes; inside an actor, [they are its own](#who-may-change-what). Derived relations are defined by rules. One relation can't be both: write a base relation and a rule that reads it.
- Relations are declared by `relation`, or implicitly by their first `fact`, rule head or `insert`. A relation used in a query that is never declared or produced is an error ("Did you mean ...?").
- `rule head(args) if body` derives `head` for every solution of `body`. Head arguments may be expressions (`rule gen(c, g + 1) if ...`), comprehensions included (`rule total(g, sum([x for item(g, x)])) if group(g)`): variables only a comprehension uses are its own.

### One Relation Interface

```floor
relation price(item key, cents)                       // stored
fact price("bread", 300)
fn double(n: Number): Number is n * 2           // computed on demand
relation offer(item key, cost)
rule offer(item, cost) if price(item, p), double(p, cost)  // derived
show offer(item, cost)
```

`double(300, cost)` queries the graph of the function, `double(300)` evaluates it, and `double[300]` returns `Some(600)`. The last form also works for `price["bread"]` and `offer["bread"]`. Switching between a keyed table and a formula need not change a query. A computed definition is a function (`fn` works too); all its inputs make up the key. Its result is the last column. Use `! reads` or `! time` for the same effects as a function. A derived definition with `if` is a rule. Use a separate signature for keys or types and `rule` for head expressions or patterns.

Hosts can inspect `rt.prog.catalog.values()` or `rt.relInfo(name)` and call `rt.select(name, pattern, tick?)` with one Floor value per column or `null` to leave a column open. `rt.select("double", [null, 600])` returns `[[300, 600]]`. The planner can solve [some equations](equations.md) backwards. It rejects requests to list an unbounded graph rather than materializing an infinite table. `rt.relation(name, tick?)` lists a finite snapshot table.

### Functions in rows

```floor
fn copy(seen) is seen.last().getOr("C")
fn sly(seen) is if len(seen) = 2 then "D" else copy(seen)
let mean is _ => "D"

fact strategy(copy), strategy(sly), strategy(mean)
rule opens(s, s([])) if strategy(s)

test "each strategy's first move" {
  expect opens(copy, "C"), opens(mean, "D")
  expect [s for strategy(s), s(["C", "C"]) = "D"].sort() = [mean, sly]
}
```

A row can hold a function that has a name: one from `fn`, a constant like `mean`, or a built-in one. The name is what it is compared, sorted and printed by, so two functions that do the same are still two.

- **What a name in a row holds can be called**, for a value or as a condition: `test(ok), ok(x)`.
- **In a query, the name of one of the program's functions is that function**, as a constant's name is its value: `strategy(copy)` asks for that row. So a variable can't have the same name as a function of the file, or one it imports from another file. Where the column holds something else, the error says so. A parameter, `let` or `match` hides it as usual.
- **A name of the library's stays free**, so that nobody has to know them all: `rule r(first, rest) if p(first, rest)` has two variables. To ask for a built-in function, write `op(f), f = abs`. For `op(abs)` there is a warning.
- **A lambda can't be in a row**, alone or inside a list, a record or a constructor: it has no name to ask for or to print. Nor can a function that reads facts or the clock, as a rule that reads the row wouldn't see what it reads. This is also so for an actor's public state and parameters, which are rows. Private state can hold any function.
- **Two lambdas are equal** if they are written the same and hold the same values: `(x => x + n)` for the same `n`.

### Keys

```floor
actor Cart() {
  pub relation in_cart(item: String key, qty: Number)
  pub on add(item: String, qty: Number) {
    insert in_cart(item, in_cart[item].getOr(0) + qty)   // replaces the item's row
  }
}
```

- `key` after a column makes it part of the relation's key: the relation has at most one row per key. `key` is only a keyword there, so it can still be a name.
- Inserting a row whose key is already there replaces the old row (an *upsert*). If one tick inserts the same key twice, the last insert wins. `delete` works as before.
- `rel[k]` (with one value per key column, `rel[k1, k2]`) looks a row up: `Some(v)` if there is one, else `None`. `v` is the other column's value, or a record of the other columns when there are several (`Some({qty: 3, price: 1.5})`). Table lookups require `reads`; computed lookups inherit the effects of their definition.
- Two facts in the program with the same key are an error. If rules give a keyed relation two rows with one key, that is a violation like a `never` check, and the tick is rolled back. If it was so from the start, every tick is, until one mends it.
- "Why not" says when a row was replaced, and by which row.

### Min and max columns

<!--
```floor
fact born("Ada", 1950)
fact road("Ada", "Ben", 5), road("Ada", "Cy", 1), road("Cy", "Ben", 1)
test "the shortest trip" { expect trip("Ben", d), d = 2 }
```
-->

```floor more
relation trip(to, d: min)          // one row per `to`, with the smallest d
rule trip("Ada", 0) if born("Ada", _)
rule trip(b, d + km) if trip(a, d), road(a, b, km)
```

- `: min` or `: max` after a column (in place of a type) makes it a *lattice column*: rules may derive many values, and the relation keeps one row per value of the other columns, holding the smallest or largest. This is an aggregate that is allowed inside recursion, so shortest paths, widest paths and "best so far" take two rules.
- Only relations computed by rules can have one, and only one column per relation. It can't be combined with `key`: the other columns already act as the key, so `trip["Ben"]` looks a row up.
- The rules must be *monotone*: a better input must never give a worse output, or stop a derivation. `d + km` with no negative distances is; a filter such as `d < 6` on a `max` column is not (write `min(d + 1, 6)` instead). A cycle that keeps improving, like a loop with negative weights, is reported after 10,000 rounds.
- A relation that is computed together with a min/max relation (each depends on the other) must also have a min/max column, because rows are replaced as values improve.
- New input facts extend the last answer. When an input loses facts the group is evaluated again, because the next-best values were never kept.
- "Why not" for a worse value names the row that beat it.

### Queries

The same query language is used in rule bodies, `never`/`warn`, `when`, `show`, `for` and comprehensions. A query is a comma-separated list of items:

| Item | Meaning |
|---|---|
| `rel(a, b)`, `a.rel(b)` | Match tuples of `rel`. Unbound names are variables; `_` matches anything; any argument may be a pattern or an expression |
| `not rel(a, _)` | No matching tuple exists. Its variables must be bound elsewhere |
| `x = expr`, `square(x) = 16` | Bind a pattern, compare known values or [solve an equation](equations.md) for unknowns. `==` works the same way |
| `x in list` | One solution per element. If `x` is known already, a condition, and `not x in list` always is one |
| any boolean expression | A condition, e.g. `a != b`, `0 < age(y) < 18` |
| `Class(x)`, `Interface(x)` | `x` is an actor of that class, or implementing that interface |
| `Class.field(x, v)` | Actor `x` has public state `field` equal to `v` |
| `now(t)`, or `now` in an expression | The current tick |
| `received(who, msg(args))` | Actor `who` handled this message this tick ([events](#events)) |
| `prev rel(a, b)`, `not prev rel(…)` | Match `rel` as it was at the end of the last tick (empty at tick 0) |
| `once rel(a, b)`, `not once rel(…)` | `rel` matched at some tick so far, this one included |
| `p(x) or q(x)`, `not (p(x) and q(x))` | Either query, or no solution of both: `and`, `or` and `not` combine relations like conditions |
| `forall q(x) { r(x) }` | Every solution of `q` is also a solution of `r` |

**Order doesn't matter.** Floor plans each query so every variable is bound before an item needs it, and reports a query it can't plan ("'y' is never bound").

**Searching.** A query can look for whole numbers that fit its conditions. Say where each comes from, and what must hold:

```floor
test "looking for numbers" {
  expect [[x, y] for x in range(0, 1000), y in range(0, 1000), x + y = 10, x - y = 2] = [[6, 4]]
  expect [[a, b, c] for a in range(1, 20), b in range(a, 20), c in range(b, 20), a * a + b * b = c * c] =
    [[3, 4, 5], [5, 12, 13], [6, 8, 10], [8, 15, 17], [9, 12, 15]]
}
```

This doesn't try a million pairs. Each condition narrows the numbers the others have to look at (the first here says that neither can be over 10), so the first query tries ten. It works for `+ - * %`, `abs` and comparisons of whole numbers, whether they come from `range`, a list or facts. It never changes an answer, only how many candidates are tried: one that might be right is tried in full. Other conditions work too, but narrow nothing.

The candidates can have a rule of their own:

```floor
rule sides(a, b, c) if a in range(1, 1000), b in range(a, 1000), c in range(b, 1000)
rule triple(a, b, c) if sides(a, b, c), a + b + c = 1000, a * a + b * b = c * c

test "a rule with too many facts to list" {
  expect triple(200, 375, 425)
}
```

Floor lists a rule's facts and then reads them, but `sides` has 166 million. A relation that would pass 200,000 is worked out where it is used instead, together with the conditions there, as if its query had been written in place. A hint says so. This works for a relation with one rule that isn't recursive and only joins, compares and calculates: no comprehension, `let`, `match` or lambda in it. It can draw on ranges, as here, or on facts, such as [a probability model](#probability). A calculation in it then fails only if something needs that fact. Anything else with that many facts is an error, and so is asking for all of them.

A search can still be too large. A tick may try 10 million candidates, unless its host says otherwise. One that needs more is [rejected](#one-tick): an unfinished search has no answer, and "none found yet" must not become "there is none".

**Aggregation** uses comprehensions: `n = len([c for parent(p, c)])`, `t = sum([cost for line(item, cost)])`, `oldest = min([y for born(_, y)])`. Read `[c for parent(p, c)]` as "every `c`, for each answer to `parent(p, c)`". A comprehension produces one element per distinct solution of its own variables, so name every variable that tells rows apart (`line(item, cost)`, not `line(_, cost)`, or two items with the same cost count once). Variables that also appear outside the comprehension are inputs: they group the result.

**Large sums and counts.** `sum([p * q * r for start(a, p), step(a, b, q), step(b, c, r)])` doesn't have to go through every `a`, `b` and `c`. If that takes long, Floor adds up one variable at a time: `a` first, which leaves one number for each `b`, and so on. So a sum over 60 variables with two values each takes under a second. This works for `sum` of a product, `len` and `count`, where the conditions link only a few variables at a time. Whole numbers give the same answer either way. With fractions the last few digits can differ, because they are rounded in another order.

**Lists and facts.** Facts have no order and no repeats, so a comprehension or `for` block over a relation goes through its rows sorted, each once. A list has both, and keeps them:

```floor
fact owns("bo", "car"), owns("al", "car"), owns("al", "bike")

test "lists and facts" {
  expect [who for owns(who, _)] = ["al", "bo"]
  expect [x for x in [3, 1, 3]] = [3, 1, 3]
  expect [[who, job] for owns(who, "car"), job in ["wash", "drive"]] =
    [["al", "wash"], ["al", "drive"], ["bo", "wash"], ["bo", "drive"]]
}
```

- With several sources, the one written first changes slowest.
- `x in xs` goes through the list if it is what gives `x` its value. If something written before it does, it asks whether `x` is in the list, and repeats don't matter: `[x for x in [2, 1, 2], good(x)]` can be `[2, 1, 2]`, and `[x for good(x), x in [2, 1, 2]]` is then `[1, 2]`. This is the one place where the order of a query's items shows, and only in a list. Rules, checks, reactions and watches have sets of answers.
- To drop repeats or sort, say so: `xs.unique()`, `xs.sort()`.

**Stratification.** A rule may use an aggregate only over relations that don't depend on its own result: the checker rejects cycles through aggregation, so results never flip back and forth. `not` can go through a cycle (see below).

**Negation through a cycle: true, false or undefined.** A rule may use a relation under a plain `not` even when that relation depends on the rule's own result:

```floor
fact move("a", "b"), move("b", "a"), move("b", "c"), move("d", "e"), move("e", "d")
rule win(x) if move(x, y), not win(y)
show win(x)       // win("b"); win("d") and win("e") are undefined
```

- Such a group has no stratified answer, so Floor gives it the *well-founded* one (Van Gelder, Ross and Schlipf 1991): each fact is true, false, or **undefined** when it depends on itself through `not` and nothing settles it either way (here, a drawn position). Where a program is stratified, the answer is the same as before.
- It is computed by the alternating fixpoint: an underestimate of what holds and an overestimate, each computed from the other, until they stop changing. It always terminates.
- The relation holds its true facts. Undefined facts are kept apart: `--why` and the Why tab say a fact is undefined, the State and Shown tabs show them hatched, the CLI marks their rows `(undefined)`, and hosts read them with `rt.undefinedFacts(rel)` and `watchRows(w).undef`.
- A rule that reads an undefined fact gives an undefined fact, through `not` as well: if `pacifist("nixon")` is undefined, so are `pacifist(x) or hawk(x)` and `not pacifist(x)`. Checks, reactions, watches and tests count only what is true, so `never`, `when` and `expect` treat an undefined fact as not holding, and so do queries from a host and `--ask`. That is about the whole question: `expect not hawk("nixon")` passes, as `hawk("nixon")` doesn't hold, and `expect quaker(x), not hawk(x)` fails, as `not hawk(x)` doesn't either. Handlers read only the true facts.
- Only a plain `not rel(...)` may go through the cycle. `forall` and `not (...)` there must name a relation of their own (`rule contested(x) if attacks(y, x), not falls(y)` and then `not contested(x)`): inline, their double negation would read as positive, and a positive loop is false rather than undefined. Aggregates, lookups and functions that read can't go through a cycle, and neither can a min or max column.
- Such groups, and everything that reads them, are evaluated from scratch when an input changes (or has undefined facts), not incrementally. Aggregates over undefined facts are approximate: they count the true facts for what is certain and the possibly-true ones for what is possible.
- Stable models (answer-set programming), which would give a choice of answers instead of "undefined", are not supported. See [logics.md](logics.md).

**Time travel.** `prev rel(...)` reads a relation as it was at the end of the last tick, so rules can see change: `rule moved(c, from, to) if place(c, to), prev place(c, from), from != to`, or an edge `rule turned_on() if lamp(true), not prev lamp(true)`. A rule may read its own relation with `prev` (`rule count(n + 1) if prev count(n)`): that is a step per tick, not recursion. "Why" follows a `prev` fact back to the tick before. `prev` is only a keyword before a relation in a query.

**Over all of history.** Three more operators, from past-time temporal logic, look further back than one tick:

<!--
```floor
type Mood is Calm | Angry(at)
actor Character(pub name) {
  pub state mood is Calm
  pub state place is "village"
  pub on insult(by) { mood := Angry(by) }
}
relation friends(a, b)
relation home(c)
relation arrived(c)
relation went(c, place)
relation has(c, thing)
```
-->

```floor more
rule grudge(name, against) if once Character.mood(c, Angry(a)), Character.name(c, name), Character.name(a, against)
never "{c} came back without the key" if Character.place(c, "village"), once went(c, "cave"), not has(c, "key")
```

- `once rel(...)` matches every row `rel` has had at any tick so far, this one included. `not once rel(...)`: it never has.
- It is compiled to a hidden relation and two rules over `prev` (`semantics/temporal.ts`), so it is kept up to date incrementally, and "why" walks back to the tick it started. It is only a keyword in this position.
- The console can ask `once rel(...)` of relations the program reads that way, since their history is kept from tick 0.

**Rules that remember.** A rule that reads itself through `prev` carries what it found from one tick to the next. One rule says how it starts, another what keeps it going:

```floor more
// c has been home since tick t
rule home_since(c, t) if arrived(c), now(t)
rule home_since(c, t) if prev home_since(c, t), home(c)
// friends at every tick so far
rule loyal(a, b) if friends(a, b), now(0)
rule loyal(a, b) if prev loyal(a, b), friends(a, b)
```

**First-order queries.** `and`, `or` and `not` combine relations as they combine conditions, and `forall` says "every":

<!--
```floor
relation friends(a, b)
relation born(p, year)
relation parent(p, c)
relation adult(p)
relation student(s)
relation course(c)
relation required(c)
relation took(s, c)
relation passed(s, c)
```
-->

```floor more
rule friend(a, b) if friends(a, b) or friends(b, a)
rule alone(p) if born(p, _), not (parent(p, _) or parent(_, p))
rule grown_family(p) if parent(p, _), forall parent(p, c) { adult(c) }
rule done(s) if student(s), forall course(c), required(c) { took(s, c), passed(s, c) }
```

- `a or b` has the answers of either side. At the top of a rule body it makes one rule per side, so it can recurse like two rules can (`rule r(x, z) if r(x, y), (e(y, z) or f(y, z))`). Elsewhere the variables *both* sides bind come out of it; any other variable it uses must be bound before it, like a condition's. An `or` of equations, `x = 1 or x = 2`, also gives `x` both answers when nothing else in the query says what `x` is; otherwise it is a plain condition.
- `not (a and b)`, `not (a or b)`: the formula has no solution. Like `not rel(...)`, its outside variables must be bound elsewhere.
- `forall q { r }` holds when every solution of `q` is a solution of `r`, and also when `q` has none. Variables of `q` bound outside it are inputs (`forall team(t, m)` for a given `t`); the others range over `q`'s answers. Both sides are full queries, and it can nest. It is a query item, so a handler uses it through `for` or a comprehension, not `if`.
- They are compiled to queries Floor already runs (the Lloyd–Topor transformation, `semantics/formulas.ts`): `forall q { r }` is `empty([0 for q, not r])`, and an `or` away from a rule's top is `x in [x for a] ++ [x for b]`. So stratification treats them as negation, they update incrementally, and "why" shows them as written. `forall` is only a keyword before a query.

A relation name can also be used as a boolean expression in handlers and blocks: `if knows(self, other) { ... }`.

### Aliases

```floor
relation friends(a, b)
relation friends_with is friends
fact @ana.friends_with(@cara)        // the same as friends(@ana, @cara)
rule a.knows_of(c) if a.friends_with(b), b.friends(c), a != c
```

- `relation name is other` gives a relation a second name. Both names have the same rows: facts, rules, `insert`, `delete`, lookups (`name[k]`) and queries can use either, and mix them.
- With columns, an alias can list the relation's columns in another order, so a relation reads well from either end:

  ```floor
  relation parent(p, child)
  relation child_of(c, p) is parent(p, c)
  fact "Cy".child_of("Ben")             // the same as parent("Ben", "Cy")
  rule c.grandchild_of(g) if c.child_of(p), p.child_of(g)
  ```

  The right-hand side must use each of the alias's columns once, so every row of one is exactly one row of the other, and `insert` and `delete` through the alias work too. A query's columns keep the order you wrote them in. An alias can't declare types or keys (they belong to the relation), and a reordered alias can't be used for lookups: write `parent[…]`.
- An alias can stand for another alias. It can't share a name with a relation, function, actor class or interface, or stand for a function.
- An alias is only another name. Explanations, the State tab and errors about the relation's columns use the relation's own name; the program keeps the name you wrote.

### Relations that take relations

A column can take a relation instead of a value ([a hands-on walkthrough](relations-guide.md)). Write the definition once:

<!--
```floor
fact trusts("Ana", "Ben"), trusts("Ben", "Cara")
fact on_top("cup", "table")
rule leans_on(a, b) if on_top(a, b)
relation road(x, y)
actor Villager(pub trusts) { }
```
-->

```floor more
rule reach(edge, x, y) if edge(x, y)
rule reach(edge, x, z) if reach(edge, x, y), edge(y, z)

rule trusted(a, b) if reach(trusts, a, b)        // stored rows
rule relies_on(a, b) if reach(leans_on, a, b)    // a derived relation
rule way(a, b) if reach(Villager.trusts, a, b)   // an actor's field
relation route is reach(road)                     // an instance with a name of its own
relation back(to, from) is reach(road, from, to)  // and its columns in another order
```

- A head column is a **relation parameter** when the rule's body uses it as a relation (`edge(x, y)`, `not edge(…)`, `edge[k]`, or passing it on, `reach(edge, …)`) and no rule for that relation uses it as a value. Nothing has to mark it. A column used as a relation in one rule and as a value in another is an error.
- A parameter may be marked, `rule reach(edge: Relation, x, y) if edge(x, y)`: the column then takes relations whatever the body does, and using it as a value is an error. A mark on one rule marks the column for the whole definition. `edge: Relation(String, String)` also says what columns the relations it takes have, checked at each use. A definition can have a signature like any relation, and each use gets its value types, key and `min`/`max` column:

  <!--
  ```floor
  relation road(a, b, km)
  ```
  -->

  ```floor more
  relation shortest(edge: Relation(Any, Any, Number), x, y, d: min)
  rule shortest(edge, x, y, d) if edge(x, y, d)
  rule shortest(edge, x, z, n) if shortest(edge, x, y, d), edge(y, z, e), n = d + e
  rule by_road(x, y, d) if shortest(road, x, y, d)   // the shortest distance per pair
  ```

  `Relation` is not the type of a value: `fn f(x: Relation)` is an error.
- A relation argument is anything a query can name: a table, a derived relation, an alias, an actor class (`Villager`), a public field (`Villager.trusts`), a computed relation (`square`), or a definition given its relations (`reach(inverse(trusts), a, b)`). A Boolean function can be given where a relation is only tested, not listed: `restrict(r, allowed, x, y)` with `fn allowed(x) is x >= 0 and x != 3`.
- Each use is made into an ordinary relation before the program runs. `reach(trusts, a, b)` is the relation `reach[trusts](a, b)`, with its own copy of reach's rules. So two uses never share rows, stratification, types, effects, incremental updates and explanations treat it like rules written out by hand, and the same use twice is one relation. This is HiLog's reading (higher-order syntax, first-order meaning), Soufflé's component expansion without the copying of inputs.
- A relation is chosen when the program is written. A variable bound by a query, or a string, can't be passed: `pick(r), reach(r, a, b)` is an error. The host and the console can query the instances the program uses, by the name you'd write (`reach(trusts, x, y)`, or `rt.select("reach(trusts)", …)`; the internal name `reach[trusts]` works too), but can't make new ones, because that would add rules to a running program.
- A definition only derives: it can't have facts, and `insert` and `delete` can't name it. What is private to an actor can't be passed.
- A definition is checked as each use makes it, and an error in it says which: `… (in reach(sq), used on line 4)`, or `(in the library's closure(sq), used on line 2)`. Expansion that would never end (a definition passing itself ever larger relations) is an error.
- Explanations, the State tab and test reports show instances as written, `reach(trusts, "Ana", "Cara")`.

**The library.** Floor defines the usual relations this way, in Floor ([src/lang/std/relations.ts](../src/lang/std/relations.ts)). They are in `unstable_relations`, which the default [environment](#the-standard-library) brings into scope. There a program uses them without declaring anything, pays only for the ones it uses, and its own definitions of the same names come first, with a hint saying so (`'total' is also the name of a library definition, total(r, d). …`). Explanations through a library rule show the rule and the line that used it.

| Kind | Definitions |
|---|---|
| Transformations | `inverse(r)`, `compose(r, s)`, `union(r, s)`, `intersection(r, s)`, `difference(r, s)`, `closure(r)`, `symmetric_closure(r)` |
| Properties, and their counterexamples | `transitive(r)` / `transitivity_gap(r, x, y, z)`, `symmetric` / `symmetry_gap`, `antisymmetric` / `antisymmetry_gap`, `functional` / `functional_gap`, `subset(r, s)` / `subset_gap`, `equal(r, s)` |
| Relative to a domain `d` | `identity(d)`, `restrict(r, d)`, `domain_gap(r, d)`, `reflexive(r, d)` / `reflexivity_gap`, `irreflexive` / `irreflexivity_gap`, `comparable(r, d)` / `comparable_gap`, `complement(r, d)`, `reflexive_closure(r, d)`, `preorder(r, d)`, `partial_order(r, d)`, `equivalence(r, d)` |
| Sets (one column) | `set_union(a, b, x)`, `set_intersection`, `set_difference`, `set_complement(a, d, x)`, `set_product(a, b, x, y)`, `set_image(r, a, y)`, `set_subset(a, b)` / `set_subset_gap(a, b, x)`, `set_equal`, `set_disjoint` |
| Spans of integers: `s(lo, hi)` holds `lo` to `hi` inclusive | `span_values(s, x)`, `span_restrict(s, c, x)` / `span_gap(s, c, x)`, `span_union(a, b, lo, hi)`, `span_intersection`, `span_difference`, `span_normal(s, lo, hi)`, `span_size(s, n)` |
| Worlds, given `valid(w)` and `holds(w, a)` | `possibly(valid, holds, a)`, `necessarily(valid, holds, a)` (false when no world is valid), `satisfiable(valid)` |
| Evidence and weights | `noisy_or(cause, p)` over `cause(source, q)`; `normalize(weight, h, p)` over `weight(h, w)`; `normalize_by(weight, g, h, p)` over `weight(g, h, w)`; `weight_gap(weight, h, w)` (negative or repeated weights); `no_support(weight)`, `no_support_by(weight, g)` (total weight zero) |

A property says yes or no; its gap says why not. `transitivity_gap(trusts, a, b, c)` lists each `a` trusting `b` trusting `c` without `a` trusting `c`, so a query can show them, a `show` follow them and `never` forbid them. Nothing adds the missing pair: that is `closure`. Reflexivity, totality and complement need a domain, because they depend on which individuals exist: spawning an actor with no edges makes `reflexive(knows, Person)` false.

Set operations take one-column relations, so `union` keeps meaning the union of binary relations. Span operations work from the ends: `span_difference` of `[0, 1000000]` and the single days 3 and 5 is three spans, with nothing listed; only `span_values` lists a span's integers. Weights are summed per hypothesis, so two hypotheses of equal weight both count, and a hypothesis derived twice is still one row. `normalize` keeps a zero weight, with probability 0, and gives nothing when every weight is zero, which `no_support` reports.

### Probability

A model with several unknowns needs no type of its own. A **factor** is a relation from an assignment to a weight. Join the factors, multiply, add up over what isn't asked about, and normalize:

```floor
fact ben("harbour", 0.5), ben("lighthouse", 0.5)
fact cara("harbour", 0.5), cara("lighthouse", 0.5)
relation seen(place)

// they are together, and Ben may have been seen
rule both(b, c, p * q) if ben(b, p), cara(c, q), b = c, forall seen(place) { b = place }
rule cara_weight(c, sum([w for both(b, c, w)])) if cara(c, _)

at 1 { insert seen("harbour") }

test "seeing Ben says where Cara is" {
  expect normalize(cara_weight, "harbour", 0.5) at 0
  expect normalize(cara_weight, "harbour", 1) at 1
}
```

So write the whole model once, as a rule like `both`, and ask each question as a short sum over it. It can be large. Here are a million ways to put six people in ten rooms, where each is probably near the next:

```floor
rule room(r) if r in range(0, 10)
rule near(r, s, 1 / pow(4, abs(r - s))) if room(r), room(s)
rule party(a, b, c, d, e, f, p * q * r * s * t) if
  near(a, b, p), near(b, c, q), near(c, d, r), near(d, e, s), near(e, f, t)

// the first is in room 0: where is the last?
rule last_weight(f, sum([w for party(0, b, c, d, e, f, w)])) if room(f)

test "a million arrangements" {
  expect len([0 for party(a, b, c, d, e, f, w)]) = 1000000
  expect [[f, round(p * 100)] for normalize(last_weight, f, p), p > 0.1] = [[0, 30], [1, 30], [2, 20], [3, 11]]
}
```

A model with more than 200,000 facts isn't listed. Its rule takes the place of each `party(…)`, and the sum is done [one variable at a time](#queries), as if the factors had been written there. So the size to watch isn't the number of assignments, but how many variables the factors tie together at once. A question that isn't a sum or a count, such as the largest weight, still goes through every assignment.

`unstable_probability` has what else a model may need. It has to be imported:

| | |
|---|---|
| `exp(x)` | The inverse of [`ln(x)`](#built-in-functions). `ln(0)` is an error: leave out the row of what can't be |
| `normalize_log(weight, h, p)`, `normalize_log_by(weight, g, h, p)` | `normalize` and `normalize_by` over logarithms of weights. The product of a few hundred small chances rounds to 0, which looks impossible. The sum of their logarithms doesn't |
| `distribution_gap(weight, g, z)` | The groups of `weight(g, h, w)` whose weights don't add up to 1 |

[15-probability.floor](../examples/15-probability.floor) has more: competing causes, tracking something that moves, and a lot of evidence.

### Subject first

Any atom can be written with its first argument in front, the way method-style calls are: `a.friends(b)` is `friends(a, b)`. This reads as subject, verb, object, so it suits relations named for what they say about their first column:

<!--
```floor
actor Person() {
  pub on introduce(c) { }
}
spawn @ana is Person()
spawn @cara is Person()
```
-->

```floor more
fact @ana.friends_with(@cara)
rule a.knows_of(c) if a.friends_with(b), b.friends_with(c), not a.friends_with(c)
when a.knows_of(c), not prev a.knows_of(c) { a <- introduce(c) }
at 1 { insert @cara.friends_with(@ana) }
```

- It works wherever an atom goes: facts, rule heads and bodies, `not`, `prev`, `insert`, `delete`, checks, `when`, `show`, `for`, comprehensions, tests, and the console (`why @ana.friends_with(x)`).
- It's notation only. Both forms are the same atom, and they can be mixed freely, even in one rule. Converting a program keeps the form each atom was written in.
- As with functions, nothing is looked up on the subject. A name that is a function stays a call, so `xs.contains(x)` in a query is still a condition.
- What an actor has keeps its own form, `Character.place(c, p)`. For its tables, `relation knows is Character.knows` allows `c.knows(s)`. A subject that would read as something else is bracketed: `(3).rel(x)`, `(Calm).rel(x)`.

### Checks

<!--
```floor
relation balance(who, amount)
rule light_is_on() if lamp(true)
relation lamp(on)
```
-->

```floor more
never "{who}'s balance would drop to {b}" if balance(who, b), b < 0
warn  "No keeper for the light" if now(_), not light_is_on()
```

Each solution is a violation; `{name}` in the message is replaced by the variable's value. A `never` violation rolls back every change of the tick (state, facts, messages, effects, spawns); time still advances. A `warn` is only reported.

## Objects

Records and actors are both objects. A **record** is an immutable value with named fields. An **actor** has a stable identity and owns its state across ticks.

```floor
interface Account { deposit(amount)  withdraw(amount) }

actor Checking(owner) : Account {
  pub state balance is 0
  state fee is 1
  pub on deposit(amount) { balance := balance + amount }
  pub on withdraw(amount) { balance := balance - amount - fee }
}
spawn @bob is Checking("Bob")
```

- `actor Name(params) [: Interface, ...] { members }`. Members are `state field is expr` (initial value, a pure expression of the parameters), and `on message(params) { statements }`. `pub` can go before a parameter, a `state` or an `on`.
- **Everything in an actor is private until `pub` makes it public.** This table says what each part is for:

  | Part | Changes | Without `pub` | With `pub` |
  |---|---|---|---|
  | Parameter, `actor Player(name)` | Never: fixed when the actor is made | Only the actor reads it | Rules and queries read it, as `Player.name(p, n)` |
  | `state score is 0` | Only by the actor's own handlers | Only the actor reads it | Rules and queries read it |
  | `on hit(n) { … }` | | Only the actor can send it, to itself: `self <- hit(1)` | Any actor, reaction, `at` block or host can send it |

  An `on` handler is an event, not a method: sending it returns nothing and it runs on the next tick. To compute a value from an actor, use a function or a rule. Messages an actor handles for an interface are public without `pub`. A private message from anyone else, even another actor of the class, is *refused*; the checker warns where that is certain.
- Public state and parameters are relations keyed by actor identity. `Character.mood(c, m)` enumerates matching rows; `Character.mood[@ana]` returns `Some(m)` or `None` if no matching actor exists. Both read the same snapshot, including inside a handler. Private fields have neither form. No other code can write an actor's state, and `@ana.mood` is an error.
- `spawn @name is Class(args)` creates an actor at tick 0. Inside handlers, `let x is spawn Class(args)` creates one at the end of the tick. It can be sent a message at once, which arrives in the next tick.
- **Clauses.** Several handlers for one message are clauses, tried in order as in Erlang: the first whose patterns match the arguments and whose guard holds runs.

  <!--
  ```floor
  type Place is Home | Shop(name) | Cave
  ```
  -->

  ```floor more
  actor Walker() {
    pub state at is Home
    pub on go(Home) { at := Home }
    pub on go(Shop(name)) if name != "closed" { at := Shop(name) }
    pub on go(_) { sender <- cant_go(self) }
  }
  ```

  A parameter is a name (optionally typed), or any pattern a `match` arm takes; `if` after the parameters (and any `!` effects) is the guard, which can read the actor's state. All clauses take the same number of arguments, and declare effects on all or none. A clause after one that matches everything is an error, and the checker warns about messages no clause handles ("No clause of 'go' handles go(Cave)"). Such a message fails like any handler error: it is logged with the error and the actor's state is unchanged. The checker merges the clauses into one handler whose body is a `match` (`semantics/clauses.ts`), so interfaces and effects see one handler.
- **`sender`** in a handler is the actor that sent the message, `Some(@actor)`, or `None` when it came from an `at` block, a `when` block or the host. `sender <- reply(...)` sends to an `Option`: to Some's actor, or to no one for `None`. A field or parameter named `sender` hides it.
- An interface lists messages; the checker verifies implementing classes handle them with the right arity. Different classes can handle the same message differently. A message an actor doesn't handle is logged as *not understood*; one whose arguments don't fit the handler's annotations is *refused* (see [Annotations](#annotations)).

### Statements

Used in handlers, `at` blocks and `when` blocks.

| Statement | Meaning | Where |
|---|---|---|
| `field := expr` | Update the actor's own state | handlers |
| `let pat is expr` | Local name | all |
| `insert rel(args)` | Add a fact at the end of the tick; in a keyed relation it replaces the row with its key | handlers, for [the actor's own tables](#who-may-change-what); `at` |
| `delete rel(args)` | Remove matching facts (`_` allowed) at the end of the tick | handlers, likewise; `at` |
| `target <- msg(args)` | Send a message (to an actor, a list of actors, or an `Option` such as `sender`), delivered next tick | all |
| `emit name(args)` | Send an effect to the host after the tick commits | all |
| `let x is spawn Class(args)` | Create an actor | handlers, `at` |
| `if c { } else { }`, `match e { pat => { } }` | Branching | all |
| `for query { }` | Run the block once per solution | all |

`when` blocks can't insert, delete or spawn: rules only request actions, and actors make the changes. [Effects](#effects) lists what each place may do.

## Reactive

<!--
```floor
type Event is Storm | Calm
fn budget() is 100
fact spent("rope", 120)
rule total(sum([c for spent(_, c)])) if spent(_, _)
actor Character() {
  pub on experience(event) { }
}
rule together(a, b) if Character(a), Character(b), a != b
```
-->

```floor more
when total(t), t > budget() { emit print("Over budget: {t}") }
at 3 "The storm" { for Character(c) { c <- experience(Storm) } }
show together(a, b)
```

- `when query { statements }` runs once for each solution that **became** true this tick (edge-triggered). Messages it sends arrive next tick.
- `at N ["label"] { statements }` runs at the start of tick N (N ≥ 1), as input from the outside world. Its messages are delivered in the same tick.
- `show query` follows a query: its answers at each tick are shown in the playground's Shown tab and printed by the command line. A host can follow any query with `Runtime.watch`. `show expression` prints a value: once, or as `value` at each tick if it reads facts or the clock.
- `now` is the current tick number, in statements and in rules. `now(t)` is the same as a relation, for a query that is about nothing else.

### Records and transitions

```floor
record Pair(left: Number, right: Number)
actor Switch() {
  pub state a is 1
  state b is 2
  pub on swap() { let was is a, a := b, b := was }
}
spawn @s is Switch()
at "Swap" { @s <- swap() }
at "Observe" {}
test "state follows inputs" {
  expect Switch.a(@s, 2) at "Swap"
  expect Switch.a(@s, 1) at "Observe" given { without "Swap" }
}
```

`record Pair(left: Number, right: Number)` is a type with one constructor, which has the same name. `Pair(1, 2)` is a named record, distinct from the anonymous record `{left: 1, right: 2}`. Both support field access and structural equality. Records can be stored in relation rows but cannot be spawned or messaged.

A handler's assignments happen in order, and each sees the ones before it. So a swap keeps the old value in a `let`.

Each `at "name"` supplies input for one tick in source order, starting at tick 1. An empty block lets time pass and queued messages arrive. Names must be unique. Use `at "name"` in expectations, and `without "name"` in [a test's setup](#a-setup-of-its-own) to leave that input out without renumbering the timeline. Use numbered `at N` blocks instead for sparse schedules; a program uses names or numbers, not both.

### Who may change what

**An actor changes what is its own. Everything outside it is fixed, unless it asks with a message.** So where something is written shows how far a change to it can reach.

| | Holds | Who changes it |
|---|---|---|
| **The world** | Facts and relations at the top of a file | The program's author, with facts and `at` blocks. No actor |
| **An actor** | Its `state`, and the relations inside it | That actor, in its handlers |

A `relation` inside an actor is a table of its own, as `state` is a value of its own:

```floor
fact closing_time(18)                            // the world's

actor Bakery() {
  pub relation product(name key, price, left)    // this bakery's
  relation regret(name)
  pub on bake(name, price, n) { insert product(name, price, n) }
  pub on order(name, qty) {
    for product(name, price, left), left >= qty { insert product(name, price, left - qty) }
    if product[name] = None { insert regret(name) }
  }
}
spawn @corner is Bakery()
spawn @mill is Bakery()
fact Bakery.product(@mill, "cake", 9, 2)
at 1 { @corner <- bake("bread", 3, 5), @mill <- bake("bread", 4, 1) }
at 2 { @corner <- order("bread", 2) }

rule in_town(name, sum([n for Bakery.product(b, name, _, n)])) if Bakery.product(_, name, _, _)
test "each has its own" {
  expect Bakery.product(@corner, "bread", 3, 3) and Bakery.product(@mill, "bread", 4, 1)
  expect in_town("bread", 4)
}
```

- **Inside, its name means the actor's own rows**: `product(…)`, `product[name]`, `insert`, `delete`, all without saying whose. It comes before a relation of the world with the same name.
- **Outside, it is `Bakery.product(b, …)`**, with whose it is in front, as in [`Class.field(actor, value)`](#objects). With a key, `Bakery.product[@mill, "cake"]` looks a row up. Without `pub`, it can't be read outside at all.
- **Each actor has its own rows.** Two bakeries can both sell bread, though `name` is a key: the owner is part of it.
- **An actor can only write its own.** An `insert` into the world, or into another actor's table, is an error that says so. Send a message to the one it belongs to.
- **The author can set anything up**, in facts, in `at` blocks and in [a test's setup](#a-setup-of-its-own), private tables too.
- A long name can be given a short one: `relation product is Bakery.product`, or a rule that leaves the actor out.
- Its columns can have types and keys. A `min` or `max` column is for rules to work out, so it stays outside, and a rule can't add rows to an actor's table.

**An actor sees its own changes at once.** Its messages are handled one after the other, and each finds the actor's tables and `state` as the last one left them. So of two orders for the last loaf in one tick, the second finds none:

```floor
actor Bakery() {
  pub relation product(name key, left)
  pub relation sold(name, to)
  pub on order(name, to) {
    for product(name, left), left > 0 { insert product(name, left - 1), insert sold(name, to) }
  }
}
spawn @corner is Bakery()
fact Bakery.product(@corner, "bread", 1)
at 1 { @corner <- order("bread", "Ana"), @corner <- order("bread", "Ben") }
test "one loaf, one buyer" { expect Bakery.sold(_, "bread", who), who = "Ana"  expect not Bakery.sold(_, _, "Ben") }
```

Everyone else sees them when the tick ends, and so do rules. Which one is read shows in the name:

| In a handler of `Bakery` | |
|---|---|
| `product["bread"]`, `open` | The actor's own, as it is now |
| `Bakery.product[self, "bread"]`, `Bakery.open[self]` | What everyone sees: as it was when the tick began |
| A rule, or a function that reads facts | The same, since they name it in full |

So a check that has to hold for each message, such as "is there any left?", belongs in the handler, by the actor's own name. A function can still help, if it is given the row: `if can_sell(product[name])`.

In [The Lighthouse](../examples/05-story.floor), each character's `evidence` holds immutable reports. `fade(p, age)` computes `p / (1 + age / 64)`, halving the weight after 64 ticks. `confidence` takes the strongest current account, and `knows` applies a threshold. `invalid_report` is an ordinary query; `never` specifies what to do if it has answers. This is a deterministic confidence model, not random sampling or an assumption that repeated accounts are independent.

### One tick

1. `at` blocks for this tick run.
2. Messages are delivered in order: those sent last tick, then those from `at` blocks. Each handler reads the database as it was at the start of the tick. What is [the actor's own](#who-may-change-what) is the exception, its state and its tables: messages to the same actor are handled one at a time, and each sees the updates of the last. A handler that fails is skipped as a whole and logged.
3. All buffered changes are applied together: inserts and deletes in order, actor state, spawns, the clock.
4. The reactive core re-derives rules (see [design.md](design.md)).
5. `never` and `warn` checks run. A `never` violation discards the proposed changes, including allocated actor IDs. Time still advances and temporal views are updated.
6. On accepted ticks, `when` reactions fire for new solutions.
7. Effects, including those from console input, go to the host only after commit.

Tick 0 is the initial state: facts, top-level spawns, and their consequences. A program runs until no messages are pending and no `at` blocks remain (the playground stops at 200 ticks).

**When a calculation fails.** `1 / (x - 4)` fails for `x = 4`. What that stops depends on where it is:

| Where | What happens |
|---|---|
| A handler | That message is skipped as a whole and logged. |
| A rule, or the query of a `never` check | The tick is rejected: nothing in it happens, and time moves on. The error names the row: `Division by zero, where x = 4`. |
| The initial state, or time passing by itself | The program stops there, because it has no good state to go back to. |
| The query of a `warn`, `when` or `show` | It is reported. The tick stands. |

One thing always rejects the tick, wherever it happens before the tick is accepted: running out of the candidates it [may try](#queries).

A missing row would be worse than a rejected tick: `not q(x)` would become true because of an error. To leave a row out on purpose, say so in the query: `x != 4, y = 1 / (x - 4)`. A failure counts only if the query's other conditions hold, so it doesn't matter which is written first.

### Tests

<!--
```floor
actor Character() {
  pub relation knows(secret)
  pub on hear(s) { self <- learn(s) }
  on learn(s) { insert knows(s) }
}
spawn @dov is Character()
at 3 { @dov <- hear("the map") }
```
-->

```floor more
test "Dov learns the secret only because Ben came to help" {
  expect Character.knows(@dov, _) at t, t <= 6
  expect not Character.knows(@dov, _) at 3
  expect not Character.knows(@dov, _) given { without at 3 }
}
```

- A `test` block makes claims about the program's timeline. It doesn't change how the program runs.
- `expect query` holds if the query has an answer at the last tick (or, for [an event](#events), use `at` or `eventually`); `expect not query` if it has none. `at 3` checks tick 3 instead, and `at "name"` the tick of that block. A name in its place [finds a tick](#queries-that-say-when).
- `q given { without at 3 }` asks `q` of another run of the program, one without its `at 3` blocks: "what if this scene never happened?", written down. A world can differ in other ways, and a test can try many: see [other worlds](#other-worlds).
- `expect always q` holds if `q` does at every tick, and `expect eventually q` if it does at some tick. Both take `not`: `expect always not q`.
- Run them with `npm run floor -- file.floor --test` (exits 1 if one fails), in the playground's Tests tab, or with `Floor.test(src)`. A failure says why: for a missing answer, the "why not" of the query; for an unwanted one, where it holds; for a `forall`, what it isn't so for: `it doesn't hold at tick 0, for a = 2, b = 5`.
- `test`, `expect`, `without`, `given`, `always` and `eventually` are only keywords in that position, so `always(x)` can still be a relation.

#### Queries that say when

In a test, `q at t` holds for each tick `t` at which `q` does. The tick is a value like any other, so a query can compare two:


<!--
```floor
actor Bakery() {
  pub relation ordered(who, item)
  pub relation sold(item, to, price)
  pub on order(who, item) { insert ordered(who, item)  self <- sell(who, item) }
  on sell(who, item) { insert sold(item, who, 3) }
}
spawn @bakery is Bakery()
at 1 { @bakery <- order("Ana", "cake") }
```
-->

```floor more
test "orders" {
  // at some tick up to 5
  expect Bakery.sold(_, "cake", _, _) at t, t <= 5
  // Ana ordered before anything was sold to her
  expect Bakery.ordered(b, "Ana", item) at t, not Bakery.sold(b, item, "Ana", _) at t
  // whatever is ordered is sold within 2 ticks
  expect forall Bakery.ordered(b, who, item) at t, not Bakery.ordered(b, who, item) at t - 1 {
    Bakery.sold(b, item, who, _) at u, t <= u <= t + 2
  }
  // nothing is sold that wasn't ordered first
  expect forall Bakery.sold(b, item, who, _) at t { Bakery.ordered(b, who, item) at u, u < t }
}
```

- `at` covers what is written before it, back to the last `at`: `asked(c), not answered(c) at t` is about one tick. What has no `at` after it is about the last tick.
- After `at`, a name that nothing else gives a value ranges over every tick of the run, from 0 to the last. Anything else is worked out: `at t + 1`.
- At a tick that the run doesn't have, nothing holds. So `not p(x) at t - 1` is true at tick 0, and what is still owed when a program stops counts as not done.
- `expect not` is about the whole query: `expect not q at t, t <= 6` says that no tick up to 6 fits.
- Facts stay true. "Whenever `p` *becomes* true", as a `when` would see it, is `p(x) at t, not p(x) at t - 1`.
- A failure of a `forall` names what it isn't true of: `it isn't so for b = @bakery, who = "Ana", item = "cake", t = 1`.
- It is only for tests. A rule sees the past, through `prev` and `once`, and never the future.

#### A setup of its own

What a test adds, or leaves out, is so for that test only. The program is run again from the start with it.

<!--
```floor
fact clue(0, 0, 5), clue(1, 1, 3)
rule clues(n) if n = len([v for clue(_, _, v)])
actor Buffer(size) {
  pub state items is []
  pub on write(x) if len(items) < size { items := items ++ [x] }
  pub on write(x) { emit print("No room for {x}") }
}
spawn @log is Buffer(9)
at "Morning" { @log <- write("tea") }
at "Evening" { @log <- write("soup") }
```
-->

```floor more
test "a full buffer refuses" {
  spawn @b is Buffer(1)
  at "Morning" { @b <- write("a"), @b <- write("b") }
  expect Buffer.items(@b, ["a"])
  expect Buffer.items(@log, ["soup"])
}
test "without the clue in the corner" {
  without clue(0, 0, _)
  fact clue(2, 2, 8), clue(2, 3, 9)
  expect clues(3)
}
test "nothing in the morning" {
  without "Morning"
  expect Buffer.items(@log, ["soup"])
}
```

- **It can add** `fact`, `spawn` and `at` blocks. They may be anywhere in the block, and count for all of it.
- **`without` leaves out** an `at` block, or the program's facts that match. 
- **An `at` block with a name of the program's stands in for it**, at the same tick. One with a new name comes after the program's last. A numbered one adds to that tick.
- Leaving out a fact and adding another replaces it.
- A setup is checked before anything runs, like the rest of the program. Tests that change the same share a run.

#### Other worlds

`q given { … }` is `q`, asked of another run of the program: with that setup, on top of the test's own. It is one part of a query like any other, so *all of them*, *which* and *how many* are said as always, with `forall`, a comprehension and `len`:

<!--
```floor
fact price("cake", 3), price("bread", 2)
actor Shop(name) {
  pub state till is 0
  pub on buy(item) { for price(item, p) { till := till + p } }
}
spawn @corner is Shop("corner")
at "Ana comes in" { @corner <- buy("cake") }
at "Ben comes in" { @corner <- buy("bread") }
never "nobody carries that much" if Shop.till(_, n), n > 50
```
-->

```floor more
test "what if" {
  expect Shop.till(@corner, 2) given { without "Ana comes in" }
  // whatever Ben buys, there is something in the till before
  expect forall price(item, _) { Shop.till(@corner, 3) at "Ana comes in" given { at "Ben comes in" { @corner <- buy(item) } } }
  // which prices matter, and what the till would be without each
  expect [[item, n] for price(item, _), Shop.till(@corner, n) given { without price(item, _) }] = [["bread", 3], ["cake", 2]]
  // two worlds next to each other
  expect Shop.till(@corner, now_in), Shop.till(@corner, then_in) given { without price("cake", _)  fact price("cake", 9) }, then_in = now_in + 6
  expect rejected("nobody carries that much") at "Ana comes in" given { without price("cake", _)  fact price("cake", 99) }
}
```

- **The braces hold [a setup](#a-setup-of-its-own)**: `fact`, `spawn`, `at` and `without`. There is no `given` inside another.
- **It belongs to the one part before it.** In `price(item, _), Shop.till(@corner, n) given { … }` the price is from here and the till from there. For more, use brackets: `(p(x) and q(x)) given { … }`.
- **One world for each value.** A name in the setup gets its values from the rest of the query, like the names in a condition. One that nothing gives a value is an error. What `q` finds comes out, as `n` does here.
- **It looks at the end of that run.** `q at 3 given { … }` is at tick 3 of it, and `expect always q given { … }` at all of its ticks.
- **In a test, a comprehension can say `at` and `given` too.** Such a list is worked out before what is around it.
- **A world that breaks isn't a "no".** If its run stops with an error or at a limit, the `expect` fails and says for which case.
- **A failure can be replayed.** It gives the part with its values filled in, to paste into a test: `it isn't so for item = "cake": Shop.till(@corner, 3) given { without price("cake", _) }`.
- **A test can ask about 1,000 worlds.** They are counted before any of them runs, and a test that asks about more fails without trying some. A host can change the number (`worldLimit`, or `--world-limit`).
- **[Questions from outside](#questions) can say it too**, in the console for one. A rule can't: it would start another run at every tick.
- **A misspelled fact is an error.** One of a relation that neither the program nor the test reads would change nothing.

[Trying many](try-many.md) has larger examples: a puzzle's needless clue, a story's missing scene, an election and a tournament.

## Types and warnings

Floor infers what every relation column, actor field and function result can hold, and reports an error before running only when the program would certainly fail if that code runs. Annotations are optional (see [below](#annotations)). For example:

```floor error
relation born(who, year)
fact born("Ada", 1950)
rule adult(p) if born(p, y), y >= "18"   // error: Can't compare number with string
show born(p, "1950")                     // error: column 'year' of born holds numbers, never "1950"
```

A join that can never match is an error too, such as joining a name with a column that holds actors. Values sent in from outside could be anything, so nothing that depends on them is reported.

Warnings don't stop the program:

- a `match` that doesn't handle every case: `This match doesn't handle Calm`;
- a message the receiver has no handler for: `Character has no handler for 'lern'. Did you mean 'learn'?`

Hints are milder: they point out something legitimate that may not be what you meant.

- a program's own definition of a library name: `'subset' is also the name of a library definition, subset(r, s). Here 'subset' means this program's own; rename it to use the library's.`;
- a comprehension whose `_` merges rows before they are added or multiplied: `In [1 - q for cause(_, q)], rows of 'cause' that differ only at '_' give one element, so product combines equal values once. If each row should count, name that column: cause(source, q). If each value should, say so: [1 - q for cause(_, q)].unique()`.

The CLI prints hints with `(hint)`, and the playground shows them below the warnings.

The playground shows types under the column names in the State tab (declared ones in bold, key columns marked); `npm run floor -- file.floor --types` prints them.

### Annotations

```floor
type Shape is Circle(r: Number) | Rect(w: Number, h: Number)
fn area(s: Shape): Number is match s { Circle(r) => 3.14 * r * r, Rect(w, h) => w * h }
relation born(who: String, year: Number)

interface Account { deposit(amount: Number) }
actor Savings(owner: String) : Account {
  state balance: Number is 0
  pub on deposit(amount) { balance := balance + amount }   // amount: Number, from the interface
}
```

`name: Type` can follow a relation column, a function parameter (and `): Type` its result), an actor parameter, a state field, a handler or interface parameter, and a constructor field. Every annotation is optional.

| Type | Holds |
|---|---|
| `Number`, `String`, `Bool` | numbers, strings, booleans |
| `Any` | anything (the same as no annotation) |
| `Fn` | functions |
| `Option(T)` | `Some(x)` with `x: T`, or `None` |
| `Result(T, E)` | `Ok(x)` with `x: T`, or `Error(e)` with `e: E` |
| `[T]` | lists of `T` |
| `[T, U]` | lists of exactly two, a `T` and a `U`. Any number from two up |
| `{x: T, y: U}` | records with these fields |
| `A \| B` | either |
| a `type`, actor class or interface name | its constructors, its actors |
| [a second name](#a-second-name-for-a-type) | what the type it stands for has |
| `Relation`, `Relation(T, …)` | only on a relation's column: it takes relations (with these column types) — see [Relations that take relations](#relations-that-take-relations) |

An annotated place is checked strictly: what flows into it must be known to fit, not just possibly fit. So a value that could be anything, like an unannotated message argument, is an error there, and the message names where it came from:

> Column 'qty' of Cart.in_cart is declared Number, but the message argument 'n' could be anything: annotate it, like n: Number

A handler without annotations takes its parameter types from the interface it implements; one that has its own must agree with the interface. Unannotated code is inferred as before, so a program can be annotated a piece at a time.

Where the checker can't see what a value will be, the runtime checks it: every message is checked against its handler's declared parameter types when it is delivered, whether it comes from the host (`rt.send`), the console, or code whose target is only known when it runs. A message that doesn't fit is *refused*: the handler doesn't run, and the tick's errors blame the sender, at the line that sent it if there is one:

> deposit("lots") to @acct from @f was refused: Savings.deposit expects a Number for amount, but got "lots"

Values are checked all the way in: list elements, record fields (a record must have exactly the declared fields), `Some`'s value, constructor fields with declared types, and the class of an actor reference (an interface accepts any class that implements it).

### A second name for a type

`type Name is` followed by one type gives that type another name. Use it for a shape that comes back, and to fix part of one:

```floor
type LoadFault is Missing(name: String) | Broken(line: Number)
type Load(T) is Result(T, LoadFault)
type Row is [Number]
type Cell is (Number | String)

fn row(name: String): Load(Row) is if name = "" then Error(Missing("row")) else Ok([len(name), 1])

test "Load is a Result" {
  expect row("ab").map(r => r.sum()) = Ok(3)
  expect row("") = Error(Missing("row"))
}
```

- **It is only a name.** `Load(Row)` and `Result([Number], LoadFault)` are the same type, and messages from the checker show the second. For a type that can't be mixed with another of the same shape, declare a record: `record Celsius(value: Number)`.
- `T` stands for a type that each use gives. Only second names have such parameters.
- With `|` between them, names after `is` are constructors. One of several types is written in brackets, as `Cell` is. A type with one constructor is a [record](#records-and-transitions), or has a `|` in front: `type Event is | Storm`.
- It can't stand for itself. A type that contains itself has a constructor in between: `type Tree is Leaf | Node(all: [Tree])`.
- It can be `pub`, and imported like any type. Only annotations can use it: values are made with the constructors of the type it stands for.

## Effects

An *effect* is anything code does besides compute a value. Code never changes the world while it runs: it asks, and the tick decides when the change happens. Each place you write code allows some effects and not others:

| Effect | Means | Comes from |
|---|---|---|
| `reads` | reads facts as of the start of the tick, and an actor's own as they are now | queries, comprehensions over relations, `rel[k]`, `Class.field(a, v)` |
| `time` | reads the clock | `now` |
| `state` | is an actor: its identity and own state | `self`, `:=` |
| `writes` | inserts or deletes facts at the end of the tick; for an actor, [in its own tables](#who-may-change-what) | `insert`, `delete` |
| `spawns` | creates actors at the end of the tick | `spawn` |
| `sends` | sends messages, delivered next tick | `<-` |
| `emits` | sends effects to the host after the tick commits | `emit` |

| Where | Allows | Tier |
|---|---|---|
| functions, state initial values, facts, `show` | nothing | pure |
| rules | `reads`, and the clock in the rule itself | reads |
| `never`, `warn`, `show`, `expect` | `reads`, `time` | reads |
| `when` reactions, live input from outside (console, host) | `reads`, `time`, `sends`, `emits` | requests |
| `at` blocks (input, written by the program's author) | everything but `state` | changes |
| handlers | everything | changes |

Using an effect where it isn't allowed is an error that names the place, the effect and what to do instead:

> A 'when' reaction can't insert into 'foo': it may only read facts, read the clock, send messages and emit effects. In Floor, rules only request actions: send a message to an actor that owns this change.

**Declaring effects.** A function or handler may list its effects after its signature with `!`:

```floor
fn loans_of(who) ! reads is len([t for Desk.loan(_, t, who, _)])
fn due_date() ! time is now + 3

actor Desk() {
  pub relation loan(title: String key, who: String, due: Number)
  pub on lend(title: String, who: String) ! reads, time, writes, emits {
    if loans_of(who) < 3 {
      insert loan(title, who, due_date())
      emit print("{who} borrows {title}")
    }
  }
}
```

- A function may declare `reads` and `time`. It can then be used only where those are allowed: a rule can call `loans_of` but not `due_date` (it can write `now` itself, and give a function the tick), and a pure function can call neither. Naming it counts as using it, so `["Ana", "Ben"].map(loans_of)` reads too.
- A handler that declares its effects may only do those. Without a declaration it may do anything.
- A function value reads the facts and clock of the code that calls it, not of the tick it was made in, so a lambda kept in private state or sent in a message never reads an old tick. One that reads facts or the clock can't be kept in public state or in a row, because rules read those and couldn't see what it reads.
- Declarations are optional and never change what a program does. `npm run floor -- file.floor --effects` lists each declaration's effects, declared or inferred. See [effects.md](effects.md) for the design and how other languages do it.

### What a runtime offers

`emit` asks for something to happen outside the program, and the runtime it runs in decides what that means. So **the runtime says which effects there are**, and an `emit` of any other is an error before the program runs:

> This runtime has no effect 'prnt'. Did you mean print?

A host's handlers are its list: `Floor.start(source, { effects: { print, heater } })`. It can also say what each is given, `compile(source, { effects: ["print(text)", "heater(room: String, power)"] })`, and then the arguments are checked. A host with one handler for everything (`onEffect`) can't miss one, so nothing is checked.

The command line, the editor and the playground only show effects. They have `print`, and whatever [a comment](#comments-for-the-runtime) says its real runtime has:

```floor
// runtime: effects heater(room: String, power: Number), notify(text)
when cold(room) { emit heater(room, 50) }
rule cold(room) if reading(room, c), c < 18
fact reading("hall", 16)
```

This describes the runtime a program is for. It doesn't give a runtime effects it hasn't got.

### Comments for the runtime

A program can say what it needs of its runtime in the comments above its first line:

| | |
|---|---|
| `// runtime: effects heater(room, power), notify(text)` | The [effects](#what-a-runtime-offers) its runtime has, besides `print`. A long list can take several comments |
| `// runtime: steps 50000000` | How many calls one evaluation may make, for [a long loop](#loops) |

What the host says goes first. The program means the same without these comments, and another runtime can pass over them, so a mistake in one is only a warning.

### Events

What went on in a tick can be asked about like any other relation. `received(who, message)` has a row for each message an actor handled, written as it is sent. `emitted(effect)` has one for each effect. `rejected(message)` says why a tick was rejected:

```floor
actor Character(pub name) {
  pub relation knows(secret)
  pub relation dead()
  pub on learn(secret) { insert knows(secret)  emit print("{name} learns {secret}") }
  pub on die() { insert dead() }
}
spawn @ben is Character("Ben")
at 1 { @ben <- learn("the map") }
at 2 { @ben <- die() }
at 3 { @ben <- learn("the key") }

never "{who} acted while dead" if received(who, _), prev Character.dead(who)
when received(who, learn(s)) { emit print("Someone told {who}") }

test "what was said and done" {
  expect received(@ben, learn("the map")) at 1
  expect forall Character.dead(who) at t { received(who, die()) at u, u <= t }
  expect emitted(print("Ben learns the map")) at 1
  expect always not received(_, learn("the key"))
  expect rejected("@ben acted while dead") at 3
}
```

- **They hold for one tick**, so `once received(…)` asks about all of them so far.
- **`received` can be read anywhere a rule can.** `emitted` is only for tests and questions from outside, since what a tick emits isn't complete until its reactions have run.
- Only messages that were *handled* count. One that was refused, not understood or failed isn't there, and a tick that is rejected received nothing.
- **`rejected` is all that is left of a rejected tick**: a row for what each `never` said, or the error that stopped it. It is for tests and questions from outside too, since for the program that tick never happened. `expect always not rejected(_)` says that nothing goes wrong.
- A name that no actor handles, or that nothing emits, is an error with a suggestion. So is the wrong number of arguments.
- Two equal messages to one actor in one tick are one row. To count them, give each something of its own.
- A program that has a relation of its own called `received`, `emitted` or `rejected` keeps it.

## Questions

A finished run can be asked anything a test can expect, and what an expression is: in the playground's console, with `npm run floor -- file.floor --ask 'q'`, or with [`rt.ask(q)`](embedding.md#asking-what-if). So a question can be tried there and then pasted into a test:

```floor sketch
knows(@dov, s)                                    // at the tick you look at
knows(@dov, s) at t                               // when?
knows(@dov, s) given { without at 3 }             // in another world?
price(item, _), Shop.till(@corner, n) given { without price(item, _) }     // which price matters?
total() given { fact price("tea", 4) }            // what would the total be?
why knows(@dov, s) given { without at 3 }         // why there, or why not?
```

- **[`given`](#other-worlds) means what it does in a test**: another run of the program from the start, asked at the end of it, or `at` a tick of it. Nothing in the run you look at changes, and the other one has no effects outside.
- **The other world gets the same input.** Messages you sent from the console, or a host did, arrive there at the same ticks. So the question is what would have happened to *this* run.
- **`why` and `why not` are about one tick of one world**, so the setup after them has values in it, no names from the rest of the question. In the Why tab, what you click on from there is explained in that world too.

## Why and why not

Any fact can be explained at any tick: in the playground's Why tab, with `why fact` in the console, with `npm run floor -- file.floor --why 'fact'`, or with `rt.why(src, tick)` and `rt.whyNot(src, tick)`. With `given { … }` after it, it is explained [in another world](#questions).

- **Why** a fact holds: the rule that gives it, the values of the rule's variables, and each fact, absence (`not`) and condition the rule used. Facts used are explained in turn, down to facts the program declared, facts an actor inserted (and the message it was handling), actor state, and the clock.
- **Why not**: for each rule that could give the fact, the first item of its body that leaves no candidates, and why. A row is missing (and, if a value is nowhere in that column, which value), a `not` is blocked by a fact that holds, a condition is false, a computed value is different. For a `forall` or a `not (…)`, it names a counterexample: a row that should have passed and didn't, or one that shouldn't be there. For a fact that only comes from outside, when it was last deleted, and by whom.

`why not` also takes a whole query, such as a `when`'s, to see which of its items stops it.

## Reserved words

`type fn relation fact rule never warn when actor interface spawn let in if then else match not and or true false self insert delete emit for now`. `at` and `show` are only keywords at the start of a declaration (and `at` in a test); `state` and `on` only inside an actor; `pub` only before a definition, or in an actor before a parameter, `state`, `relation` or `on`; `key` only after a relation column; `prev` and `once` only before a relation in a query, and `forall` only before a query; `test` only before a string at the start of a declaration, `expect` and `without` only inside a test, and `always` and `eventually` only inside an expectation. `from` and `use` are keywords only at the start of an import and between its parts, and `as` only after a name in its list. `min` and `max` mark a lattice column only after `:` in a relation's columns, and are functions everywhere else. Built-in type names (`Number`, `String`, `Bool`, `Any`, `Fn`, `Option`, `Result`) can't be used for your own types.

Converting a program into [another look](learn.md#other-looks) where one of its names is a keyword is refused, with a message naming it.

## Older forms

Version 4 has fewer ways to say the same thing. In a new file, an older form is an error that says what to write. A file that starts with `syntax: 3`, `2` or `1` in its front matter can still use them, and `npm run floor -- file.floor --convert recommended` rewrites one.

| Older | Now |
|---|---|
| `relation r(x) if q(x)` | `rule r(x) if q(x)` |
| `relation f(x) => x * 2` | `fn f(x) is x * 2` |
| `type Pair is Pair(left, right)` | `record Pair(left, right)` |
| `watch q(x)` | `show q(x)` |
| `scene "Dawn" { … }` | `at "Dawn" { … }` |
| `on add(x) => { n: n + x }` | `on add(x) { n := n + x }` |
| `expect q by 6` | `expect q at t, t <= 6` |
| `expect p(x) leads to q(x) within 2` | `expect forall p(x) at t, not p(x) at t - 1 { q(x) at u, t <= u <= t + 2 }` |
| `expect q(x) only after p(x)` | `expect forall q(x) at t { p(x) at u, u <= t }` |
| `historically p(x)`, `q(x) since r(x)` | Two rules: see [Rules that remember](#queries) |
