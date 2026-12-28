# Trying relations that take relations

A hands-on walkthrough of what [PR 13](https://github.com/AJayClauGermany/floor-lang/pull/13) added to Floor, and what the review of its open questions added since ([decisions](relation-roadmap.md#decisions)). Each step is a program you can paste into the playground or save as a `.floor` file and run. Every program here is run by `npm test` ([guide tests](../tests/guide.test.ts)), so they work as written.

The reference is [Relations that take relations](language.md#relations-that-take-relations) in the language guide. The reasoning and measurements are in the [relation roadmap](relation-roadmap.md#progress). This page shows how it feels to use.

## What changed, in one paragraph

A rule can now take a **relation** as one of its columns, not only values. You write a definition like "reachable through some `edge`" once and use it for `trusts`, `road`, an actor's field, or anything else with two columns. Floor makes a separate, ordinary relation for each use before the program runs, so they behave exactly like rules you'd write out by hand: same answers, same explanations, same incremental updates. On top of that, Floor ships a **library** of 61 such definitions, written in Floor: relational algebra (inverse, closure, transitive, reflexive, …), sets, spans of integers, possible worlds and evidence. You can use them without importing anything.

Nothing else changed. Programs that ran before mean the same thing; some now get a hint (step 3 and step 8).

## How to try it

In the playground:

```bash
npm run dev
```

Open the address it prints, choose **Relations that take relations** from the examples menu (or go to `#relations`), and use the Ticks, State, Why and Dataflow tabs as usual. Instances such as `reach(leans_on)` show up there under that name. To try a step from this page, paste its program into the editor.

From the command line, save a program as `try.floor` and run its tests:

```bash
npm run floor -- try.floor --test
```

Ask why something holds:

```bash
npm run floor -- try.floor --why 'trusted("Ana", "Cara")'
```

See the column types of every relation, instances included:

```bash
npm run floor -- try.floor --types
```

See each tick's evaluation:

```bash
npm run floor -- examples/11-relations.floor --ticks
```

## 1. Write it once, use it twice

```floor
fact trusts("Ana", "Ben"), trusts("Ben", "Cara")
fact road("village", "harbour"), road("harbour", "lighthouse")

rule reach(edge, x, y) if edge(x, y)
rule reach(edge, x, z) if reach(edge, x, y), edge(y, z)

rule trusted(a, b) if reach(trusts, a, b)
rule connected(a, b) if reach(road, a, b)

test "one definition, two relations" {
  expect trusted("Ana", "Cara")
  expect connected("village", "lighthouse")
  expect not trusted("village", "harbour")
}
```

What to notice:

- **Nothing has to mark `edge` as a relation.** Floor sees that the body uses `edge(x, y)` as a relation, and that no rule uses it as a value. You may mark it, `rule reach(edge: Relation, x, y) if edge(x, y)`, and the program means the same; using a marked `edge` as a value is then an error. `edge: Relation(String, String)` also checks the columns of what it's given ([decision 1](relation-roadmap.md#1-relation-parameter-annotations)).
- **The two uses don't share rows.** `reach(trusts, …)` never sees a road. Each use is its own relation, `reach(trusts)` and `reach(road)`.
- **Explanations read the way you wrote them.** `--why 'trusted("Ana", "Cara")'` prints:

```text
why trusted("Ana", "Cara"), at tick 0:
  trusted("Ana", "Cara")  — by the rule at line 7, with a = "Ana", b = "Cara"
    reach(trusts, "Ana", "Cara")  — by the rule at line 5, with x = "Ana", y = "Ben", z = "Cara"
      reach(trusts, "Ana", "Ben")  — by the rule at line 4, with x = "Ana", y = "Ben"
        trusts("Ana", "Ben")  — a fact (line 1)
      trusts("Ben", "Cara")  — a fact (line 1)
```

- `--types` lists `reach(trusts, x: String, y: String)` and `reach(road, x: String, y: String)`: each use gets its own types.

## 2. Name a use, reorder it, nest it

```floor
fact trusts("Ana", "Ben"), trusts("Ben", "Cara")
fact road("village", "harbour"), road("harbour", "lighthouse")

rule reach(edge, x, y) if edge(x, y)
rule reach(edge, x, z) if reach(edge, x, y), edge(y, z)

relation route = reach(road)
relation back_to(to, from) = reach(road, from, to)
rule trusted_by(b, a) if reach(inverse(trusts), b, a)

test "names and nesting" {
  expect route("village", "lighthouse")
  expect back_to("lighthouse", "village")
  expect trusted_by("Cara", "Ana")
}
```

- `relation route = reach(road)` gives a use a name of its own. With columns, `back_to(to, from) = …`, it can also reorder them.
- `inverse(trusts)` is a library definition given its relation, passed on as a relation. You can nest these up to eight deep.

## 3. The library: a property and its counterexamples

```floor
fact trusts("Ana", "Ben"), trusts("Ben", "Cara"), trusts("Cara", "Ben")

rule all_chains_close() if transitive(trusts)
rule missing(a, c) if transitivity_gap(trusts, a, _, c)
rule mutual(a, b) if trusts(a, b), not symmetry_gap(trusts, a, b)
rule everyone(a, b) if closure(trusts, a, b)

test "properties and their gaps" {
  expect not all_chains_close()
  expect missing("Ana", "Cara")
  expect mutual("Ben", "Cara")
  expect not mutual("Ana", "Ben")
  expect everyone("Ana", "Cara")
}
```

- Each property comes with a `_gap` relation listing what breaks it. `transitive(trusts)` says no. `transitivity_gap(trusts, a, b, c)` says who: Ana trusts Ben, Ben trusts Cara, Ana doesn't trust Cara. A gap works anywhere a relation does: in a `warn`, a `show` or a `never`.
- A property never repairs anything. Adding the missing pairs is what `closure` does.
- You declared none of these. They come from the library `unstable_relations`, which is in scope here without an import (`from unstable_relations use closure` also works, and is needed where the [environment](language.md#the-standard-library) leaves it out). The program borrows only the definitions it names, plus what those use. Your own definition of the same name (say, your own `closure`) wins, and Floor shows a hint, not an error: `'closure' is also the name of a library definition, closure(r, x, y). Here 'closure' means this program's own; rename it to use the library's.`
- `--why` through a library rule names it: `by the library's rule closure(r, x, z) if closure(r, x, y), r(y, z), used at line 6`.

The whole library:

| Kind | Definitions |
|---|---|
| Transformations | `inverse(r)`, `compose(r, s)`, `union(r, s)`, `intersection(r, s)`, `difference(r, s)`, `closure(r)`, `symmetric_closure(r)` |
| Properties, with gaps | `transitive` / `transitivity_gap`, `symmetric` / `symmetry_gap`, `antisymmetric` / `antisymmetry_gap`, `functional` / `functional_gap`, `subset(r, s)` / `subset_gap`, `equal(r, s)` |
| Relative to a domain `d` | `identity(d)`, `restrict(r, d)`, `domain_gap(r, d)`, `reflexive(r, d)` / `reflexivity_gap`, `irreflexive` / `irreflexivity_gap`, `comparable(r, d)` / `comparable_gap` (any two are related, one way or the other), `complement(r, d)`, `reflexive_closure(r, d)`, `preorder(r, d)`, `partial_order(r, d)`, `equivalence(r, d)` |
| Sets (one column) | `set_union(a, b)`, `set_intersection`, `set_difference`, `set_complement(a, d)`, `set_product(a, b)`, `set_image(r, a)`, `set_subset` / `set_subset_gap`, `set_equal`, `set_disjoint` |
| Spans of integers `s(lo, hi)` | `span_values(s)`, `span_restrict(s, c)`, `span_gap(s, c)`, `span_union(a, b)`, `span_intersection`, `span_difference`, `span_normal(s)`, `span_size(s)` |
| Worlds | `possibly(valid, holds)`, `necessarily(valid, holds)`, `satisfiable(valid)` |
| Evidence and weights | `noisy_or(cause)`, `normalize(weight)`, `normalize_by(weight)`, `weight_gap(weight)`, `no_support(weight)`, `no_support_by(weight)`; more in [`unstable_probability`](language.md#probability) |

They're ordinary Floor, in [src/lang/std/relations.ts](../src/lang/std/relations.ts). Read them to see how each is defined.

## 4. Domains: properties that depend on who exists

Reflexivity, comparability and complement depend on *which* individuals there are, so they take a domain. A domain can be an actor class:

```floor
actor Person(name) {
  pub state likes = None
  pub on like(other) { likes := Some(other) }
}
spawn @ana = Person("Ana")
spawn @ben = Person("Ben")

rule likes(a, b) if Person.likes(a, Some(b))
rule knows(a, b) if likes(a, b)
rule knows(a, a) if Person(a)

rule everyone_knows_themselves() if reflexive(knows, Person)
rule stranger(p) if Person(p), reflexivity_gap(likes, Person, p)

at "Ana likes herself" { @ana <- like(@ana) }

test "a domain is who exists" {
  expect everyone_knows_themselves()
  expect stranger(@ana) at 0
  expect not stranger(@ana) at "Ana likes herself"
  expect stranger(@ben) at "Ana likes herself"
}
```

- `reflexivity_gap(likes, Person, p)` lists each person who doesn't like themselves. At tick 0 that's both. Once Ana likes herself, it's only Ben.
- The answer is live. It is recomputed each tick from actor state, and it changes when actors are spawned. A spawned actor with no edges would make `reflexive(likes, Person)` false.
- A domain can also be a one-column relation, or a Boolean function, as in the next step.

### A test instead of a list

```floor
fact score(1, 2), score(3, 4), score(-1, 7)
fn allowed(x) is 0 <= x <= 1000000

rule kept(x, y) if restrict(score, allowed, x, y)

test "a test instead of a list" {
  expect kept(1, 2)
  expect not kept(-1, 7)
}
```

`allowed` is a function, not a table of a million rows: `restrict` only *tests* it against values it already has. A definition that would have to *list* a domain, such as `reflexive(r, allowed)`, refuses a function with an error saying so. A type such as `Number` is refused too: a type says which values are allowed, not which ones exist.

## 5. Sets, and spans of integers

One-column relations have set operations of their own, with a `set_` prefix, so `union` keeps meaning the union of two binary relations. A range of integers can be a **span**, a row `(lo, hi)` holding every integer from `lo` to `hi`:

```floor
fact villager("Ana"), villager("Ben"), villager("Cara"), sailor("Ben"), sailor("Dov")
fact open(0, 1000000), closed(3, 3), closed(5, 5)
fact asked(2), asked(3), asked(4)

rule ashore(x) if set_difference(villager, sailor, x)
rule both(x) if set_intersection(villager, sailor, x)
rule bookable(lo, hi) if span_difference(open, closed, lo, hi)
rule free(x) if span_restrict(bookable, asked, x)
rule days(n) if span_size(bookable, n)

test "sets and spans" {
  expect ashore("Ana")
  expect ashore("Cara")
  expect not ashore("Dov")
  expect both("Ben")
  expect bookable(0, 2)
  expect bookable(4, 4)
  expect bookable(6, 1000000)
  expect free(2)
  expect not free(3)
  expect days(999999)
}
```

- `span_difference` works from the ends of the spans: a million days minus two closed ones is three spans, and nothing lists the days in between. `span_restrict` tests values you already have against them, and `span_size` counts them.
- Only `span_values(s, x)` lists a span's integers, so use it on small spans.
- A Boolean function can be tested against a set, as in step 4, but it can't be listed: `set_union(even, small, x)` with two functions is refused.

## 6. From the host

```ts
const rt = Floor.run(src);
rt.query('reach(trusts, "Ana", y)');      // rows "Ben", "Cara"
rt.select("reach(trusts)", ["Ana", null]); // the same rows, by the name you'd write
rt.select("reach[trusts]", ["Ana", null]); // the same, by the instance's internal name
rt.query("reach(friends, x, y)");          // error: the program never uses reach(friends)
```

The host and the playground console can read any use the program has, by the name you'd write. They can't make a new one, because that would add rules to a running program: a read never changes the program ([decision 2](relation-roadmap.md#2-relation-naming-and-host-access)). `reach[trusts]` is the internal name; you never need to type it.

## 7. Mistakes and what they say

Each of these is a compile error with a line and column.

| You wrote | Floor says |
|---|---|
| `rule bad(a, b) if pick(r), reach(r, a, b)` | `reach(…) takes a relation as 'edge', but there is no relation 'r'. A relation is chosen when the program is written, not by a query.` |
| `reach(roads, a, b)` (typo) | `… but there is no relation 'roads'. …` |
| `reach(triple, a, b)` with a 3-column `triple` | `reach(…) uses 'edge' with 2 columns (line 2), but 'triple' has 3` |
| `reach(square, a, b)` with `fn square(x) = x * x` | `Can't run this query: 'y', 'x' are never bound. 'square' is a function: … its rows can't be listed. … (in reach(square), used on line 5)` |
| `relation route = reach` | `'reach' takes a relation, so an alias must give it: relation route = reach(edge)` |
| `fact reach("road", 1, 2)` | `'reach' is computed by its rules for each relation it is given, so it can't have facts` |
| `edge: Relation(Any, Any)`, given the 3-column `triple` | `hop(…) declares 'edge' as a relation with 2 columns, but 'triple' has 3` |
| `fn f(x: Relation) = x` | `Relation isn't the type of a value: it marks a relation's column that takes a relation, like relation reach(edge: Relation, x, y)` |
| `reflexive(r, Number)` | `… Number is a type: it says which values are allowed, not which ones there are. Pass a relation of the values you mean, or a function that tests them.` |

An error inside a definition names the use that triggered it, `(in reach(square), used on line 5)`. Inside a library definition it says so, `(in the library's closure(sq), used on line 2)`, at the line that used it, since that's the only line in your file.

## 8. A pitfall worth knowing: `_` in a comprehension

This isn't new behaviour, but relations over evidence and weights make it easy to hit:

```floor
fact cause("rain", 0.5), cause("sprinkler", 0.5)
fn product(xs) = xs.fold(1, (acc, v) => acc * v)

rule merged(p) if p = 1 - product([1 - q for cause(_, q)])
rule by_source(p) if p = 1 - product([1 - q for cause(s, q)])
rule library(p) if noisy_or(cause, p)

test "name what makes rows different" {
  expect merged(0.5)
  expect by_source(0.75)
  expect library(0.75)
}
```

A comprehension keeps one element per distinct binding of its *named* variables. With `_`, the two causes of `0.5` collapse into one, and the answer is `0.5` instead of `0.75`. Naming the source fixes it, and the library's `noisy_or(cause, p)` names it for you. This stays the rule ([decision 5](relation-roadmap.md#5-comprehensions-aggregation-and-evidence-identity)), and Floor now gives a hint at `merged`:

```text
In [1 - q for cause(_, q)], rows of 'cause' that differ only at '_' give one element, so product combines equal values once. If each row should count, name that column: cause(source, q). If each value should, say so: [1 - q for cause(_, q)].unique()
```

## The worked example

[examples/11-relations.floor](../examples/11-relations.floor) puts it together: villagers who trust each other through actor state, one `reach` used for trust and for roads, library properties in rules and a `warn`, scenes that change who trusts whom, and tests. Run its tests and its ticks:

```bash
npm run floor -- examples/11-relations.floor --test
```

```bash
npm run floor -- examples/11-relations.floor --ticks
```

## What isn't there yet

Parallel values (stage 3a) and relations as values (question 7) are research, with notes and prototypes: [Parallel values](parallel-values.md) and [Relations, functions, expressions and constraints as values](first-class.md). Searches over whole numbers are [narrowed](language.md#queries) by their conditions (stage 6). [Joint distributions](language.md#probability) are ordinary rules (stage 5b). External solvers (stage 7) are not started. The [roadmap](relation-roadmap.md#progress) says what each stage became, and its [open questions](relation-roadmap.md#open-questions) are what would unblock the next round.

## What to look for while trying it

Notes on any of these help decide the roadmap's open questions:

1. Did you mark relation parameters with `: Relation`? Did it help a reader, or was it noise?
2. Did the shadowing hint appear where you meant your own name? Would you rather the library's name were different? `total` became `comparable` for that reason ([decision 11](relation-roadmap.md#11-comparable-not-total)).
3. Did the `_` hint catch a real mistake, or warn about a merge you wanted?
4. Did you want an open-ended span, or one over real numbers ([deferred](relation-roadmap.md#12-defaults-that-now-stand))?
5. Did you want to write `let x where …` in the console or a function body ([answered no](relation-roadmap.md#12-defaults-that-now-stand), so far)?
6. Did you want to pick a relation by a value in a row, as [a function can be](language.md#functions-in-rows) ([deferred](relation-roadmap.md#12-defaults-that-now-stand))?
