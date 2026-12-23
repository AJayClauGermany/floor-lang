# Functions are relations: one equality for both

`fn square(x) is x * x` defines a function. `square(4) = 16` tests an equality. In a query, `square(x) = 16` asks which values make that same equality true. **A query can use a function as a relation, in whichever direction its body can be solved in.**

[examples/09-equations.floor](../examples/09-equations.floor) demonstrates the prototype. [tests/equations.test.ts](../tests/equations.test.ts) pins it down. [Solvers and the runtime](solvers.md) proposes how to change algorithms without changing what a query means.

## Contents

- [The correspondence](#the-correspondence)
- [Definitions, equality and updates](#definitions-equality-and-updates)
- [The prototype](#the-prototype)
- [How it works](#how-it-works)
- [Where it stops](#where-it-stops)
- [Trying it out](#trying-it-out)
- [Next steps](#next-steps)
- [Where the ideas come from](#where-the-ideas-come-from)

## The correspondence

**A function is a table.** `fn square(x) is x * x` means the same as an endless table with one row for each `x`:

| x | square(x) |
|---|---|
| … | … |
| -4 | 16 |
| 3 | 9 |
| 4 | 16 |
| … | … |

It is a relation `square(x, y)` with exactly one `y` for each numeric `x`. A `key` column guarantees **at most one** result per input (a functional dependency), not that every input has a result. So `relation price(item key, cents)` is a partial function from items to prices, and `price[item]` can return `None`.

**A relation is a function to true or false.** `rule adult(p) if born(p, y), 2026 - y >= 18` defines the function that answers true for adults and false for everybody else. Floor already uses both readings. A function that returns a Bool can be used as a query item (`rule e(x) if n(x), even(x)`), and a relation can be used as a Bool in an expression (`adult("Ada")`, in a function marked `! reads`).

So functions and relations are not two kinds of thing. What actually differs between Floor's two sides is something else:

| | A function call (expression) | A query item |
|---|---|---|
| How many answers | exactly one, or an error | none, one or many |
| Unknowns | none: every argument is a value | any variable not yet bound |
| Who lists the rows | nobody: rows are computed when asked for | a rule lists every row, up front |
| Rows | possibly endless (`square`) | always finite (range restriction) |
| Evaluation | top-down, on demand | bottom-up, eagerly, incrementally |

The first two rows are the real split. An expression is deterministic: it has one value. A query is a search: it has a set of answers. A function used *in an expression* must give one answer. The same function used *in a query* is free to be the relation it always was, and a relation can be asked from either end.

That is why running a function backwards belongs in queries. Backwards, `square` is not a function at all: 16 has two square roots. In a query that is fine, since it just gives two answers.

**Implication and equivalence.** A single rule says its body implies its head, not the converse. Under the closed-world reading, a derived fact must have support from *some* rule. Combining all the rules for `ancestor` gives a logical equivalence (Clark's completion):

<!--
```floor
relation parent(p, child)
```
-->

```floor more
rule ancestor(a, d) if parent(a, d)
rule ancestor(a, d) if parent(a, m), ancestor(m, d)
// means
//   ancestor(a, d) ⇔ parent(a, d) or (exists m: parent(a, m) and ancestor(m, d))
```

For positive recursive rules, Floor takes the *least* solution: an unsupported fact is false. Recursion through negation can instead leave a fact undefined under the well-founded semantics. That is a truth status, distinct from a recursive function call that never returns.

## Definitions, equality and updates

Recommended uses `is` to introduce a meaning, `=` for a relation between values and `:=` for a change of state. Only equality is symmetric: swapping the sides of a definition or an update changes what it does.

| Written | Where | Mathematical reading |
|---|---|---|
| `fn square(x) is x * x` | declaration | Definition: square(x) ≔ x·x |
| `square(4) = 16` | expression | Proposition: is 4·4 equal to 16? The result is `true`. |
| `square(s) = 16` | query | Solution set: {s \| s² = 16} = {-4, 4} |
| `n := n + 1` | handler | Transition: n′ = n + 1, where n′ is the new draft value |

`y = square(x)` binds `y` when `x` is known, checks when both are known and solves for `x` when only `y` is known. These are modes of one equation. Binding a query variable never changes actor state. Inequality (`!=`) is only a test: Floor can't bind an unknown by listing everything unequal to a value.

Recommended still accepts `=` in definitions and `==` as an alias for `=` in both expressions and queries. The [other presets](syntax-survey.md#the-other-presets) keep their spellings.

## The prototype

### A function is a relation in a query

A function with one more argument than it takes is the relation between its arguments and its result: `square(x, y)` is the query item `y = square(x)`.

```floor
fn square(x) is x * x
rule squared(n, s) if n in [1, 2, 3], square(n, s)    // 1 1, 2 4, 3 9
```

### It runs in whichever direction is known

When the result is known and an argument is not, Floor solves for the argument:

```floor more
fact area(16), area(9), area(-1)
rule side(a, s) if area(a), square(s) = a              // side(16, -4), side(16, 4), side(9, -3), side(9, 3)

fn celsius(f) is (f - 32) * 5 / 9
rule fahrenheit(c, f) if reading(c), celsius(f) = c   // 100 -> 212, 0 -> 32, -40 -> -40

fn email(user, host) is user ++ "@" ++ host
rule user_of(a, u) if address(a), email(u, _) = a      // "ana@example.org" -> "ana"

rule halves(xs, ys) if xs ++ ys = [1, 2, 3]            // all four splits: Prolog's append

fn reversed(xs) is match xs { [] => [], [h, ...t] => reversed(t) ++ [h] }
rule backwards(xs) if reversed(xs) = ["c", "b", "a"]  // ["a", "b", "c"]
```

<!--
```floor more
fact reading(100), reading(0), reading(-40)
fact address("ana@example.org")
test "the answers in the comments" {
  expect side(16, -4), side(16, 4), side(9, -3), side(9, 3)
  expect not side(-1, _)
  expect fahrenheit(100, 212), fahrenheit(0, 32), fahrenheit(-40, -40)
  expect user_of("ana@example.org", "ana")
  expect 4 = len([1 for halves(xs, ys)])
  expect backwards(["a", "b", "c"])
}
```
-->

The same works anywhere a query does: rules, comprehensions (`[s for square(s) = 9]` is `[-3, 3]`), `not square(_, a)`, `for` loops in handlers, watches, tests, and the console (`square(x) = 16`).

`why` explains through it (`square(s) = a  (a = 16)`), and `why not` names the equation: *No value of s makes square(s) equal 2.*

### Every answer is checked forwards

Solving only proposes answers. Each one is then checked by running the expression forwards, and dropped if it doesn't give the value. This rules out wrong candidates but [cannot detect missing answers](solvers.md#correct-answers-can-still-be-incomplete):

- a guard or an earlier `match` arm that would have caught the argument rules it out, because forwards it goes down another path;
- an `if` branch is kept only when its condition agrees;
- float rounding can't give a wrong answer: `square(x) = 2` has **no** answer, because `1.4142135623730951 * 1.4142135623730951` is `2.0000000000000004`, not 2.

### What can't run backwards is an error before the program runs

Before the program runs, the planner decides whether each equation can be solved in the mode it is used in. This is the same planning that already orders query items, extended with modes as in Mercury. A query that would have endless answers, or that might never stop, is a compile error that says why:

```text
rule r(x, y) if x + y = 10
  'x + y' has more than one unknown (x, y), so it has endless answers

fn sign(x) = if x > 0 then 1 else 0
rule r(x) if sign(x) = 1
  in 'if x > 0 then 1 else 0', 'x > 0' holding doesn't say what x is

fn count(n) = if n == 0 then 0 else 1 + count(n - 1)
rule r(n) if count(n) = 3
  running count backwards calls itself on a value that isn't smaller, so it might never stop

rule r(xs) if len(xs) = 3
  'len' is built in, and built-ins only run forwards

fn square(x) = x * x
rule r(x, y) if square(x, y)
  'square' is a function: it has a row for every possible argument, so its rows can't be listed
```

In each case the fix is the one Datalog already asks for: bind the variable with a relation or `x in list` first. The equation is then a check, which always works.

## How it works

The work is in [src/lang/semantics/solve.ts](../src/lang/semantics/solve.ts), with hooks in the planner in `interp.ts`. Nothing else in the engine changed: a solved equation is just another step in a rule's plan, so incremental evaluation, explanations and the well-founded semantics work through it unchanged.

- **Normalizing.** `f(a, r)` with one argument too many becomes `r = f(a)`. In a query, `a == b` becomes `a = b`. A `_` inside an expression to solve becomes a fresh unknown that nobody reads.
- **Planning.** An equation with one side known and unknowns on the other is a candidate step. `Solver.whyNot` decides, by the expression's shape, whether it can be solved. If so, the step runs late (after relations that could bind the variables and turn it into a cheap check). If not, its reason goes into the error.
- **Solving** works against a value, never with logic variables, because Floor values are ground. Each kind of expression has a rule:
  - variables, literals, constructors, lists and records: pattern matching;
  - `++` on lists and strings: strip a known side, or try every split;
  - `+ - * /` with one side known: undo it. A polynomial of degree at most 2 in one unknown: its real roots (so `x * x - 5 * x + 6 = 0` gives 2 and 3);
  - `if`: each branch, then the condition must agree. An unknown condition `n = 0` is itself solved, as an equation;
  - `match` and `let`: solve the arm's body, rebuild the value its pattern matched, then solve the scrutinee against it;
  - a call to a function written in Floor: solve its body for its parameters, check the call forwards, then solve the arguments against the parameters.
- **Termination.** A function that runs backwards into itself must do so on a strictly smaller part of the value it was asked for: a constructor's field, a list's tail, or one side of a `++` whose other side can't be empty. `reversed` qualifies; `count` (`1 + count(n - 1)`) doesn't, because 3 leads to 2, 1, 0, -1, … with nothing to stop it. The planner enforces this, and there is also a depth limit of 200 nested calls as a backstop.

## Where it stops

- **Only what has finitely many answers.** Two unknowns in one sum, an `if` whose false branch doesn't pin its argument, and a `match` arm with `_` all have endless answers, and are refused. A finite domain bound first (`x in range(0, 10)`) turns them into generate-and-test, as before.
- **Floats.** Inverse arithmetic is exact only when the float operations are. The forward check keeps answers correct, at the cost of missing those that don't round-trip (`square(x) = 2`).
- **Most built-ins and string templates run forwards only.** `len(xs) = 3` and `"n{n}" = "n3"` are refused. (`reverse(xs) = [1, 2]` works, as do `-x = 3` and `(not b) = true`.) Templates turn numbers into text, which has more than one way back (`"1"` comes from `1` and from `"1"`). Joining strings with `++` runs backwards fine.
- **`or` binds only what nothing else does.** `x = 1 or x = 2` gives `x` two answers, if every side says what `x` is and nothing else in the query does. Next to `item(x)` it is an ordinary condition, tried left to right, so `x = 0 or 1 / x > 2` is safe there.
- **A rule's head doesn't run backwards.** `rule append(xs, ys, xs ++ ys)` lists rows from known lists; only functions are solved. This is the next step.
- **Partiality.** Forwards, a function with no matching arm is an error. Backwards, as a relation, an argument with no matching arm just has no row. The prototype keeps the error forwards, so the two readings agree only where the function is total.

## Trying it out

The prototype is meant to be played with before it goes further. Start from [examples/09-equations.floor](../examples/09-equations.floor), in the playground or with `npm run floor -- examples/09-equations.floor`. The console takes equations directly: `square(x) = 16`, `xs ++ ys = [1, 2]`, `why side(2, s)` (it says why there is no answer).

Things worth probing, and what each would tell us:

- **Where the boundary falls.** Write functions you'd expect to run backwards and see which are refused. Is each refusal's reason clear enough to know what to change? `fn f(n) is if n = 0 then 1 else n * 10` solves (`f(n) = 1` gives 0 and 0.1), but `fn sign(x) is if x > 0 then 1 else 0` doesn't. Does that line feel principled, or arbitrary?
- **Surprising answers.** A function run backwards can have more answers than you'd guess (`f(n) = 1` above), or none where you'd expect one (`square(x) = 2`, from float rounding). Which surprises are teaching moments, and which are traps?
- **Mixing with a domain.** `x in range(0, 3), x + y = 10` works: the domain binds `x`, then the equation solves for `y`. Does it read naturally that order doesn't matter here, as elsewhere in queries?
- **`f(a, r)` against `f(a) = r`.** Both spellings work. Which do people reach for? If one never gets used, it can go.
- **Errors in the right place.** An unsolvable equation is an error before the program runs. Is that better than solving what it can at run time and failing only on the values that need more?

What breaks or feels wrong while trying these should decide which of the next steps come first.

## Next steps

The prototype goes one way: functions become relations. Going the other way would give Floor one kind of definition.

1. **A rule that can't be listed is a function.** Today `rule square(x, x * x)` is an error, because `x` in the head isn't bound. It could instead declare a relation computed on demand, which can be asked only with `x` known (or its result, if it solves). A function is then just a rule whose rows are endless. In Datalog terms this is the demand (magic-sets) transformation: rows are derived top-down from the arguments a query gives, not bottom-up for every possible argument. The checker already knows which rules can be listed (range restriction). The ones that can't would become functions, instead of errors.
2. **A function written as several equations is a keyed rule.** `fact_of(0) = 1` and `fact_of(n) = n * fact_of(n - 1) if n > 0` read as two rules for `fact_of(n, r)`, with `n` as the key. A rule's clauses are a union, and a function's equations are tried in order, but the key reconciles them. Floor already rejects a tick in which a keyed derived relation has two rows for one key, so overlapping equations that disagree are caught. Order would be needed only for an explicit `otherwise`.
3. **Keyed relations called like functions.** `price("bread")` and `price["bread"]` could be one spelling: a relation with a key, called with its key, gives `Some(row)` or `None`.
4. **Declared inverses** for built-ins and other functions that can't be solved from their body: `fn celsius(f) = (f - 32) * 5 / 9 inverse c => c * 9 / 5 + 32`, checked forwards like any other answer.
5. **Small gaps from the prototype.** `x = 1 or x = 2` binding and inverses for `reverse`, `-` and `not` are done. String templates whose holes are strings need a decision first: `"n{x}" = "n3"` has the answers `3` and `"3"`, unless types say which.
6. **Modes in the effect report.** `--effects` could also list, for each function, the directions it runs in and how many answers each gives. That is Mercury's determinism: `square` backwards gives 0 to 2 answers, `celsius` backwards exactly one.

The line to keep is the one in the first table: **expressions have one answer, queries have a set**. Verse and Curry remove it, so any expression can have several values or none. That makes the two sides one language, but every expression becomes a search, and Floor would lose its promise that expressions are deterministic and ticks are cheap. Keeping the line means relations and functions share one rule set (equations), while the search happens only where a query asks for it.

## Where the ideas come from

| Idea | From |
|---|---|
| A relation is defined by its rules, read as an equation under the closed-world assumption | Clark's completion (negation as failure) |
| `=` binds, checks or builds, depending on what is known | Prolog's unification |
| Which arguments must be known (modes) and how many answers each mode gives, checked before running | Mercury |
| Functions that run backwards by solving their bodies; `=:=` (constraint) beside `==` (test) | Curry's narrowing |
| One `=`, for unification, inside a functional language; expressions with any number of values | The Verse calculus |
| Functional predicates, `age[p] = n`: a function is a keyed relation | LogiQL |
| Running interpreters and `appendo` backwards | miniKanren |
| A state change as an equation between this step and the next, `x' = x + 1` | TLA+ |
| Definitional versus propositional equality | Martin-Löf type theory |
| Equations as rewrite rules in both directions | Maude; egglog's equality saturation |
