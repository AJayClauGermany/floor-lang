# Relations

A relation is a set of rows. At each tick, its facts are what the program stated and what actors changed, and rules derive the rest from them.

## Facts and rules

- **[fact.set]** *(candidate)* A relation has each row once, and its rows have no order.
- **[fact.declare]** `relation r(a, b)` declares a relation and names its columns. A `fact`, a rule's head or an `insert` declares one too. All uses of a relation have the same number of columns.
- **[fact.unknown]** *(candidate)* A query of a relation that nothing declares is an error, and so is one with the wrong number of columns.
- **[fact.function]** A row can hold a function that has a name. One without a name, or that reads facts or the clock, can't be in a row, alone or inside another value.
- **[rule.derive]** *(candidate)* `rule head if body` gives the row `head` for each answer to `body`. A relation has the rows of all its rules. The head's arguments can be any expression of the body's names.
- **[rule.fixpoint]** *(candidate)* Rules can depend on each other and on themselves. Their relations are the smallest that satisfy every rule. Nothing is true only because it would support itself.
- **[rule.separate]** A relation has either facts or rules, not both.
- **[alias.name]** `relation b is a` gives `a` a second name. Both can be used for the same rows, everywhere.
- **[alias.order]** `relation child_of(c, p) is parent(p, c)` is another name with the columns in another order. The right side has each column once.

## Queries

A query is a list of items separated by commas. An answer gives a value to each of its names so that every item holds. Rules, checks, `when`, `show`, `for` and comprehensions all have the same queries.

- **[query.atom]** *(candidate)* `r(a, b)` holds for each row that fits. An argument can be a name, a pattern or an expression, whose names get their values from other items: `r(n + 1)` doesn't give one to `n`. The same name stands for one value in the whole query, and `_` for anything.
- **[query.subject]** `a.r(b)` is `r(a, b)`, wherever a relation can be written. If the name is a function's, it is a call.
- **[query.not]** *(candidate)* `not r(a, _)` holds if no row fits. Its names have to get their values from other items.
- **[query.equal]** *(candidate)* `x = e` holds for the `x` that is equal to `e`, where `x` can be a pattern. `==` means the same. If both sides are known, it is a condition.
- **[query.in]** *(candidate)* `x in xs` holds for each element of the list `xs` that fits `x`.
- **[query.condition]** *(candidate)* An expression that is `true` or `false` is a condition.
- **[query.now]** *(candidate)* `now` is the number of the tick, and `now(t)` holds for that `t`.
- **[query.logic]** `p or q` has the answers of either side, `not (p, …)` written with `and` or `or` inside holds if there is no answer, and `p and q` is `p, q`. Names that only one side of an `or` gives a value can't be used outside it.
- **[query.forall]** `forall q { r }` holds if every answer to `q` is one to `r`, and also if `q` has none.
- **[query.order]** *(candidate)* The order of the items never changes which answers there are.
- **[query.bound]** *(candidate)* Each name has to get a value from an item that can give it one. A query where one doesn't is refused.
- **[query.prev]** *(candidate)* `prev r(…)` reads `r` as it was at the end of the last tick. At tick 0 it is empty. A rule can read its own relation this way.
- **[query.once]** `once r(…)` holds for each row that `r` has had at some tick so far, this one included.
- **[query.solve]** An equation can be solved for a name inside an expression: `square(x) = 16` has the answers `-4` and `4`. See [equations](../docs/equations.md).
- **[query.graph]** A function can be asked like a relation with the result as its last column, `double(x, y)`.
- **[query.constant]** A constant isn't a relation. If it holds a function, `f(x)` as an item is a call, as it is for a function's name.
- **[query.fail]** A calculation that fails counts only if all other items of the query hold: `x != 4, y = 1 / (x - 4)` never fails, whichever is written first. If it counts, the whole query fails.

## Lists from queries

- **[list.distinct]** `[e for q]` has one element for each answer to `q`, where answers differ if one of the query's own names does. So `[cost for line(item, cost)]` has a cost for each line, and `[cost for line(_, cost)]` each cost once.
- **[list.outer]** Names that also have a value outside the comprehension keep it: in `rule total(g, sum([x for item(g, x)])) if group(g)` there is a sum for each `g`.
- **[list.rows]** Over a relation, the elements are in the [order](2-values.md#order) of the rows: by the first column, then the second, and so on.
- **[list.keep]** Over a list, they keep the list's order and its repeats.
- **[list.nested]** With several sources, the one written first changes slowest.
- **[list.member]** If a name has its value from an item before it, `x in xs` is a condition, and repeats in `xs` don't matter.

## Negation and aggregates

- **[strata.not]** *(candidate)* What a rule uses under `not`, `forall` or a comprehension is worked out completely before the rule. That gives one answer whenever no relation depends on itself through one of them.
- **[strata.aggregate]** *(candidate)* A program where a relation depends on itself through a comprehension is refused.
- **[strata.undefined]** A relation that depends on itself through a plain `not` has the well-founded answer: each fact is true, false or undefined. `not` of an undefined one is undefined too, whoever asks. In `show`, checks, reactions, tests and queries from outside, undefined counts as not holding. `expect not q` says that `q` doesn't hold, so it passes for an undefined `q`.

## Keys

- **[key.upsert]** *(candidate)* With `relation r(k key, v)` there is at most one row for each `k`. Inserting another replaces it. Several columns can be keys together.
- **[key.lookup]** *(candidate)* `r[k]` is `Some(v)` if there is a row with that key, and `None` if not. With more than one other column, `v` is a record of them.
- **[key.fact]** *(candidate)* Two facts in the program with the same key, and different rows, are an error.
- **[key.derived]** If rules give a keyed relation two rows with one key, it is a violation, as if a [`never`](5-time.md#checks) had found it: at every tick that leaves them there, whether or not it touches them.
- **[key.best]** A `min` or `max` column, `relation trip(to, d: min)`, keeps for each value of the other columns the row with the smallest or largest, also where the rules depend on themselves.

## Relations given to relations

- **[generic.use]** `rule reach(edge, x, y) if edge(x, y)` has a column that takes a relation, and `reach(road, a, b)` is the relation made by putting `road` in its place. See [the reference](../docs/language.md#relations-that-take-relations).

## Large relations

- **[large.demand]** *(open)* How many rows a rule can give. JavaScript lists up to 200,000, and works some larger relations out where they are used.
- **[large.rounding]** *(open)* The order in which a `sum` over a large query adds, which can change the last digits of a sum of fractions.
