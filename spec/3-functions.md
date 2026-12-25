# Functions

An expression has a value. Working it out changes nothing, so when and how often a runtime does it can't be seen, except through errors.

## Expressions

- **[expr.strict]** *(candidate)* The arguments of a call, the parts of a value and the value of a `let` are worked out first. If one fails, so does the whole.
- **[expr.logic]** *(candidate)* `and` and `or` go from left to right and stop when the answer is known, so `x = 0 or 1 / x > 2` can't fail.
- **[expr.bool]** *(candidate)* The condition of an `if`, a guard and the sides of `and`, `or` and `not` have to be `true` or `false`. Any other value is an error: there is no truthiness.
- **[expr.if]** *(candidate)* `if c then a else b` works out only one of `a` and `b`.
- **[expr.let]** *(candidate)* `let p is e in body` matches `e` with the pattern `p`, and gives its names to `body`. A name hides one of the same name from outside. If the pattern doesn't fit, it is an error.
- **[expr.interpolate]** `"{e}"` puts the display form of `e` in the text.
- **[expr.record]** *(candidate)* `{...r, a: 1}` is a copy of the record `r` with the field `a` changed or added, and `{a}` is `{a: a}`. A record has the fields it was given, whatever their names, and no others.
- **[expr.field]** *(candidate)* `r.a` is the field `a` of a record, or the argument that a constructor's declaration names `a`. It is an error if there is none.
- **[expr.in]** *(candidate)* `x in xs` is whether the list `xs` has an element equal to `x`. For anything but a list it is an error.

## Patterns

- **[pattern.fit]** *(candidate)* `_` fits anything. A name fits anything, and is that value from there on. A number, text, boolean or `@ref` fits an equal value. `C(p, …)` fits the constructor `C` whose arguments fit, `[p, …]` a list of that length, and `[p, …, ...rest]` one at least that long, where `rest` is what is left.
- **[pattern.repeat]** A name that is twice in a pattern stands for equal values.
- **[pattern.either]** `p | q` fits what either does. Both have to give values to the same names.
- **[pattern.match]** *(candidate)* `match e { … }` takes the first arm whose pattern fits and whose `if` guard is true. If there is none, it is an error.

## Definitions

- **[fn.call]** *(candidate)* `fn f(a, b) is e` defines a function, and `f(1, 2)` is `e` with those values. Functions can call themselves and each other, in any order in the file. The wrong number of arguments is an error.
- **[fn.clauses]** *(candidate)* Several definitions of one name are its clauses, tried from top to bottom: the first whose patterns fit and whose guard is true gives the result. An error in that one is an error of the call, and no other clause is tried. If none fits, it is an error.
- **[fn.pure]** *(candidate)* A function can't read facts, the clock or `self`, and neither can a constant. A program where one does is refused. (`! reads` and `! time` are below.)
- **[fn.effects]** A function with `! reads` after its parameters can read facts, and one with `! time` can use `now`. It reads those of the tick it is called in. It can be called only from places that may do the same: a `! reads` function not from a pure one, and a `! time` function not from a rule either.
- **[fn.constant]** *(candidate)* `let n is e` at the top of a file is a constant.
- **[fn.lambda]** *(candidate)* `x => e` and `(a, b) => e` are functions without a name, whose parameters can be patterns. They keep the values of the names around them.
- **[fn.method]** `x.f(a)` is `f(x, a)`. Nothing is looked up in `x`.
- **[fn.method.name]** *(open)* What `None.f(a)` is. JavaScript reads it as the relation `f` of a class `None`, so it has to be written `(None).f(a)`.

## The prelude

These functions are in every program. A call with a value of another kind than it says is an error.

- **[prelude.lists]** For a list `xs`: `len(xs)` and `count(xs)` are how many elements it has, `empty(xs)` whether it has none, `contains(xs, x)` whether it has `x`, `map(xs, f)` the list of `f(x)`, `filter(xs, f)` the elements for which `f(x)` is true, and `fold(xs, start, f)` is `f(…f(f(start, x1), x2)…, xn)`.
- **[prelude.count]** `count(xs, f)` is for how many elements `f(x)` is true. `any(xs, f)` is whether it is for one, and `all(xs, f)` for all. `any(xs)` and `all(xs)` take a list of booleans. Of an empty list, `any` is false and `all` is true.
- **[prelude.range]** `range(a, b)`, for whole numbers, is the list from `a` up to but not including `b`, and empty if `b` isn't larger.
- **[prelude.range.fraction]** *(open)* `range` of a number that isn't whole. JavaScript goes up from it by ones.
- **[prelude.sum]** `sum(xs)` adds the numbers of a list, from left to right. Of an empty one it is 0.
- **[prelude.least]** `min(xs)` and `max(xs)` are the first and last element [in order](2-values.md#order), and `min(a, b, …)` takes them as arguments. Of an empty list they are an error.
- **[prelude.text]** For texts, `len(s)` is [how many characters](2-values.md#kinds) one has, and `contains(s, part)` whether `part` is in it, as whole characters. `""` is in every text. `str(x)` and `show(x)` are the [display and source form](2-values.md#written-out).
- **[prelude.option]** `Some(x)` or `None` is a value that may be missing, and `Ok(x)` or `Error(e)` one that may have failed. `map(o, f)` changes the value inside `Some` and `Ok`. `and_then(o, f)` is `f(x)` there, which has to give one of the same type. Both leave `None` and `Error(e)` as they are. `getOr(o, d)` is the value, or `d`. `or_error(o, e)` is `Ok(x)` for `Some(x)`, and `Error(e)` for `None`.
- **[prelude.names]** A program's own definition of a name comes before the prelude's.

## Libraries and other files

- **[import.library]** `from unstable_math use sqrt` brings a definition of the [standard library](../docs/language.md#the-standard-library) into scope. Every library has a name that starts with `unstable_`, and what they hold isn't specified here.
- **[import.scope]** *(open)* Which libraries are in scope without an import. The conformance suite has only the prelude.
- **[import.file]** `from "dice.floor" use Throw, points as worth` brings in definitions of another file that are marked `pub`. Its actors, `at` blocks, checks, reactions, tests and `show`s stay behind.
