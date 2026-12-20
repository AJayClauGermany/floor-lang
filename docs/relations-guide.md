# Trying relations that take relations

A hands-on walkthrough of what [PR 13](https://github.com/AJayClauGermany/floor-lang/pull/13) adds to Floor. Each step is a program you can paste into the playground or save as a `.floor` file and run. Every program here is run by `npm test` ([guide tests](../tests/guide.test.ts)), so they work as written.

The reference is [Relations that take relations](language.md#relations-that-take-relations) in the language guide. The reasoning and measurements are in the [relation roadmap](relation-roadmap.md#progress). This page shows how it feels to use.

## What changed, in one paragraph

A rule can now take a **relation** as one of its columns, not only values. You write a definition like "reachable through some `edge`" once and use it for `trusts`, `road`, an actor's field, or anything else with two columns. Floor makes a separate, ordinary relation for each use before the program runs, so they behave exactly like rules you'd write out by hand: same answers, same explanations, same incremental updates. On top of that, Floor now ships a **library** of 32 such definitions (inverse, closure, transitive, reflexive, …), written in Floor. You can use them without importing anything.

Nothing else changed. Programs that ran before mean the same thing.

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

relation reach(edge, x, y) if edge(x, y)
relation reach(edge, x, z) if reach(edge, x, y), edge(y, z)

rule trusted(a, b) if reach(trusts, a, b)
rule connected(a, b) if reach(road, a, b)

test "one definition, two relations" {
  expect trusted("Ana", "Cara")
  expect connected("village", "lighthouse")
  expect not trusted("village", "harbour")
}
```

What to notice:

- **Nothing marks `edge` as a relation.** Floor sees that the body uses `edge(x, y)` as a relation, and that no rule uses it as a value. (Whether it should be marked is [question 1](relation-roadmap.md#open-questions-for-later-review).)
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

relation reach(edge, x, y) if edge(x, y)
relation reach(edge, x, z) if reach(edge, x, y), edge(y, z)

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

- Each property comes with a `_gap` relation listing what breaks it. `transitive(trusts)` says no. `transitivity_gap(trusts, a, b, c)` says who: Ana trusts Ben, Ben trusts Cara, Ana doesn't trust Cara. A gap works anywhere a relation does: in a `warn`, a `watch` or a `never`.
- A property never repairs anything. Adding the missing pairs is what `closure` does.
- You declared none of these. The program borrows only the definitions it names, plus what those use. Your own definition of the same name (say, your own `closure`) wins.

The whole library:

| Kind | Definitions |
|---|---|
| Transformations | `inverse(r)`, `compose(r, s)`, `union(r, s)`, `intersection(r, s)`, `difference(r, s)`, `closure(r)`, `symmetric_closure(r)` |
| Properties, with gaps | `transitive` / `transitivity_gap`, `symmetric` / `symmetry_gap`, `antisymmetric` / `antisymmetry_gap`, `functional` / `functional_gap`, `subset(r, s)` / `subset_gap`, `equal(r, s)` |
| Relative to a domain `d` | `identity(d)`, `restrict(r, d)`, `domain_gap(r, d)`, `reflexive(r, d)` / `reflexivity_gap`, `irreflexive` / `irreflexivity_gap`, `total(r, d)` / `totality_gap`, `complement(r, d)`, `reflexive_closure(r, d)`, `preorder(r, d)`, `partial_order(r, d)`, `equivalence(r, d)` |

They're ordinary Floor, in [src/lang/library.ts](../src/lang/library.ts). Read them to see how each is defined.

## 4. Domains: properties that depend on who exists

Reflexivity, totality and complement depend on *which* individuals there are, so they take a domain. A domain can be an actor class:

```floor
actor Person(name) {
  state likes = None
  on like(other) => { likes: Some(other) }
}
spawn @ana = Person("Ana")
spawn @ben = Person("Ben")

relation likes(a, b) if Person.likes(a, Some(b))
relation knows(a, b) if likes(a, b)
relation knows(a, a) if Person(a)

rule everyone_knows_themselves() if reflexive(knows, Person)
rule stranger(p) if Person(p), reflexivity_gap(likes, Person, p)

scene "Ana likes herself" { @ana <- like(@ana) }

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
relation allowed(x) => x >= 0 and x <= 1000000

rule kept(x, y) if restrict(score, allowed, x, y)

test "a test instead of a list" {
  expect kept(1, 2)
  expect not kept(-1, 7)
}
```

`allowed` is a function, not a table of a million rows: `restrict` only *tests* it against values it already has. A definition that would have to *list* a domain, such as `reflexive(r, allowed)`, refuses a function with an error saying so. A type such as `Number` is refused too: a type says which values are allowed, not which ones exist.

## 5. From the host

```ts
const rt = Floor.run(src);
rt.query('reach(trusts, "Ana", y)');      // rows "Ben", "Cara"
rt.select("reach[trusts]", ["Ana", null]); // the same, by the instance's internal name
rt.query("reach(friends, x, y)");          // error: the program never uses reach(friends)
```

The host and the playground console can read any use the program has. They can't make a new one, because that would add rules to a running program. `reach[trusts]` is the internal name. People never need to type it except in `select` ([question 2](relation-roadmap.md#open-questions-for-later-review)).

## 6. Mistakes and what they say

Each of these is a compile error with a line and column.

| You wrote | Floor says |
|---|---|
| `rule bad(a, b) if pick(r), reach(r, a, b)` | `reach(…) takes a relation as 'edge', but there is no relation 'r'. A relation is chosen when the program is written, not by a query.` |
| `reach(roads, a, b)` (typo) | `… but there is no relation 'roads'. …` |
| `reach(triple, a, b)` with a 3-column `triple` | `reach(…) uses 'edge' with 2 columns (line 2), but 'triple' has 3` |
| `reach(square, a, b)` with `fn square(x) = x * x` | `Can't run this query: 'y', 'x' are never bound. 'square' is a function: … its rows can't be listed. … (in reach(square), used on line 5)` |
| `relation route = reach` | `'reach' takes a relation, so an alias must give it: relation route = reach(edge)` |
| `fact reach("road", 1, 2)` | `'reach' is computed by its rules for each relation it is given, so it can't have facts` |
| `reflexive(r, Number)` | `… Number is a type: it says which values are allowed, not which ones there are. Pass a relation of the values you mean, or a function that tests them.` |

An error inside a definition names the use that triggered it, `(in reach(square), used on line 5)`. A library definition's rules report the line that used them, since that's the only line in your file.

## 7. A pitfall worth knowing: `_` in a comprehension

This isn't new behaviour, but relations over evidence and weights make it easy to hit:

```floor
fact cause("rain", 0.5), cause("sprinkler", 0.5)
fn product(xs) = xs.fold(1, (acc, v) => acc * v)

rule merged(p) if p = 1 - product([1 - q for cause(_, q)])
rule by_source(p) if p = 1 - product([1 - q for cause(s, q)])

test "name what makes rows different" {
  expect merged(0.5)
  expect by_source(0.75)
}
```

A comprehension keeps one element per distinct binding of its *named* variables. With `_`, the two causes of `0.5` collapse into one, and the answer is `0.5` instead of `0.75`. Naming the source fixes it. Whether Floor should count rows instead is [question 5](relation-roadmap.md#open-questions-for-later-review).

## The worked example

[examples/11-relations.floor](../examples/11-relations.floor) puts it together: villagers who trust each other through actor state, one `reach` used for trust and for roads, library properties in rules and a `warn`, scenes that change who trusts whom, and tests. Run its tests and its ticks:

```bash
npm run floor -- examples/11-relations.floor --test
```

```bash
npm run floor -- examples/11-relations.floor --ticks
```

## What isn't there yet

Hypothetical worlds, evidence and Bayesian updates (roadmap stages 4 to 5b) have baseline tests, but no new syntax yet. Constraint propagation and a solver (stages 6 and 7) are not started. Parallel values (stage 3a) is waiting on a notation decision. All of these are parked until the [open questions](relation-roadmap.md#open-questions-for-later-review) are settled.

## What to look for while trying it

These map to the open questions in the roadmap. Notes on any of them help decide them:

1. Reading `relation reach(edge, x, y) if edge(x, y)`, could you tell `edge` is a relation? Would a marker help or get in the way?
2. Does `reach(trusts)` read well in the State and Why tabs? Did you need the internal `reach[trusts]` name anywhere?
3. Did a library name ever clash with something you wanted to call your own? Was it surprising that the library was just there?
4. Did you reach for a set operation on one-column relations (`union` of two domains) and find it missing?
5. Did the `_` behaviour above catch you out?
6. For parallel values (stage 3a): what would you want to write?
7. Did you want to store a relation in a fact, return one, or choose one at run time?
