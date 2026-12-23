# Effects in Floor: research and a prototype

Floor has a mutable layer (actors and their handlers) and three declarative layers (functions, rules, reactions) that don't change anything. Until now the line between them was drawn by about ten separate rules in the checker and runtime: functions are pure, rules can't use `now`, reactions can't insert, `self` only exists in handlers, and so on. Each rule had its own code and its own wording.

This note asks whether an **effect system** can replace those rules with one idea, and make the move from computing to changing state visible in the program. It covers:

- how effect systems work, and what other languages do;
- why Floor already has the semantics of effect handlers;
- the prototype: seven effects, one table of contexts, optional declarations;
- what it simplified, what it exposed, and what it costs;
- what could come next.

**Short answer.** Yes. The prototype replaces the special cases with one table and one check, gives every context the same kind of error message, catches one error earlier (`now` in a rule), relaxes one rule safely (functions may read facts if they say so), and shows each declaration's place on a ladder from *pure* to *changes*. It needs no effect polymorphism and no change to how programs run. It also found two inconsistencies and one bug, which is now fixed.

## Contents

- [How effect systems work](#how-effect-systems-work)
- [What other languages do](#what-other-languages-do)
- [Floor already handles effects](#floor-already-handles-effects)
- [The prototype](#the-prototype)
- [What it simplified](#what-it-simplified)
- [What the table exposed](#what-the-table-exposed)
- [Is it useful and usable?](#is-it-useful-and-usable)
- [Next steps](#next-steps)
- [Sources](#sources)

## How effect systems work

An **effect** is anything a piece of code does besides return a value: read a variable, write one, throw, do I/O, wait, fail, choose. An **effect system** tracks which effects each piece of code may have, the way a type system tracks which values it may produce. The textbook notation writes a computation's type as `A ! Δ`: it returns an `A` and may use the effects in `Δ`.

There are three ideas, often combined:

1. **Effect rows (or sets).** Each function's type lists its effects, such as `<console, exn>` in Koka. Calling a function adds its effects to the caller's. A pure context accepts only the empty row. This is the "tracking" part, and the part Floor's checker already did by hand.
2. **Effect handlers (algebraic effects).** An effect is a set of *operations* (`ask()`, `raise(e)`, `choose()`). Code *performs* an operation, and the nearest enclosing *handler* decides what it means. The handler gets the rest of the computation (the continuation), so it can resume it once (state, I/O), never (exceptions), several times (backtracking), or later (async). The program says *what* it wants; the handler says *how*.
3. **Capabilities.** Instead of tracking effects in types, pass the *right* to perform them: code can only do I/O if it was handed an I/O object. Effekt treats effect types as "which capabilities this code needs from its context".

Two common problems shape most designs:

- **Effect polymorphism.** `map(xs, f)` has whatever effects `f` has. Koka and Flix give `map` a type with an effect variable; Java's checked exceptions and early Swift didn't, and higher-order code suffered for it (`rethrows` was Swift's patch).
- **Function colouring.** Once effects show in types, effectful and pure functions don't mix freely (`async` is the famous case). Designs differ in how loudly they colour: a keyword, a type, a naming convention.

## What other languages do

| Language | Approach | What Floor can take |
|---|---|---|
| **Koka** | Effect rows inferred for every function (`total`, `div`, `exn`, `st<h>`, `io`), with aliases for common rows; user-defined effects with handlers | Named rows for common sets (Floor's tiers); inference, so most code needs no annotation |
| **Eff, Frank, Links** | The research languages behind algebraic effects; `A ! Δ` notation | The `!` notation for declared effects |
| **OCaml 5** | Effect handlers without effect types: performing an unhandled effect is a run-time error | Handlers and tracking are separable: Floor can have tracking without user handlers |
| **Unison** | *Abilities* in function types (`{IO, Exception}`), handled by the caller | Declared effects on signatures, read as "this needs …" |
| **Effekt** | Effects as capabilities; functions are second-class, so **no effect polymorphism is needed** | Charge effects where code is written or a function is named, not where a function value is finally called |
| **Flix** | Type and effect system with purity polymorphism (Boolean unification); first-class Datalog | Reading the effects of functions used inside logic; polymorphism is the thing to avoid if possible |
| **Roc** | Purity inference: effectful functions are inferred, and must be *named* with a trailing `!` | Make the transition visible at the definition, without types |
| **Verse** | Effect specifiers on functions: `<computes>` (pure), `<reads>`, `<writes>`, `<allocates>`, `<transacts>` (= reads + writes + allocates, and can be rolled back), `<decides>` (can fail) | The closest match: Floor's ticks are transactions, and its effects split the same way (read, write, roll back) |
| **Haskell** | Effects as types: `IO`, `ST s`, monad transformers, effect libraries (`effectful`, `polysemy`) | The idea that the type of the context says what is allowed |
| **Elm** | No effects in user code: `update` returns `Cmd` values that the runtime performs | Floor's `emit` and `<-` are already this: requests returned to the runtime |
| **Bloom, Dedalus** | Time as the effect: `<=` (now), `<+` (next tick), `<-` (delete next tick), `<~` (asynchronous) | Floor's effects are about *when* a change happens, so they line up with ticks |
| **Nim, D** | `func` vs `proc`, `pure`, effect `tags` on procedures | A cheap, keyword-level distinction is enough for many uses |
| **E, Pony** | Object references as capabilities | Already proposed for Floor in [design-next.md](design-next.md#capabilities) |

Two lessons stand out:

- **Effekt and Roc show that most of the value comes without polymorphism.** Effekt avoids effect variables by construction; Roc infers purity and marks it in names. Floor can do the same, because Floor never stores functions in relations, and functions are called in the context where they are written.
- **Verse shows the split that suits transactions.** Reads, writes and "can be rolled back" are separate effects because a transaction treats them differently. Floor's tick treats reads, writes, messages and host effects differently too, which is why its effects are not one big `io`.

## Floor already handles effects

The [tick](design.md#the-tick) never lets code change the world while it runs. Every effectful operation is a *request*, and the tick decides what it means:

| Operation | Effect | How the tick handles it |
|---|---|---|
| `p(x)`, `rel[k]`, `Class.field(a, v)`, `prev p(x)` | `reads` | Answered from the snapshot taken at the start of the tick |
| `now` | `time` | Answered with the tick number |
| `self`, `x := e` | `state` | Only inside a handler: the actor's own draft state, applied at the end of the tick |
| `insert`, `delete` | `writes` | Buffered; applied together at the end of the tick |
| `spawn` | `spawns` | Buffered; the actor exists at the end of the tick |
| `a <- m(x)` | `sends` | Queued for the next tick |
| `emit e(x)` | `emits` | Given to the host after the tick commits |
| a failed `never` | (abort) | Throws away every request of the tick: the continuation is discarded |

That is exactly the semantics of an effect handler. The tick is the handler for every effect, and `Ctx` in `interp.ts` (`db`, `now`, `self`) is the capability set each context is given. What Floor lacked was the *static* side: a single description of which context handles which effects. So the prototype adds tracking, and leaves handling as it is.

## The prototype

### Seven effects and four tiers

| Effect | Means | Comes from |
|---|---|---|
| `reads` | reads facts as of the start of the tick | atoms, `not`, comprehensions over relations, `rel[k]`, `Class.field`, `Class(x)`, calling a `! reads` function |
| `time` | reads the clock | `now`, calling a `! time` function |
| `state` | is an actor: its identity and own state | `self`, `:=` |
| `writes` | inserts or deletes facts | `insert`, `delete` |
| `spawns` | creates actors | `spawn` |
| `sends` | sends messages, delivered next tick | `<-` |
| `emits` | emits effects for the host | `emit` |

Rows are grouped into four **tiers**, the steps from computing to changing the world. A row's tier is the first that contains it:

| Tier | Effects | Where |
|---|---|---|
| pure | none | functions, initial values, facts, `show`, top-level `spawn` arguments |
| reads | `reads`, `time` | rules (`time` only in the rule itself), checks, watches, tests |
| requests | + `sends`, `emits` | `when` reactions, input from outside (console, host) |
| changes | + `state`, `writes`, `spawns` | handlers (all seven), `at` blocks (all but `state`) |

### One table, one check

`semantics/effects.ts` holds `CONTEXTS`, the effects each context allows, and infers a row for every declaration (and every handler) by walking its code. The first use of an effect its context doesn't allow is reported, in one format:

```
A 'when' reaction can't insert into 'foo': it may only read facts, read the clock, send messages and emit effects. In Floor, rules only request actions: send a message to an actor that owns this change.
Function 'bad' reads 'p', but functions are pure. Pass the data in as an argument, write a rule, or declare that it reads: fn bad(…) ! reads.
An at block can't use 'self': it may only read facts, read the clock, insert and delete facts, create actors, send messages and emit effects. 'self' and ':=' only exist inside an actor's handlers.
```

The context, the effect and the advice are separate parts, so adding a context or an effect is one row in a table, not new code in the checker.

### Declaring effects

Functions and handlers may declare their effects after their signature, with the textbook `!`:

```floor sketch
fn loans_of(who) ! reads = len([t for loan(t, who, _)])
fn due_date() ! time = now + 3

actor Desk() {
  pub on lend(title: String, who: String) ! reads, time, writes, emits { … }
}
```

- A **function** is pure unless it declares `reads` or `time` (the only effects an expression can have). A declared function can only be *used* where its effects are allowed: a rule may call `loans_of` but not `due_date`, and a pure function may call neither.
- A **handler** without a declaration may do anything, as before. With one, it may do only what it declares, and the error says what to add: `Handler 'A.f' is declared ! sends, but it inserts into 'p' (writes). Declare ! writes, sends, or take this out.` Like type annotations, declarations make checking stricter and never change meaning.
- The notation goes through the syntax layer like everything else. Every preset prints and reads it (`def lend(title, who) ! reads, writes:` in the Python-like one), and the round-trip tests cover it through `examples/06-effects.floor`.

### No effect polymorphism

An effect is charged **where code is written, or where a function is named**, never where a function value is finally called:

- `xs.map(x => len([c for parent(x, c)]))` reads where the lambda is written;
- `["Ada", "Ben"].map(kids)` reads because `kids` is named there.

So `map`, `filter` and every user function that takes a function stay pure, with no effect variables. This is Effekt's trade-off, and it is sound for Floor because function values can't be stored in relations, every function value reads the facts and clock of the code that *calls* it, and one that reads can't be kept where rules would call it (see [Function values](#function-values-read-the-callers-tick)).

### Running reading functions

A function declared `! reads` or `! time` runs with the facts and clock of the code that calls it, like every function value (below). The engine treats the relations it reads (followed through other reading functions, `EffectResult.fnReads`) as read inside an expression of every rule that names it. So:

- stratification sees them, and a rule that reads its own result through a function is rejected as a cycle;
- incremental evaluation looks again only at the arguments that a change is about. `loans_of(who)` reads `loan(_, who, _)`, so a new loan of Ana's re-derives a rule that calls it for `who = Ana` alone, also through other functions that pass `who` on. If what is read doesn't follow from an argument (the function is passed to `map`, calls itself, or gets something calculated), the whole rule runs again, and the Dataflow tab says so. Tests drive random inserts and deletes through rules that use reading functions in all these ways, and check every tick against evaluation from scratch.

### Function values read the caller's tick

A function value never keeps the facts or the clock of the tick it was made in. `Interp.call` runs it with the caller's database and clock, and keeps only the actor it was written in, so `self` still means that actor. Builtins such as `map` pass their caller's context on. So:

- a lambda kept in an actor's private state and called ticks later reads that later tick;
- a lambda sent in a message reads the receiver's tick when the receiver calls it.

Rules read actors' public state, and the engine only tracks what a rule reads *as written*. A function value inside public state could read facts behind the engine's back. So a lambda whose body reads facts or the clock (the checker marks these as it infers effects), or a function declared `! reads` or `! time`, can't be assigned to public state, alone or inside a list, record or constructor. The handler is refused with `'f' is public state, which rules can read, so it can't hold a function that reads facts or the clock. Leave out 'pub', or keep the data instead.` Pure function values can still go anywhere.

### Seeing the rows

- `npm run floor -- file.floor --effects` lists every declaration under its tier, with its effects and any declaration;
- `prog.effects.rows` gives the same to a host;
- the playground's Guide has a section on effects, and the Effects example.

```
pure: computes a value; the same inputs always give the same output
  fn feel (15)                      -
reads: observes the world as it is this tick
  rule together (81)                reads
requests: asks for something to happen later: a message, an effect
  when (99)                         reads, sends
changes: changes the world at the end of the tick
  on Character.go (35)              time, state, writes, emits
```

## What it simplified

| Rule before | Where it was | Now |
|---|---|---|
| Functions can't read relations | checker pass 3 | `fn` allows nothing unless declared |
| Functions can't use `now` or `self` | checker pass 3 | same row |
| A state field's initial value can't use `self`, `now` or a comprehension | checker pass 8 | `init` allows nothing. List comprehensions, which don't read, are now allowed |
| `:=` only in handlers | checker pass 8 | `state` is allowed only by `handler` |
| `self` only in handlers | checker pass 8 (`checkExpr`) | same |
| Reactions can't insert or delete | checker pass 8 | `writes` isn't in `when`'s row |
| Reactions can't spawn | checker pass 8 | `spawns` isn't in `when`'s row |
| Rules can't use `now` | a **run-time** error in the interpreter | `time` isn't in `rule`'s row: a compile error |
| Console input can only send and emit | checked at run time, *after* running the statements | `console` row, checked before running |
| Facts and `show` can't read relations | a run-time error while loading | `value` allows nothing |

The checker lost about 40 lines of special cases. `effects.ts` is about 400 lines, most of it the walk over expressions and the wording of messages; the rules themselves are the 11-row `CONTEXTS` table. Every existing test passes unchanged, including the two that match the old wording of these errors.

## What the table exposed

Writing every context's row in one place made three things visible.

1. **`at` blocks and console input disagree.** Both are "input from the outside world", but an `at` block may insert, delete and spawn, while the console may only send and emit (it says "facts change through actors"). The options were to make `at` blocks match the console (so "only actors change facts" holds everywhere, but scenes set with `at N { insert … }` would have to go through an actor), to let the console insert too, or to keep both. **Decision for now: keep both, and name the difference.** An `at` block is scene setup written by the program's author, so it may change facts directly; console and host input is live input from a user, so it may only ask, like a reaction. To revisit once the effect system has been used more.
2. **The clock had two spellings (fixed).** `now` in a rule now means what is proposed here. A rule could read the clock as the relation `now(t)` but not as the expression `now`, while checks and watches could use both. The effect is the same (`reads` of the clock), so `now` in a rule could simply mean a read of the `now` relation; the engine would then re-run such a rule each tick, as it already does for `now(t)`. That would remove a rule rather than explain it.
3. **A bug (fixed): a function value stored in state read an old snapshot.** A lambda made in a handler captured that handler's context (`Closure.ctx`). Stored in a state field and called in a later tick, it still read the database of the tick it was made in:

   ```floor sketch
   pub on make() { f := (y => len([x for p(x)])) }   // tick 1: p is empty
   pub on use() { emit print("{f(0)}") }              // tick 4, p has 2 rows: printed 0
   ```

   In effect terms, the closure's `reads` escaped the context that handled it. The fix follows the effect view: a function value's reads are handled by whoever calls it, and one that reads can't be kept in public state, where rules would call it untracked ([above](#function-values-read-the-callers-tick)). It now prints 2.

## Is it useful and usable?

**Useful.**

- It turns a list of rules into one table a learner can read, and every error names the context, the effect and the fix in the same words.
- It catches `now` in a rule at compile time, checks console input before running it, and allows list comprehensions in initial values: three small improvements that fell out of the uniform model rather than being written one by one.
- It relaxes "functions are pure" safely. A query used in several places can be a function (`loans_of(who)`) instead of a rule with an extra column, and the program still says, at the definition, that it reads.
- The tiers make the paradigm boundaries visible: `--effects` shows where a program computes, where it observes, where it asks and where it changes.

**Usable.**

- Nothing has to be written: rows are inferred, declarations are optional, and every program that ran before runs the same.
- Seven effect names are more to learn than "functions are pure", but the four tiers are the part most people need, and they match the paradigm colours learners already see.
- `!` declarations on handlers read like documentation that the checker keeps honest.

**Costs and limits.**

- "Why" explanations don't look inside reading functions: they show the rule's own facts and the function's result as a computed value.
- Effects are charged lexically, so a higher-order function that is only *passed* a reading function stays pure. That is the point, but it means effects can't be abstracted over: there's no way to write "a function that reads if its argument does". Floor hasn't needed one yet.

## Next steps

Smallest first. Each step is independent.

1. ~~Let `now` in a rule mean `now(t)`~~: **done**. (Whether `at` blocks may write facts is decided for now: they may. Revisit after more use.)
2. ~~Key reads through function arguments~~: **done**, see [above](#running-reading-functions).
3. **Effects in interfaces.** `interface Account { deposit(amount) ! state }` would let a send to *any* account be checked against what accounts may do, as handler parameter types already come from interfaces.
4. ~~Declared host effects~~: **done**, with [the runtime declaring them](language.md#what-a-runtime-offers) and not the program ([decision 17](relation-roadmap.md#17-the-runtime-says-which-effects-there-are)). What was proposed: any `emit name(...)` was accepted. Declaring them (`effect print(msg: String)`, like Unison's abilities or a Roc platform) would let the checker catch typos and wrong arguments, and let tests and hosts *handle* them: `expect emitted print(_) at 5`, or a host that replaces `print` in a test. Tests read them as [events](language.md#events). A test that *answers* an effect in place of the host is not done.
5. **Handlers inside programs, for choice.** [design.md](design.md#open-questions-and-next-steps) lists "find *a* plan" as an open question. A `choose` effect with a handler that backtracks (or one that collects every choice) is the classic algebraic-effects answer, and would fit inside a test or a planning query without touching the tick.

Full user-defined effects with handlers everywhere (Koka's model) are not recommended yet: the tick already handles everything a program does, and the gains above come from naming and checking effects, not from letting programs reinterpret them.

## Sources

- Daan Leijen, [Koka: Programming with Row-polymorphic Effect Types](https://arxiv.org/abs/1406.2061) (2014), and the [Koka book](https://koka-lang.github.io/koka/doc/book.html).
- Andrej Bauer and Matija Pretnar, [Programming with Algebraic Effects and Handlers](https://arxiv.org/abs/1203.1539) (2012), the source of the `A ! Δ` notation.
- Brachthäuser, Schuster and Ostermann, [Effects as Capabilities: Effect Handlers and Lightweight Effect Polymorphism](https://se.cs.uni-tuebingen.de/publications/brachthaeuser20effekt/) (OOPSLA 2020), on Effekt.
- [Flix: effect system](https://doc.flix.dev/effect-system.html), and Madsen and van de Pol, [Polymorphic Types and Effects with Boolean Unification](https://users-cs.au.dk/magnusm/papers/oopsla20/paper_b.pdf) (OOPSLA 2020).
- [Roc: functions and purity inference](https://roc-lang.org/docs/main/langref/functions/).
- [The Verse book: effects](https://verselang.github.io/book/13_effects).
- [Unison: abilities and ability handlers](https://www.unison-lang.org/docs/fundamentals/abilities/).
- KC Sivaramakrishnan et al., [Retrofitting Effect Handlers onto OCaml](https://arxiv.org/abs/2104.00250) (PLDI 2021).
- Peter Alvaro et al., [Dedalus: Datalog in Time and Space](https://www2.eecs.berkeley.edu/Pubs/TechRpts/2009/EECS-2009-173.html) (2009), and the [Bloom language](http://bloom-lang.net/).
