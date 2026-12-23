# Who owns what

**Status: a proposal, with an experiment.** Nothing here is in Floor yet. It is [question 2.2](questions.md#2-one-notation-one-owner).

**The principle:** the world is a set of facts that hardly changes. Inside it are actors, and each may change what is its own however it likes. Everything outside it is fixed, unless it asks with a message. So you can tell how far a change can reach by looking at where it is written.

Floor has this for `state` already. Only a bakery changes `Bakery.open`, and everyone else reads it. Tables are the exception: every `relation` belongs to the world, and any handler may write any of them. So the proposal is not a rule about who may write, but **a place for a table to belong**.

## Three levels

| Level | Holds | Who changes it |
|---|---|---|
| **The world** | Facts and relations at the top of a file | The author, with facts and `at` blocks. No actor |
| **An actor** | Its `state`, and its own tables | That actor, in its handlers |
| **A part** of an actor | The same again, one level in | That part. The actor around it asks |

Reading goes the other way. Rules see everything that is public, at every level, and put it together.

## A table in an actor

```floor sketch
fact opening_hour(8)                              // the world's: no actor changes it

actor Bakery() {
  pub relation product(name key, price, left)     // this bakery's
  pub on bake(name, price, n) { insert product(name, price, n) }
  pub on order(name, qty) {
    for product(name, price, left), left >= qty { insert product(name, price, left - qty) }
  }
}
spawn @corner is Bakery()
spawn @mill is Bakery()

rule in_town(name, sum([n for Bakery.product(b, name, _, n)])) if Bakery.product(_, name, _, _)
```

- **It is written and read like state.** Inside, `product(…)` is the actor's own. Outside it is `Bakery.product(b, …)`, with whose it is in front, as in `Bakery.open(b, x)`. Without `pub` it can't be read from outside.
- **Each bakery has its own.** Both can sell bread. Nobody has to remember a `bakery` column, or put it in the key.
- **A handler can only write its own.** `insert Bakery.product(@mill, …)` in another actor is an error that says to send a message.
- **The author can set up any of them**, with `fact Bakery.product(@mill, "cake", 9, 2)` or in an `at` block.

This replaces [actor-only checking](language.md#actor-only-checking). There is one rule for every program, whatever an `at` block is called.

## Does it fit?

[experiments/owned.ts](../experiments/owned.ts) lowers the notation to an ordinary relation with the owner as its first column. The engine, rules and explanations needed no change.

In the examples, exercises, experiments and docs, 26 programs have a handler that writes facts. A script moved each table into the actor that writes it, and ran both versions. **All 26 give the same facts, effects and test results at every tick.** No table is written by two kinds of actor.

| Rule for every program | Programs that can't follow it as they are | Once their tables are moved |
|---|---|---|
| A handler writes only rows that start with `self` | 13 of 26 | |
| A relation is written by one actor class | 0 of 26 | |
| **A table belongs to an actor** | 26 of 26 | 0 of 26 |

So every one of them has to be rewritten, mechanically. What changes for a reader:

| Today | With its own table |
|---|---|
| `insert went(self, place, now)` | `insert went(place, now)` |
| `insert reading(name, c)`, where the name says whose | `insert reading(c)` |
| `rule line(i, c) if in_cart(i, q), …` | `rule line(i, c) if Shopper.in_cart(_, i, q), …` |
| `loan[title]`, outside the desk | `Desk.loan[@desk, title]` |

Inside gets shorter and outside gets longer. A rule can give it a short name again: `rule in_cart(i, q) if Shopper.in_cart(_, i, q)`.

## A part of an actor

A product in a bakery can be two things.

| | A row in the bakery's table | An actor of its own |
|---|---|---|
| Changed by | The bakery, directly | The product. The bakery sends it a message |
| An order is answered | In the same tick | A tick later |
| When | It only holds something: a price, how many are left | It does something by itself: goes stale, reorders |

Both can be written with a table in an actor, and most things are rows. The five examples have no parts that act.

**What is missing for the second** is that a part is hidden. A bakery can `spawn` its products, but whoever finds one in a rule can send to it too: [a test](../tests/owned.test.ts) empties the shelf that way. An actor written inside another would close that:

```floor sketch
actor Bakery() {
  actor Product(name) {                 // only a Bakery can make one, and send to it
    pub state left is 0
    pub on take(n) { left := left - n }
  }
  pub on order(name, qty) { for Product.name(p, name) { p <- take(qty) } }
}
```

**Should a bakery be able to change a product's `left` directly?** It is within its purview. But then two actors can write one value in the same tick, and what it ends up as depends on who went first. State can't have that today, because it has one writer. So: rows directly, parts by message. An owner still has the last word, because it decides which parts there are.

## What it makes possible

**Two orders in one tick.** A handler reads tables as they were when the tick began, so two orders for the last loaf both see it, and [the second replaces the first](exercism.md#8-two-messages-in-one-tick-can-both-pass-a-check). State doesn't have this problem, because only its owner writes it. A table with one owner could work the same way: each message sees what the last one left. Then the warning about it, and the advice to keep a list in state, could go.

## Steps

1. **Tables in actors**, with the rule that no actor changes the world. Rewrite the programs, and drop actor-only checking. (M)
2. **An actor sees its own changes to its tables** within the tick, as it does with state. (M)
3. **Actors in actors.** Wait for an example with parts that act. (M)

**Open:** whether an actor's own facts can be given where the table is declared (`fact product("bread", 3, 5)` inside `Bakery`, for every bakery). Today's examples can use the outside form.
