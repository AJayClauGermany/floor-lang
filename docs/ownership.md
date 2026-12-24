# Who owns what

**Status:** [the first two steps](#steps) are in Floor: tables in actors, which see their own changes at once, and a world that no actor changes. [The reference](language.md#who-may-change-what) says how it works. This page says why, and what could come next.

**The principle:** the world is a set of facts that hardly changes. Inside it are actors, and each may change what is its own however it likes. Everything outside it is fixed, unless it asks with a message. So you can tell how far a change can reach by looking at where it is written.

Floor always had this for `state`. Only a bakery changes `Bakery.open`, and everyone else reads it. Tables were the exception: every `relation` belonged to the world, and any handler could write any of them. What was missing was not a rule about who may write, but **a place for a table to belong**.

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

This replaced *actor-only checking*, which a named `at` block turned on for the whole program and a numbered one didn't. There is one rule for every program now.

## Did it fit?

26 of the programs in the examples, exercises, experiments and docs had a handler that wrote facts. Before anything was built, a script moved each table into the actor that writes it, and both versions were run. **All 26 gave the same facts, effects and test results at every tick.** No table was written by two kinds of actor. A rule about who may write would have left some of them behind:

| Rule for every program | Programs that can't follow it as they are | Once their tables are moved |
|---|---|---|
| A handler writes only rows that start with `self` | 13 of 26 | |
| A relation is written by one actor class | 0 of 26 | |
| **A table belongs to an actor** | 26 of 26 | 0 of 26 |

So every one of them was rewritten, mechanically. What changed for a reader:

| Before | Now |
|---|---|
| `insert went(self, place, now)` | `insert went(place, now)` |
| `insert reading(name, c)`, where the name says whose | `insert reading(c)` |
| `rule line(i, c) if in_cart(i, q), …` | `rule line(i, c) if Shopper.in_cart(_, i, q), …` |
| `loan[title]`, outside the desk | `Desk.loan[@desk, title]` |

Inside gets shorter and outside gets longer. An alias can give it a short name again, `relation in_cart is Shopper.in_cart`, or a rule that leaves out whose it is: `rule in_cart(i, q) if Shopper.in_cart(_, i, q)`.

The engine, rules and explanations needed no change: a table in an actor is an ordinary relation with its owner as the first column. **One law got simpler.** Messages to different actors can now arrive in any order, always, because two actors never write the same thing.

## A part of an actor

A product in a bakery can be two things.

| | A row in the bakery's table | An actor of its own |
|---|---|---|
| Changed by | The bakery, directly | The product. The bakery sends it a message |
| An order is answered | In the same tick | A tick later |
| When | It only holds something: a price, how many are left | It does something by itself: goes stale, reorders |

Both can be written with a table in an actor, and most things are rows. The five examples have no parts that act.

**What is missing for the second** is that a part is hidden. A bakery can `spawn` its products, but whoever finds one in a rule can send to it too, and empty the shelf. An actor written inside another would close that:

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

## An actor sees its own changes

A handler used to read tables as they were when the tick began, so two orders for the last loaf in one tick both saw it, and [the second replaced the first](exercism.md#8-two-messages-in-one-tick-can-both-pass-a-check). State never had this problem: each message sees what the last one left. It can, because only its owner writes it.

A table has one owner too now, so [it works the same way](language.md#who-may-change-what). `product["bread"]`, by the actor's own name for it, is what is left after the order before. `Bakery.product(b, …)`, as everyone else names it, is the table as it was when the tick began. That is also what rules and functions see, because they name it in full.

- **What went:** a warning about two messages that pass one check, and the advice to keep a list in state instead of a table.
- **What changed:** of the 200 programs in the examples, experiments and docs, one gave another history: the one written to show the second message winning.
- **What to look out for:** a check behind a function reads what everyone sees. The library example did that, `if available(title)`, and would have lent one book to two readers in one tick. The check is in the handler now.

## Steps

1. ✓ **Tables in actors**, with the rule that no actor changes the world.
2. ✓ **An actor sees its own changes to its tables** within the tick, as it does with state.
3. **Actors in actors.** Wait for an example with parts that act. (M)

**Open:** whether an actor's own facts can be given where the table is declared (`fact product("bread", 3, 5)` inside `Bakery`, for every bakery). Today's examples can use the outside form.
