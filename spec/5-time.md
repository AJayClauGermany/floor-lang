# Time and actors

Time goes in ticks: 0, 1, 2 and so on. Within a tick everything sees the same state, and all changes are made together at its end.

## One tick

Tick 0 is the start: the program's facts, its `spawn`s, and what follows from them. Each later tick does this:

1. The `at` blocks for this tick run, in source order.
2. Messages are delivered: first those sent in the last tick, in the order they were sent, then the host's, then those of the `at` blocks.
3. All changes are made together, and the rules are worked out again.
4. `never` and `warn` look at the result. If a `never` has an answer, all changes are taken back.
5. If not, `when` blocks run for what has just become true.
6. The effects go to the host.

- **[tick.order]** This is the order of messages, of effects and of messages sent, wherever it can be seen. Messages sent and effects asked for by one block or handler are in the order it did so. `when` blocks go in source order, and one with several answers through them [in order](2-values.md#order).
- **[tick.snapshot]** *(candidate)* `at` blocks and handlers read facts and other actors' public state as they were at the end of the last tick.
- **[tick.own]** *(candidate)* A handler sees its own actor's state and tables with all changes so far, by this message and those before it. By their full name, `Class.field(self, v)`, it sees them as others do.
- **[tick.together]** Inserts and deletes take effect in the order they were made: first those of the `at` blocks, then those of each message. A delete with `_` removes every row that fits.
- **[tick.send]** *(candidate)* A message sent by a handler or a `when` block arrives in the next tick, and one sent by an `at` block in the same tick, if the actor [is there already](#actors).
- **[tick.end]** A run is over when no message is on its way and no `at` block, and no input of the host, is still to come. Until then, ticks in which nothing happens count too.

## Actors

- **[actor.spawn]** *(candidate)* `spawn @ana is Person("Ana")` makes an actor at tick 0. Its parameters have those values, and each `state` field starts as its expression says, which can use the parameters and not the other fields.
- **[actor.spawn.handler]** `let x is spawn Person("Ana")` in a handler or `at` block makes one at the end of the tick. A handler can send it a message at once, which arrives as any other.
- **[actor.spawn.at]** A message that an `at` block sends to an actor it has just made arrives in the next tick, when the actor is there.
- **[actor.spawn.name]** Such an actor is called by its class in small letters and a number, `@person1`. All classes share one count, and a name that is taken is passed over. So those of one class are [in the order](2-values.md#order) they were made in.
- **[actor.assign]** *(candidate)* `field := e` changes the actor's own state. Assignments are made one after the other, and each sees those before it.
- **[actor.public]** *(candidate)* `Class(x)` holds for each actor of a class, and also `Interface(x)` for one that implements it. `Class.field(x, v)` holds if `v` is a parameter or `state` field of `x` marked `pub`.
- **[actor.private]** *(candidate)* What isn't `pub` can't be read from outside the actor. A program that tries is refused, and so is one that reads or changes an actor's field as `@ana.mood`.
- **[actor.table]** `relation r(a, b)` in an actor is a table of its own. Inside, `r(a, b)` is its own rows. Outside it is `Class.r(x, a, b)`, if it is `pub`, with whose row it is in front. Each actor has its own rows, for each key too.
- **[actor.write]** *(candidate)* A handler can insert into and delete from its actor's own tables only. The world's relations are changed by `at` blocks. A program where a handler changes one, or where a rule adds to an actor's table, is refused.
- **[actor.interface]** `interface I { m(a) }` lists messages. A program where a class says it implements `I` and doesn't handle one of them, with that many arguments, is refused.

## Messages

- **[message.handle]** *(candidate)* `target <- m(args)` sends a message, and the handler `on m(params) { … }` of the target runs with those values.
- **[message.target]** The target can be an actor, a list of them, or an `Option`: `Some(x)` sends to `x`, and `None` to nobody.
- **[message.clauses]** *(candidate)* Several handlers for one message are clauses: the first whose patterns fit and whose guard is true runs. If there is none, the message fails.
- **[message.sender]** `sender` is `Some(x)` if the actor `x` sent the message, and `None` if it came from an `at` block, a `when` block or the host.
- **[message.private]** A handler without `pub` takes messages only from the actor itself. From anyone else, they are refused. The messages of an interface the class implements are public.
- **[message.types]** If a parameter has a type and the value isn't of it, all the way in, the message is refused. The types are [Number, String, Bool, lists, records, `Option`, `Result`, the program's own types, and classes and interfaces](../docs/language.md#annotations).
- **[message.lost]** *(candidate)* A message to an actor that doesn't exist, or that its class doesn't handle, does nothing.

A message is *handled*, *failed*, *refused*, *not understood* or sent to *no such actor*. Only one that is handled changes anything.

## Statements

- **[stmt.for]** `for q { … }` runs its block for each answer to `q`, in the order of [a list from that query](4-relations.md#lists-from-queries).
- **[stmt.branch]** *(candidate)* `if` and `match` run one of their blocks. An `if` without `else` can run none. A `match` where no arm fits is an error.
- **[stmt.when]** A `when` block can read facts and the clock, send and emit. One that inserts, deletes, assigns or makes an actor is refused.
- **[stmt.effects]** A handler can say what it does, `on m() ! sends, emits { … }`, and is refused if it does anything else.

## Checks

- **[check.never]** *(candidate)* If `never "…" if q` has an answer, the tick is rejected.
- **[check.start]** At tick 0 there is nothing to go back to. A `never` that has an answer there is reported, and the run goes on.
- **[check.warn]** *(candidate)* `warn "…" if q` only reports, once for each answer.
- **[check.warn.rejected]** In a rejected tick, `warn` is about the state that it goes back to. Nothing is said about the one that was rejected.
- **[check.message]** *(candidate)* The message of a check is worked out for each answer: `"{who} is out"`.
- **[check.rejected]** *(candidate)* In a rejected tick nothing changes: facts, state, tables and actors are as they were, no effect goes out, and no message that would have been sent is. Time goes on, and the messages that arrived are used up.

## Reactions

- **[when.edge]** *(candidate)* `when q { … }` runs its block for each answer to `q` that is there now and wasn't at the end of the last tick. At tick 0 that is every answer.
- **[when.rejected]** *(candidate)* No `when` runs in a rejected tick.
- **[when.rejected.clock]** *(open)* Whether an answer that became true in a rejected tick through the clock alone counts as new in the next one. In JavaScript it doesn't.

## Input

- **[at.number]** `at 3 { … }` runs in tick 3. There can be several for one tick. The number is 1 or more.
- **[at.name]** `at "Dawn" { … }` blocks run one in each tick, from tick 1, in source order. A name isn't empty, has no `{…}` in it and is used once, and a program has either names or numbers.
- **[at.host]** A host can send messages, which arrive in the next tick.

## Effects and what is shown

- **[effect.emit]** *(candidate)* `emit name(args)` asks the host for something. It goes out when the tick is accepted.
- **[effect.offered]** A runtime can say which effects there are, and refuse a program that asks for another. See [the reference](../docs/language.md#what-a-runtime-offers).
- **[show.query]** `show q` is the answers to `q` at each tick, with a column for each name in the order they are written. Names that start with `_` have none, but there is still a row for each answer, so two rows can be equal.
- **[show.value]** `show e` is the value of `e`, at each tick if it reads facts or the clock.

## When something fails

- **[fail.handler]** *(candidate)* If a calculation in a handler fails, everything that message did is taken back, and the rest of the tick goes on. The same goes for an `at` block.
- **[fail.rule]** *(candidate)* If it is in a rule, or in the query of a `never`, the tick is rejected.
- **[fail.start]** If a rule fails at tick 0, or because time goes on and nothing else, the program stops there.
- **[fail.report]** In a `warn`, a `when` or a `show`, it is reported and the tick stands. The other checks, reactions and shows aren't affected.

## Events

- **[event.received]** `received(who, m(args))` holds in the tick in which `who` handled that message.
- **[event.test]** `emitted(name(args))` and `rejected(message)` hold in the tick of an effect and of a rejection, for tests only.

## Before it runs

- **[refuse.before]** *(candidate)* A program with an error that a rule here calls one is refused before tick 0, with the line of the error. Nothing of it runs.
- **[refuse.types]** *(open)* Which other programs are refused. A runtime may refuse one that is certain to fail where it runs, such as `1 < "a"`, and may leave it until then. JavaScript finds these by working out types.
- **[refuse.annotations]** A program can be refused because what is given to a place with a type isn't known to fit it.
