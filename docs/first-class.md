# Relations, functions, expressions and constraints as values

Question 7 of the [relation roadmap](relation-roadmap.md#decisions). **Status: research, but for functions with a name, which [a row can now hold](language.md#functions-in-rows).** Relations are still resolved when the program is compiled, and stay live definitions read at the snapshot a query asks for.

The long-term direction is to treat as many constructs as reasonably possible as values. This note separates the cases that are easy to conflate, says what Floor does for each today, and lists what each would need.

## What Floor does today

Probed on this branch:

| Case | Today | Why |
|---|---|---|
| A relation named in a definition: `reach(trusts, a, b)` | **yes**, compile-time specialization | stage 1 |
| A function passed as a value: `xs.map(square)`, a lambda | **yes** | closures are values |
| A function in private actor state | **yes** | |
| A function with a name in a fact, a derived row or public actor state: `fact operation("square", square)` | **yes**, if it reads no facts or clock | its name gives it equality, an order, a key and a printed form. What it read would be hidden from the engine |
| A lambda in one: `fact operation("square", x => x * x)` | **no** | it has no name to ask for or to print. Two of them are equal by code and captured values |
| A relation chosen by a query: `pick(r), reach(r, a, b)` | **no**, a compile error | a relation is chosen when the program is written |
| A relation chosen among a known few | by encoding: a tag column (experiment A) | |
| A relation returned from a function, or stored | **no** | |
| An expression or a constraint kept for later | only as a closure | |

## The distinctions

These look alike and mean different things. Conflating them is the main risk.

| Kind | Example | What is stored | When it is evaluated | Equality |
|---|---|---|---|---|
| A reference to a known relation | `reach(trusts)` | a name | at each snapshot a query reads | by name |
| A choice among known relations | `route(kind)`, kind ∈ {road, ferry} | a tag | at each snapshot, the tag picks an instance | by tag |
| A relation stored in a table | `fact uses("trust", trusts)` | a reference, or its rows | live: each snapshot; frozen: never again | by reference, or by rows |
| A relation returned from a function | `fn graph(kind) = …` | a reference (a function can't read facts) | where it is used | by reference |
| A relation built from others | `compose(r, s)` at run time | a relation expression | each snapshot | structurally, or by rows |
| A function in a table | `operation("square", x => x * x)` | a closure, or its code | when applied | by code, never by behaviour |
| An expression kept for later | `x * x` with `x` free | an expression and its free variables | when the variables are given | by code |
| A constraint | `x > 0` over an unknown `x` | a Boolean expression over unknowns | when narrowed, or checked | by code |
| A query | `knows(a, b), not enemy(a, b)` | a relation with columns for its free variables | at a snapshot | by code |
| The result of any of these | its rows at tick 7 | rows | already | by rows |

Three pairs matter most:

1. **Live reference or frozen rows.** A reference read at tick 9 gives tick 9's rows. Rows captured at tick 7 stay tick 7's. Stage 1 chose live, and made frozen rows need an explicit operation. Anything stored must say which it is.
2. **Code or behaviour.** Two functions with the same results are not detectably equal. Storing a function in a set of rows needs equality by code (two lambdas with the same text and captured values), which is a decision, not a fact.
3. **Callable or enumerable.** A function can be called with inputs. A relation can be listed, or queried in some directions. `square` as a function is callable; as a relation it can be run backwards from a result but not listed. The library already reports this distinction ("a function: it can test a value, but not list the values it holds").

## One model, with distinct capabilities

Every case above is a relation with some columns as inputs, described by what it can do:

| Construct | As a relation | Capabilities |
|---|---|---|
| A table | all columns stored | listed, any direction |
| A derived relation | all columns derived | listed, any direction |
| A computed relation `fn f(x) is …` | `f(x, y)` | called forwards; backwards when solvable |
| A function | `f(x, y)` with `y` determined by `x` | called |
| A test | `p(x)` | tested, not listed |
| An expression with free variables `v` | `e(v, result)` | called once `v` is given |
| A constraint | `c(v)` | tested; narrowed when its domain allows |
| A query | `q(v)` | listed at a snapshot |
| An alternative-valued expression | rows over its choices ([parallel values](parallel-values.md)) | observed |

The shared model is the relation; the capabilities are what the planner already asks about: which columns must be bound, whether rows can be listed, what it reads, and whether it can be run in this direction. So a single abstraction can describe all of them, and the [relation catalog](../src/lang/semantics/relations.ts) is already a first version of that description. What should *not* be unified is the capability set: a test that can't be listed must keep saying so.

## How first-class relations would interact with the rest of Floor

| Concern | What it means |
|---|---|
| Gradual typing | `Relation(String, String)` is now an annotation on a definition's column. As a value type it would be the type of a stored reference, and `Relation(String, String)` its columns. Capabilities (listable, callable, which modes) would be part of the type, or checked at use. |
| Purity and effects | A relation reference is pure to hold and reads facts when queried. A stored one would carry its read effect, as a function value that reads already does. |
| Closures | An expression stored with captured values: capture by value, like Floor's lambdas today. A captured binding with alternatives captures its choice. |
| Equality and identity | Needed before references can be rows: by name for known relations, by structure for built ones, by code for closures. Never by behaviour. |
| Evaluation strategy | A stored reference is resolved at use. With a finite set of possible references (every relation the program names), dispatch can still be compiled: one instance per candidate, and a join on the tag. Only references built at run time need an interpreter. |
| Incremental computation | Compiled dispatch keeps today's incremental maintenance. An interpreted relation expression must be maintained by evaluating it as data, as Datafun and Flix's first-class constraints do. |
| Historical snapshots | A live reference read at an old tick reads that tick. A frozen one carries its tick. |
| Serialization and replay | Names and structures serialize; closures serialize as code and captured values, if those are data. Replay must not depend on object identity. |
| Ownership and private state | A reference must not reach private fields or confer write access, as relation arguments already can't. |
| Native and Floor definitions | A reference to a native relation and one written in Floor must look alike, as library definitions already do. |
| Modules and libraries | Importing a known relation needs no runtime values: it is still resolved at compile time. Modules are a reason to name relations across files, not to make them values. |
| Compilation and performance | Compile-time specialization measured the same as handwritten rules (stage 1). Runtime dispatch would cost a join per use, at least, and lose some planning. |

## The `operation` example

```text
fact operation("square", x => x * x)
fact operation("double", x => x * 2)
rule result(name, input, output) if operation(name, f), output = f(input)
```

This is illustrative notation from the roadmap discussion. The rule works as written, and the facts do once each function has a name: `fn square(x) is x * x` and `fact operation("square", square)`. Three readings, from least to most new:

1. **Functions as data, by name.** [Implemented](relation-roadmap.md#25-a-row-can-hold-a-function-with-a-name). The set of operations is fixed in code.
2. **Closures in rows.** Allow lambdas in facts too, compared by code. They have equality and an order now, by code and captured values. What is missing is a printed form that can be read back, and a reason to want one without a name.
3. **Expressions as values.** Store `x * x` as an expression with the free variable `x`, and evaluate it when `x` is given. This can also run backwards (`f(x) = 16`) when the expression is solvable, which a closure can't. It is the same object as a constraint with one free variable.

Reading 1 gives the example its meaning. Reading 3 is the one that connects functions, expressions and constraints, and needs an expression value type and a planner for it.

## Recommendation

1. **Keep compile-time resolution.** Nothing in the current examples needs a relation chosen at run time.
2. **When modules come, import relations by name**, resolved at compile time. Don't introduce runtime relation values for imports.
3. **First experiment, if wanted:** compiled dispatch over a finite set of known relations (reading a tag from a row and joining with one instance per candidate). It keeps incremental maintenance and gives "choose a relation by data" without an interpreter.
4. **Functions with a name in facts** (reading 1) are done. Lambdas (reading 2) wait for an example where a name is in the way.
5. **Defer** relations built at run time and expression values until parallel values or constraints need them. They share one design: a relation-valued value.
