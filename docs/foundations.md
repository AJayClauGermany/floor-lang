# Floor's foundations: the theory under each paradigm

[design-next.md](design-next.md) asked what Floor could *add*, and [effects.md](effects.md) what an effect system would do for it. This note goes one level down. It asks which formal theory each of Floor's four paradigms rests on, how much of that theory Floor already has, and which of its ideas would give the language a firmer base:

- **Functional**: the lambda calculus and its type theories.
- **Logic**: first-order logic, its Datalog fragment, and higher-order logics.
- **Reactive**: synchronous languages, functional reactive programming, temporal logic, and effects.
- **Objects**: message passing in the Smalltalk sense, the actor model, the π-calculus, Erlang/OTP, object capabilities, and the theory of distributed systems.

As in design-next.md, each proposal says where the idea comes from, how it fits Floor's model (immutable facts that change between ticks), what it would cost, and what it would do for learners. Code uses Floor's default syntax; new notation would go through the syntax layer like everything else.

**Progress.** Items 1–6, 9, 16 and the first half of 15 of the [suggested order](#suggested-order) are done. Hypothetical queries came with [`given`](language.md#questions). Items 7, 8 and 10 to 14 need a yes first, and are listed with the other [open questions](questions.md#later). The first five:

- **Runaway recursion** (`semantics/interp.ts`). A function that recurses until the host's stack runs out now fails with "Recursion too deep in f", at the outermost call, so the rule's tick rolls back or the handler fails, and the program carries on. The depth counter, which went negative after its limit tripped, unwinds correctly. A call in tail position has since become free, and a budget of calls stops a loop that never ends. Other calls still nest on the host's stack, which in Node holds about 850 of a simple function, below the 3,000 limit.
- **Laws** (`tests/laws.test.ts`). Each law in [Part 5](#part-5-laws) has its own test group. Message-order independence is checked on every example by reordering each tick's messages to different actors (a `deliveryOrder` runtime option for tests), with two tests showing the exceptions: an insert and a delete of the same fact, and two upserts of one key.
- **Past-time operators** (`semantics/temporal.ts`, described in [language.md](language.md#queries) and [design.md](design.md#the-reactive-core)). `once rel(...)` works in every syntax preset, in rules, checks, reactions, comprehensions, tests and the console. It is a hidden relation computed by two rules over `prev`. `historically` and `since` were built too, and [cut](core.md#what-floor-has-too-much-of): the same two rules written out are as short, and need no word. 1,000 random programs that use them match evaluation from scratch at every tick, and the story example remembers a grudge with `once`. `within N` is not done: it needs a counter per row, and `once` with a tick column covers most of its uses.
- **First-order queries** (`semantics/formulas.ts`, described in [language.md](language.md#queries)). `and`, `or` and `not` combine relations in any query, and `forall q { r }` says "every". `or` at the top of a rule body splits the rule, so recursion through it works; elsewhere, and for `forall` and `not (…)`, the formula becomes a comprehension under `empty` or `in`, which the engine already stratifies and maintains incrementally. No `exists` keyword was needed: a query's variables are already existential, and `not (a and b)` is `not exists`. Explanations print each formula as written, and "why not" names a counterexample to a `forall`.
- **Handler clauses and `sender`** (`semantics/clauses.ts`, described in [language.md](language.md#objects)). Several `on go(...)` handlers are clauses with patterns and guards, tried in order, merged by the checker into one handler with a `match`; the type checker warns about messages no clause handles, and such a message fails with an error, as in Erlang. `sender` is `Some(@actor)` or `None`, and `sender <- reply()` sends to it. The objects example now replies to a transfer with a receipt.

**Notes for later.** Limits of items 1–5, and what they leave open:

- **Recursion depth.** A loop written with tail calls has no limit but the budget of calls. In Node a simple function that isn't one runs out of stack at about 850 nested calls, below the interpreter's 3,000 limit. It fails cleanly, but deep recursion (a long list walked by hand) needs an interpreter that uses less stack per call, or a trampoline for tail calls.
- **`within N`** (3.1) is not done: it needs a counter per row. `once` with a tick column covers most uses.
- **`forall` is a query item**, not an expression: it can't follow `if` in a handler (use `for`, or a comprehension), and `not (forall …)` doesn't parse. Write the counterexample instead: `not (forall q { r })` is `q, not r` under `not (…)`.
- **A rule split at its `or`** is two rules inside the engine. Explanations and effects show one rule, but "why not" lists each side's miss separately (deliberately).
- **`sender`'s type** is an `Option` of an actor of unknown class, so the type checker can't check a reply against the receiver's handlers. Inferring which classes send each message would fix that.
- **Merged clauses** take each parameter's name from the first clause that names it, and allow one type per position.
- **Next in the suggested order** is item 6, event relations and the message log as facts, which item 12 (catch-all handlers) also needs.

**Short answer.** Floor already sits on recognisable foundations: a call-by-value lambda calculus with data types, stratified Datalog (a fragment of first-order logic with fixed points), the synchronous hypothesis of Esterel and Lustre, and Agha's actor model, run in lockstep. Most of what is worth bringing in strengthens what is there rather than adding a fifth thing:

1. **Past-time temporal logic** (`once`, `historically`, `since`): rules over history, compiled to `prev`. Small, and already expressible by hand.
2. **Full first-order queries** (`or`, `forall`, `exists`): desugared to rules and `not` by the Lloyd–Topor transformation. Small to medium.
3. **Messages and failures as facts**: a log of messages, effects and handler failures that rules, reactions and tests can query. This is where Erlang's links and supervisors fit: a supervisor is a rule over failure facts.
4. **Erlang-style handler clauses** (patterns and guards on handler parameters) and **`sender`** for replies.
5. **Laws**: write down the properties Floor promises (determinism, atomic ticks, incremental equals from-scratch, message order independence, termination) and test each one. This is what "a solid foundation" means in practice.
6. **Totality**: functions called from rules must terminate for Datalog's guarantees to hold. Today a looping function crashes the whole runtime (below).

Things the theories offer that Floor should keep out are listed [at the end](#what-to-leave-out).

## Contents

- [Floor as four calculi](#floor-as-four-calculi)
- [Part 1: The lambda calculus](#part-1-the-lambda-calculus)
- [Part 2: Logic](#part-2-logic)
- [Part 3: Reactive systems, time and effects](#part-3-reactive-systems-time-and-effects)
- [Part 4: Message passing, actors and distribution](#part-4-message-passing-actors-and-distribution)
- [Part 5: Laws](#part-5-laws)
- [Suggested order](#suggested-order)
- [What to leave out](#what-to-leave-out)
- [Sources](#sources)

## Floor as four calculi

| Paradigm | Floor's construct | The theory it is a fragment of | What the theory guarantees | Where Floor departs |
|---|---|---|---|---|
| Functional | `fn`, lambdas, `match`, ADTs, records | Call-by-value λ-calculus with sums, products and recursion (PCF with data types) | Determinism; referential transparency for pure terms; with types, progress and preservation | Untyped at heart, with inferred "success types"; recursion is unrestricted, so functions may not terminate |
| Logic | `fact`, `rule`, `not`, aggregates, queries | Datalog with stratified negation: existential positive first-order logic plus least fixed points (FO+LFP) | A unique minimal (perfect) model; polynomial-time evaluation; termination | Expressions in rule heads (function symbols) can make relations infinite, hence the 200,000-fact cap |
| Reactive | ticks, `prev`, `when`, `watch`, `at` | Synchronous languages (Esterel, Lustre) and Dedalus (Datalog in time) | Each instant is a consistent fixpoint; no observer sees a half-finished update | Feedback between actors is always delayed one tick, so causality problems can't arise within a tick |
| Objects | `actor`, `<-`, `spawn`, `state :=`, interfaces | Hewitt and Agha's actor model: on a message an actor may send, create, and decide its next behaviour | Encapsulation; no shared mutable state | Actors run in lockstep on a global clock (a synchronous actor system); any actor can be named globally |

The glue between them is what makes Floor unusual, and each join also has a theory:

- **Comprehensions** join the λ-calculus to logic. `[e for query]` is a monad comprehension over the set monad (Wadler 1990), and an aggregate over it is a fold. Datafun (Arntzenius and Krishnaswami 2016) is the calculus that treats this join as primary: a functional language in which sets are first-class and fixed points are allowed when a type system proves them monotone.
- **The tick** joins logic to time. A rule describes one instant; a message is a fact about the next one. This is Dedalus exactly: its `@next` rules are Floor's sends.
- **Public state as facts** joins objects to logic. An actor's history is a stable identity referring to a series of immutable values (Clojure's epochal time model), and at each instant that value is a set of facts.
- **The tick as handler** joins everything to effects. Effectful operations are requests answered by the tick ([effects.md](effects.md#floor-already-handles-effects)), which is the semantics of algebraic effect handlers with one built-in handler.

## Part 1: The lambda calculus

### What Floor has

Floor's expression language is a call-by-value λ-calculus with constants, constructors (sums), records (products), lists, `let`, pattern matching and general recursion. `model.ts` is already close to a core calculus: pipes, method calls, `!=`, `<=` and subject-first atoms are desugared by the parser, so the semantics sees a small language. Functions are pure unless they declare `! reads` or `! time`, so a function's result depends only on its arguments and, if declared, the tick it is called in.

Types are inferred by abstract interpretation and report only errors certain to happen (Dialyzer's success typing). Annotations are checked strictly. There are no type variables: `Fn` is any function, and `Option(T)` is the only parameterised type.

### 1.1 Totality: functions that rules call must terminate

**From:** total functional programming (Turner 2004), Koka's `div` effect, Agda and Idris's termination checkers, Datalog's own guarantee.

Datalog terminates because rules over a finite domain can only derive finitely many facts. Floor lets rules call functions, and a function may recurse forever. Before step 1 below, this program didn't report an error, it crashed the runtime:

```floor
fn f(x) = f(x + 1)
fact n(1)
rule m(y) if n(x), y = f(x)
```

*(Fixed: step 1 below is done; see [Progress](#floors-foundations-the-theory-under-each-paradigm).)* `npm run floor` stopped with an uncaught `RangeError: Maximum call stack size exceeded` from inside `values.ts`. In the playground the same thing would have brought down the page's evaluation. So there are two steps:

1. **Fix the crash.** Catch stack overflow in `Interp.call` and turn it into an ordinary Floor error ("`f` recursed too deeply"), so a looping function rolls back its tick like any other failing rule. This is a bug fix and should come first.
2. **Track divergence as an effect.** Mark a function *total* when each recursive call is on a structurally smaller argument: a list's tail, a constructor's field, or a number that decreases towards a bound (the size-change principle of Lee, Jones and Ben-Amram 2001 covers mutual recursion). Anything else gets a `div` effect, the way Koka infers it. Rules, checks and views may only call total functions, or must name the effect (`fn search(x) ! div`). Handlers and reactions may call anything; a loop there fails one handler, which the tick already survives.

**For learners:** it explains *why* rules terminate and functions might not, with the same tiers `--effects` already prints. **Cost:** S for the fix; M for the checker (structural recursion on lists and constructors is a few dozen lines; the size-change principle is more).

### 1.2 Parametric types

**From:** System F and Hindley–Milner let-polymorphism (ML, Haskell, Elm, Gleam).

[A second name](language.md#a-second-name-for-a-type) can have parameters (`type Load(T) is Result(T, LoadFault)`), but a new type can't yet, like `type Tree(a)`. And every function type is `Fn`. Two small additions would let annotations say what learners already mean:

```floor sketch
type Tree(a) = Leaf | Node(left: Tree(a), value: a, right: Tree(a))
fn insert(t: Tree(a), x: a): Tree(a) = ...
fn twice(f: (Number) -> Number, x: Number): Number = f(f(x))
relation scores(who: String, s: [Number])
```

- Lower-case type names in annotations are type variables, bound per declaration, as in ML and Elm.
- Function types `(A, B) -> C` replace `Fn` where written. A call through an annotated function value is then checked.
- Inference stays as it is (abstract interpretation, certain errors only). Type variables only make annotated checks more precise: a value flowing into `a` must agree with other values flowing into `a` in the same call.
- Effects in function types, `(Number) -> Number ! reads`, would follow, but [effects.md](effects.md#no-effect-polymorphism) explains why Floor hasn't needed effect polymorphism, and that holds here too.

**For learners:** it is the standard path from "values have shapes" to "functions over any shape". **Cost:** M, in `types.ts` and the parser's type grammar.

### 1.3 Write the core calculus down

**From:** the tradition of defining a language by a small core plus desugaring (Scheme's R⁷RS, Racket, GHC Core, Featherweight Java).

`model.ts` is already the core. Writing its evaluation rules in one page (big-step, one rule per expression form, with the context `Ctx` as the only environment) would:

- make "pure function" a definition rather than a description: a term whose evaluation reads nothing from `Ctx` except variables;
- give the laws in [Part 5](#part-5-laws) something precise to refer to;
- show learners how small Floor is: about twenty expression forms and ten statement forms.

**Cost:** S (documentation). It also makes later changes reviewable: a new feature either desugars to the core or adds a rule to it.

### Not recommended

- **Laziness** (call-by-need). Floor chose strictness so that timing is predictable once time matters; nothing here changes that.
- **First-class continuations** (`call/cc`). The tick already owns the continuation of every effect; exposing it would break atomic ticks.
- **Dependent types.** Out of proportion for a teaching language whose types are optional.

## Part 2: Logic

### What Floor has

A rule body is a conjunction of atoms, negated atoms, bindings and conditions, with its free variables implicitly existentially quantified. A rule is a Horn clause, `∀x̄. body → head`. With stratified negation and aggregation this is a well-studied fragment:

- **Query power.** Safe (range-restricted) conjunctive queries with negation, plus recursion. Codd's theorem says relational algebra and safe first-order queries express the same things; adding recursion gives least-fixed-point logic, which on ordered finite structures captures exactly the polynomial-time queries (Immerman 1986, Vardi 1982).
- **Semantics.** Every stratified program has a unique perfect model (Apt, Blair and Walker 1988; Przymusinski 1988). That is what Floor's engine computes, and what the incremental engine is tested against.
- **Safety.** Floor's "'y' is never bound" error is range restriction, which makes queries domain-independent: their answer doesn't depend on what values might exist, only on the facts.

What Floor lacks from first-order logic is disjunction and universal quantification *inside* a body, and negation that isn't stratified. What it lacks from higher-order logic is any way to abstract over relations.

### 2.1 Full first-order queries: `or`, `forall`, `exists`

**From:** the Lloyd–Topor transformation (1984), which turns any first-order formula in a rule body into ordinary rules with negation; SQL's `NOT EXISTS`; Soufflé and CodeQL's `forall`.

"Every friend of `a` knows `s`" can be written today, but only through double negation and an extra relation:

<!--
```floor
relation friend(a, f)
relation secret(s)
relation knows(who, s)
```
-->

```floor more
rule missing(a, s) if friend(a, f), secret(s), not knows(f, s)
rule all_friends_know(a, s) if friend(a, _), secret(s), not missing(a, s)
```

This runs and gives the right answer. The proposal is to let the program say what it means, and have the checker produce the rules above:

```floor sketch
rule all_friends_know(a, s) if secret(s), friend(a, _), forall friend(a, f) { knows(f, s) }
rule at_ease(c) if Character(c), (Character.mood(c, Calm) or not exists knows(c, _))
```

- `forall q { r }` means "every solution of `q` is also a solution of `r`". It desugars to `not exists (q, not r)`.
- `exists q` is a nested query whose variables don't escape; `not exists q` generalises today's `not atom` to a whole query.
- `a or b` in a body desugars to two rules, or to a hidden relation when it is nested.
- Each nested formula becomes a hidden relation (`%forall1`, as checks already become `%check1`), so stratification, incremental maintenance and *why / why not* work unchanged. "Why not" for a `forall` can name the counterexample: "`all_friends_know(@ana, "t")` is false because `friend(@ana, @cy)` and `not knows(@cy, "t")`".
- Range restriction still applies: the variables of `forall`'s condition must be bound outside or by `q`.

**Done**, with two changes from the sketch above. Nested formulas became comprehensions (`forall q { r }` is `empty([0 for q, not r])`) rather than hidden relations: a comprehension already sees the variables bound around it, so no relation needs a column per outside variable. And `exists` was left out, since `not (q and r)` says the same.

**For learners:** it is the bridge from the logic they meet in a discrete maths course (∀, ∃, ∨) to Datalog, and the Why tab shows the translation. **Cost:** S–M: parser, a desugaring pass in the checker, explanations of hidden relations named after what they came from.

### 2.2 Negation through recursion: the well-founded semantics

**From:** Van Gelder, Ross and Schlipf (1991); XSB Prolog's tabling.

The classic game program is rejected:

```floor
fact move("a", "b"), move("b", "a"), move("b", "c")
rule win(x) if move(x, y), not win(y)
// error: Rule for 'win' uses 'win' under 'not', but 'win' depends on 'win'.
//        This cycle has no stable answer
```

The error message is accurate for two-valued logic, but the well-founded semantics gives every such program a unique three-valued answer: `win("b")` is true (b can move to c, which has no moves), `win("a")` is false, and in a pure cycle positions are *undefined* (a draw). It is computed by an alternating fixpoint, so it terminates and is polynomial, and it agrees with stratified semantics wherever a program is stratified.

The fit with Floor: allow it per relation, opt in (`relation win(x) : wellfounded`), and show undefined facts in the State tab in their own colour. Checks and reactions treat undefined as not true, and the Why tab says "undefined: depends on itself through `not`". **For learners:** game positions, "who is guilty if everyone accuses someone else", and the honest answer "this has no yes/no answer". **Cost:** M–L. The engine would need an alternating fixpoint for these groups; incremental maintenance can start as recomputation. Worth doing after the cheaper items.

**Done** (`engine.ts`, `wellFounded`), with two changes. It needs no opt-in: a plain `not` through a cycle is enough, since the answer agrees with stratified semantics wherever there is one, and the error it replaces sent learners away from games and argumentation. And it is limited to plain `not`: aggregates through a cycle are still rejected, and `forall` and `not (...)` there must name a relation of their own, because inline their double negation reads as positive, which under the well-founded semantics makes a loop false where the Lloyd–Topor translation makes it undefined. Facts downstream of an undefined fact are undefined too (each such group is evaluated once for what is certain and once for what is possible), and the group is recomputed rather than updated incrementally. [logics.md](logics.md) puts it among the other logics Floor can and can't express.

Stable models (answer-set programming) are the other answer to non-stratified negation. They give *choice* ("find a plan"), which is still an open question in [design.md](design.md#open-questions-and-next-steps); the effects route (a `choose` effect inside a test or planning block) remains the better fit, because ASP's search breaks the promise that a tick finishes quickly.

### 2.3 Higher-order logic, in three strengths

Higher-order logic lets formulas quantify over predicates. Full higher-order unification is undecidable, so the useful versions each take a restricted slice:

**HiLog: higher-order syntax, first-order semantics** (Chen, Kifer and Warren 1993). Relation names can appear as arguments, but the semantics stays first-order, so all of Datalog's guarantees remain. For Floor this means *generic rules*, instantiated by the checker:

```floor sketch
rule closure(r)(a, b) if r(a, b)
rule closure(r)(a, c) if r(a, b), closure(r)(b, c)

relation ancestor = closure(parent)
relation reachable = closure(road)
```

Each use (`closure(parent)`) becomes an ordinary relation (`closure[parent]`) before anything else runs, like Soufflé's components or C++ templates. Because the relation argument is known at compile time, stratification, types and incremental maintenance are unaffected. **For learners:** "transitive closure" becomes a thing you define once and name, which is how mathematicians think about it. **Cost:** M (an expansion pass before the checker, and a printer that keeps the generic form).

**Done** (`semantics/generics.ts`), without the curried syntax. A column is a relation parameter when the body uses it as a relation and no rule uses it as a value, so the definition is an ordinary rule, `rule closure(r, a, b) if r(a, b)`, and a use is an ordinary atom, `closure(parent, a, b)`. Instances are named with the alias form: `relation ancestor = closure(parent)`. Nothing printed needed to change except that alias form and the sigil profiles, which leave relation names unmarked. Floor's library of relations is written this way ([language.md](language.md#relations-that-take-relations)).

**λProlog: hypothetical and universal goals** (Miller and Nadathur, hereditary Harrop formulas). Bodies may contain `D => G` ("assuming D, prove G") and `∀x. G`. Floor already has the counterfactual version in tests: `without at 3 { expect ... }` re-runs the program without scene 3. A query-level form would let the Why tab and the console answer "what if?":

```
why not knows(@dov, s) assuming went(@ben, "lighthouse", 3)
```

Persistent relations make the assumed database cheap: it shares structure with the real one. Keeping it to the console, tests and explanations (not rules) keeps the engine first-order. **Cost:** M.

**Done**, as [`why knows(@dov, s) given { … }`](language.md#questions): the form that tests have. The program runs again from the start, so an assumption can be about any tick.

**Datafun: relations as first-class values in the functional layer** (Arntzenius and Krishnaswami 2016, 2019). Sets are values, set comprehensions are the query language, and a fixed point is allowed when the type system proves the function monotone. This is the principled version of Floor's comprehensions-meet-rules design, and it would let a function take and return relations. It is the long-term direction if Floor's functional and logic halves are ever merged, but it needs a type system with monotonicity, which Floor doesn't have. **Not now**; it is the theory to check proposals against.

### 2.4 Linear logic as a lens on change

**From:** Girard's linear logic (1987), and Ceptre (Martens 2015), a linear-logic language designed for interactive stories and games.

In linear logic a fact is a resource: a rule *consumes* its premises and produces its conclusion. Ceptre writes a story beat as `at C L * has C key -o at C L' * has C key`. Floor's handlers already do this: a handler that deletes one fact and inserts another is a linear rewrite, and a keyed relation's upsert is a linear rule that consumes the old row. The tick makes it safe: an actor's rewrites follow one another, and all of a tick's commit together.

Floor shouldn't adopt linear-logic rules as syntax, because "only actors change facts" is one of its clearest teaching points. But linear logic is the right theory to *explain* actor state and keys, and Ceptre's stories are a good source of examples for Floor's story world. **Cost:** none (documentation).

## Part 3: Reactive systems, time and effects

### What Floor has

Floor's tick is the **synchrony hypothesis** of Esterel, Lustre and Signal: computation within an instant takes no time, so every output of an instant is a function of its inputs and the previous state. Esterel's hard problem is *causality*: a signal emitted in the same instant it is tested ("if not X then emit X") has no consistent meaning, and Esterel needs a constructive semantics to reject such programs (Berry 1999). Floor avoids the problem by construction:

- within a tick, rules are stratified, so `not` never tests its own result;
- everything an actor or reaction does reaches others next tick (a send) or at the end of the tick (a write), never in the same evaluation.

That is Lustre's rule that every cycle must pass through `pre`, applied to the whole language. It is a guarantee worth stating as a law ([Part 5](#part-5-laws)).

In **functional reactive programming** (Elliott and Hudak 1997) there are *behaviours* (values that vary over time) and *events* (occurrences at instants). Floor has both, without the names:

| FRP | Floor |
|---|---|
| behaviour | a relation, or an actor's public state: a value at every tick |
| event | a message, or a row that becomes true in a `when`'s view |
| `stepper` / `hold` | actor state set by `:=` |
| `foldp` / `scan` | a handler that updates state from a message, or `rule count(n + 1) if prev count(n)` |
| `changes` | `when`, which fires on the delta of a view |
| `pre` (Lustre) / `Y` (temporal logic) | `prev` |

Two parts of the theory are missing: queries over more of the past than one tick, and events that rules (not only actors) can see.

### 3.1 Past-time temporal logic: `once`, `historically`, `since`

**From:** past-time linear temporal logic (Lichtenstein, Pnueli and Zuck 1985) and its runtime monitors (Havelund and Roşu 2002), which need only one tick of memory per operator; Lustre's `pre` and `->`.

Past-time LTL has four operators: *yesterday* (`Y`, Floor's `prev`), *once* (`O`, at some tick so far), *historically* (`H`, at every tick so far) and *since* (`p S q`: `q` happened, and `p` has held ever since). Each can be computed from the current tick and `prev` of itself, which means each is expressible in Floor today. This program runs and its test passes:

<!--
```floor
actor Bell() {
  pub relation alarm(name)
  pub on start() { insert alarm("bell") }
  pub on stop() { delete alarm("bell") }
}
spawn @bell is Bell()
at 1 { @bell <- start() }
at 3 { @bell <- stop() }
```
-->

```floor more
rule alarm(x) if Bell.alarm(_, x)
rule ever_alarm(x) if alarm(x)                       // once alarm(x)
rule ever_alarm(x) if prev ever_alarm(x)
rule ringing_since_start(x) if alarm(x), not prev alarm(x)   // alarm(x) since it started
rule ringing_since_start(x) if alarm(x), prev ringing_since_start(x)
```

<!--
```floor more
test "it rang, and has stopped" {
  expect not ever_alarm("bell") at 0
  expect ringing_since_start("bell") at 2
  expect not ringing_since_start("bell")
  expect ever_alarm("bell")
}
```
-->

The proposal is to make them query operators that the checker compiles into hidden relations exactly like these, as it does for `prev`:

```floor sketch
rule has_been_afraid(c) if once Character.mood(c, Afraid)
rule loyal(a, b) if historically friends(a, b)
rule home_since(c, t) if home(c) since arrived(c, t)
never "{c} came back without the key" if Character.place(c, "village"), once went(c, "cave", _), not has(c, "key")
show knows(c, s) within 3          // true now or in one of the last 3 ticks (not built)
```

- `once q`, `historically q`, `q since r` and `q within N` are each one or two hidden rules over `prev`. Stratification is unchanged because `prev` relations are inputs.
- They cost one relation per use, maintained incrementally like any rule. `historically` needs a starting point: by convention it holds at tick 0 if `q` does.
- `q since r` restarts whenever `r` holds, so `r` should be something that holds briefly (an arrival that is deleted when the actor settles in), not a fact that stays, such as a log entry.
- Why explanations follow `prev`, so "why `has_been_afraid(@ana)`?" walks back to the tick she became afraid.
- This covers [design.md's](design.md#open-questions-and-next-steps) time-travel question ("what did Ana know in scene 3?") for every question that can be phrased relative to now; `was q at 3` (an absolute tick) remains separate, and `once q` covers most of its uses.

**Since then:** `once` stays. `historically` and `since` are [two rules](language.md#queries) in the program itself, as in the first sketch above.

**For learners:** temporal logic is usually taught with model checkers; here every operator is two rules they can read in the Why tab. **Cost:** S. It is the cheapest proposal in this note, and the most natural for a language whose state is a timeline.

### 3.2 Future-time temporal logic, in tests

**From:** LTL (Pnueli 1977), bounded model checking, and the property specification patterns of Dwyer, Avrunin and Corbett (1999), which found that a few patterns ("response", "absence", "precedence") cover most real properties.

Rules can't look into the future, but tests can: a test runs the whole program and then checks its timeline. Today `expect q`, `at N` and `by N` are three ad-hoc temporal operators. The patterns that matter most:

```floor sketch
test "every request is answered within 2 ticks" {
  expect always (asked(c, q) leads to answered(c, q) within 2)
}
test "nobody learns the secret before the storm" {
  expect knows(_, "map") only after storm_seen()
}
```

- `always q` and `eventually q` over the run (on a finite run, these are the standard finite-trace semantics, LTLf; De Giacomo and Vardi 2013).
- `p leads to q within N`: the response pattern, with a deadline.
- `q only after p`: the precedence pattern.
- A failure names the tick and the answer that broke it, and the "why not" of the expected answer at that tick.

**Cost:** S–M in `testing.ts`. These would also make the `--test` output a small introduction to specification.

**Done** (`testing.ts`), as `expect always q`, `expect eventually q`, `expect p leads to q within N` and `expect q only after p`, without the parentheses of the sketch: `leads to` already holds at every tick, so `always (…)` around it says nothing. One change from the response pattern as usually stated: `p leads to q` is triggered when an answer of `p` *becomes* true, as `when` is, not at every tick it holds, because Floor's facts persist.

**Since then** the last two are gone, with `by N`. A tick is a value, `q at t`, and a query over ticks says both patterns and more. See [logics.md](logics.md#future-time-in-tests).

### 3.3 Events as facts

**From:** Dedalus, where a fact holds at one timestep and persists only if a rule says so; FRP events; event sourcing.

In Floor only actors can react to a message, and rules can only see what a handler did with it (a fact it inserted or state it changed). Two small additions would let logic see events directly:

**Event relations.** A base relation declared `event` holds its rows for one tick only: they are cleared when the next tick commits. Rules over them are rules over occurrences:

```floor sketch
relation clicked(button) : event
rule pressed_twice(b) if clicked(b), prev clicked(b)
```

The engine already handles a base relation whose rows all disappear as an ordinary diff, so this is a runtime change, not an engine change.

**The message log as relations.** The runtime already records every message's sender, receiver, name, arguments and status (`MessageLog`). Exposing it as built-in event relations gives:

```floor sketch
when received(a, learn(s, teller)), Character(a) { emit print("{a} learns {s} from {teller}") }
never "{a} acted while dead" if received(a, _), died(a, _)
test "Ben is told" { expect received(@ben, learn("map", _)) by 6 }
```

This needs a value for a message: a built-in constructor per message name, or a `Msg(name, args)` value. It is also what a catch-all handler (4.1) receives and what `expect emitted print(_)` (effects.md step 4) checks, so it is one feature that three proposals need. The log stays out of tick-0 rules and is read like `prev`, so it can't create a cycle with the handlers that produced it. **Cost:** S–M.

**Done** (`semantics/events.ts`), the second part: [`received` and `emitted`](language.md#events). A message is a value named after itself. A tick's messages are handled before its rules are worked out, so `received` reads this tick and makes no cycle. `emitted` is only for tests and questions, since reactions add to it. No relation has needed the `event` mark.

### 3.4 Effects and coeffects

**From:** Moggi's monads (1991), algebraic effects and handlers (Plotkin and Pretnar 2009; Bauer and Pretnar 2015), and *coeffects* (Petricek, Orchard and Mycroft 2014), which track what code *requires* of its context rather than what it *does* to the world.

[effects.md](effects.md) covers effect tracking and handlers in depth. The theory adds one distinction that Floor's seven effects already show:

- `reads`, `time` and `state` are **coeffects**: requirements on the context (a snapshot, a clock, an actor). They flow *inward*: a function that reads needs its caller to provide facts.
- `writes`, `spawns`, `sends` and `emits` are **effects**: requests the context must handle afterwards. They flow *outward*.

Two consequences:

- **Coeffects can be graded.** A coeffect system tracks not just "reads" but *which* relations, and in which positions (`reads loan(_, who, _)`). That is exactly what effects.md's next step 2 needs to key a rule's reads through a function's arguments, and it gives the engine a precise dependency graph. Printing graded reads in `--effects` (`fn loans_of: reads loan`) is S; keying by arguments is M.
- **Effects need handlers; coeffects need providers.** This explains why Floor needs no user-written handlers for reads (the tick provides a snapshot) and why the first real handlers should be for outward effects: declared host effects (`effect print(msg: String)`), handled by the host or by a test.

### 3.5 Next-tick as a modality

**From:** the Curry–Howard reading of temporal logic (Davies 1996), and Krishnaswami's work on FRP with a "later" modality (`○A`, "an `A` at the next tick").

A message has type `○A`: it exists at the next tick, not this one. This is the precise reason `x <- m()` can't return a value: a value of type `○A` can't be used now. It also explains request and reply: a reply is a message to the sender, so a round trip takes two ticks. Writing this down gives learners a way to read the timeline as types, and rules out designs that would quietly break it, such as blocking futures (see 4.3). **Cost:** none (documentation).

## Part 4: Message passing, actors and distribution

### What Floor has

Alan Kay described Smalltalk's central idea as *messaging*, not classes: objects are like computers on a network, and all they can do to each other is send messages. Hewitt's actor model (1973), made precise by Agha (1986), says that an actor, on receiving a message, may only:

1. send a finite number of messages to actors it knows;
2. create a finite number of new actors;
3. designate how it will handle the next message.

Floor's handlers do exactly these three things: `<-`, `spawn` and `:=` (the new state is the new behaviour). Floor adds what the actor model leaves out (shared, queryable public state, read-only to others) and runs all actors in lockstep. So Floor is a **synchronous actor system**: every actor takes one step per tick, and messages sent in tick *t* arrive in tick *t+1*.

Against the theories:

| Idea | Source | Floor today |
|---|---|---|
| Objects only communicate by message | Smalltalk, actors | Yes for writes; reads go through public state, which rules see |
| `doesNotUnderstand:`: an object decides what to do with a message it has no method for | Smalltalk | Logged as *not understood*; the actor can't intercept it |
| Late binding: the receiver decides how to handle a message at run time | Smalltalk | Yes: interfaces and per-class handlers |
| Mobile references: names of actors are passed in messages | π-calculus (Milner 1992) | Yes: references are values |
| Only connectivity begets connectivity | Object capabilities (Miller 2006) | No: any `@name` is global, and `Class(x)` lists every actor |
| Pattern matching on messages, selective receive | Erlang | Handlers match only by name and arity |
| Request and reply | Erlang `gen_server:call`, Akka `ask` | By hand: pass `self`, reply with a message |
| Links, monitors, supervisors: failure is a message | Erlang/OTP | A failing handler is skipped and logged; nothing in the program can see it |
| Per-pair FIFO; no global order | Erlang, actors | A global order: messages are delivered FIFO per tick |
| Coordination-free monotone programs | CALM (Hellerstein 2010; Ameloot, Neven and Van den Bussche 2011) | Not analysed |
| Join-semilattices for convergence | CRDTs (Shapiro et al. 2011), Bloom^L, LVars | `min`/`max` columns are semilattices |

### 4.1 Handler clauses with patterns and guards

**From:** Erlang's `receive` clauses and function heads, Elixir's multi-clause functions.

```floor sketch
actor Character(name) {
  pub state mood = Calm
  pub on experience(Storm) if mood == Calm { mood := Afraid }
  pub on experience(Threat(by))            { mood := Angry(by) }
  pub on experience(Loss(of))              { mood := Grieving(of) }
  pub on experience(_)                     { }
  pub on withdraw(n) if n > 0, n <= balance { balance := balance - n }
}
```

- Clauses of one message are tried in order; the first whose patterns match and whose guard holds runs. This is `match` over the message, which Floor already has, moved to the handler head where Erlang programmers expect it.
- If no clause matches, the message is *not understood*, as today, and the exhaustiveness checker (which already warns about `match`) warns about missing cases.
- Guards read the actor's state and the snapshot, like a handler body.
- Interfaces still declare one signature per message; the clauses together implement it.

**For learners:** it makes the "an object decides how to respond" idea literal, and removes a `match` from most handlers. **Cost:** S. It desugars to one handler with a `match` statement, so the runtime doesn't change.

**Done** (`semantics/clauses.ts`), with one change: a message that no clause matches fails with an error ("No clause of 'go' handles go(Cave)"), as Erlang's `function_clause` does, rather than counting as *not understood*. The actor does have a handler for the message; it just doesn't accept these arguments, and the log should say which. A guard is one boolean expression, so the last example's guard is `if n > 0 and n <= balance`.

### 4.2 Catch-all handlers and forwarding

**From:** Smalltalk's `doesNotUnderstand:`, Ruby's `method_missing`, Self's delegation, JavaScript's `Proxy`.

```floor sketch
actor Logger(target) {
  pub on _(m) { emit print("forwarding {m}")  target <- m }
}
```

- `on _(m)` receives any message the actor has no handler for, as a message value (3.3). `target <- m` re-sends a message value unchanged.
- This is how Smalltalk does proxies, remote objects and delegation without inheritance. In Floor it would show that composition plus forwarding replaces inheritance, which is one of the language's stated positions.
- The checker treats an actor with `on _` as understanding every message, so its "no handler" warning stops for it.

**Cost:** S–M, after message values exist.

### 4.3 Replies: `sender`, not futures

**From:** Akka's `sender()`, Erlang's `From` in `gen_server:call`, and the E language's promises.

A request–reply today passes `self` by hand: `@bank <- balance(self)`, and the bank replies `who <- your_balance(b)`. Two ways to make it easier:

- **`sender`**: an expression available in handlers, the actor (or `@host`, the console) that sent the message being handled. It is part of the context, like `self` (a `state` coeffect). Replies become `sender <- your_balance(balance)`. **Cost:** S; the runtime already records the sender.
  **Done**, as an `Option`: `Some(@bank)` when an actor sent the message, `None` when an `at` block, a `when` block or the host did, and sending to `None` does nothing. An `Option` keeps the type honest about messages with no actor to reply to, without a fake `@host` actor that would then need handlers.
- **Futures or promises** (`let b = await @bank.balance()`). Not recommended. A blocking call inside a tick breaks the synchronous model (the handler would have to finish in a later tick), and a non-blocking promise is a value of type `○A` (3.5) that still can't be used in this tick. E's *promise pipelining* (sending to a promise before it resolves) is elegant but adds a second kind of reference. Two ticks per round trip, visible on the timeline, is the honest model.

### 4.4 Failure as facts: links, monitors and supervisors

**From:** Erlang/OTP: "let it crash", links (failure propagates), monitors (failure is reported as a message), and supervisors (processes whose only job is to restart others by a policy); Armstrong's thesis (2003).

Today a failing handler is skipped and logged; the actor keeps its old state. Nothing in the program can react to failure. Floor can do better than Erlang here, because it has logic: **failure is a fact, and a supervisor is a rule**.

```floor sketch
// built in: failed(actor, message, reason) is an event relation (3.3),
// and stopped(actor, reason) is a base relation
actor Worker(n) {
  state done = 0
  pub on job(x) { done := done + 100 / x }     // job(0) fails
  pub on reset() { restart }                    // back to initial state
}

when failed(w, _, _), Worker(w) { w <- reset() }                // one_for_one
when failed(w, _, _), Worker(w), Worker(v), v != w { v <- reset() }   // one_for_all
never "{w} failed two ticks running" if Worker(w), failed(w, _, _), prev failed(w, _, _)
```

- `failed` holds for the tick after a handler fails. `stop` (a statement) ends an actor: it stays as a reference, its messages are logged as *no such actor*, and `stopped(a, reason)` holds from then on, so rules see dead actors.
- `restart` sets the actor's state back to its initial values at the end of the tick. Together with `failed` this is Erlang's restart strategy, written as reactions anyone can read, rather than a framework.
- A link is `when stopped(a, r), linked(a, b) { b <- ... }`: a rule, not a primitive.
- Escalation stays bounded: a check over repeated failures stops a crash loop, which Erlang does with restart intensity.

**For learners:** "let it crash" becomes something they can see on the timeline and explain with the Why tab ("why was `@w` reset?"). **Cost:** M: runtime (stop, restart, the `failed` event), effects table (`stop`/`restart` need `state`), and the Why tab.

### 4.5 Object capabilities

**From:** Dennis and Van Horn (1966), the E language and Miller's *Robust Composition* (2006), Newspeak's "no globals", Pony.

In the object-capability model, you can only send to an actor you were given: by creating it, by your constructor arguments, or in a message. Floor breaks this in two places: any code can write `@ana`, and `Class(x)` or `Account(a)` lists every actor of a class. The second is central to Floor (logic must see every actor), so the useful line is between *reading* and *sending*:

- Rules and checks may see every actor: reading is public, as now.
- **Sending** needs a reference that came from `self`, `sender`, a parameter, a message argument, state, a `spawn`, or a query. A literal `@name` is a global reference, allowed in `at` blocks, `spawn` declarations and tests (the author's view of the world) and flagged elsewhere.

This could start as a warning, or an opt-in strict mode. It makes "who can affect whom" readable from the program, which also makes distribution (4.7) safer. **Cost:** S for the warning.

### 4.6 Protocols: which messages, in which order

**From:** session types (Honda 1993; Honda, Yoshida and Carbone 2008), typestate (Strom and Yemini 1986), and Erlang's `gen_statem`.

Interfaces say which messages an actor understands, not in which order. A protocol says that too:

```floor sketch
interface Door {
  open()  close()  lock(key)
  protocol (open() close())* lock(_)       // must be closed to lock; nothing after locking
}
```

- Checked at delivery, like annotations today (`contracts.ts`): a message the protocol doesn't allow in the receiver's current protocol state is refused, and the error blames the sender with its line. Each actor's protocol state is one more hidden field.
- A static check (session types proper) can come later; the run-time check already teaches the idea, and its blame message is the same one learners know from annotations.

**Cost:** M. A protocol is a regular expression over message names, compiled to a small automaton.

### 4.7 Distribution: what CALM says about Floor

**From:** the CALM theorem (Hellerstein 2010; proved by Ameloot, Neven and Van den Bussche 2011): a program has a consistent, coordination-free distributed implementation exactly when it is *monotone*, when more input can only produce more output. Bloom built a language on it, and Bloom^L extended it with lattices (the same idea as CRDTs and LVars).

Floor's checker already knows where a program is not monotone, because those are the places stratification is about:

| Construct | Monotone? | Why |
|---|---|---|
| positive rules, joins, `min`/`max` columns | yes | more facts, more (or better) results |
| `not`, aggregates, `rel[k]` lookups | no | a new fact can remove a result |
| `delete`, keyed upsert | no | facts disappear |
| `never` rollback | no | needs every input of the tick before deciding |
| the tick itself | no | a global barrier: everyone agrees on "now" |

A `--coordination` report (like `--effects`) would list each non-monotone point and the rule or handler it is in. **For learners:** it makes the CALM theorem concrete on their own programs: "this part could run on many machines without waiting; this part needs everyone to agree first". **Cost:** S, since the analysis is the stratification graph plus the statement kinds.

Running Floor across machines for real would need what Dedalus adds to Datalog: per-actor local clocks (Lamport 1978) instead of a global tick, asynchronous delivery that may take more than one tick, and only per-sender FIFO. Programs that rely on two senders' messages arriving in the same tick would then behave differently, and the coordination report is how to find them first. That is a large project and not proposed here; the report is the step that prepares for it.

## Part 5: Laws

A foundation is a set of promises that can be checked. Floor keeps several but states them in different places, and tests some by accident (the syntax round-trips also check that histories match). Writing them as laws, with a test for each, would make them part of the language rather than properties of today's implementation:

All of these are now tested in `tests/laws.test.ts`, one group per law; the last column says what was tested before it.

| Law | Statement | From | Tested before |
|---|---|---|---|
| Determinism | The same program and the same inputs (at blocks, host and console messages) give the same history | Synchronous languages | Implicitly, by replay and round-trip tests |
| Unique model | Each tick's derived facts are the perfect model of the rules over that tick's base facts | Stratified Datalog | Yes: incremental is compared with from-scratch at every tick |
| Incremental = from scratch | For every program and every tick, the incremental engine gives the same relations as evaluating from nothing | DBSP, differential dataflow | Yes (`tests/incremental.test.ts`, random programs) |
| Atomic ticks | A tick commits all of its writes, state changes, spawns, messages and effects, or none | Transactions | Partly (rollback tests) |
| Snapshot reads | Every handler and reaction in a tick reads the facts of the start of the tick; an actor sees only its own earlier updates, to its state and its tables | Snapshot isolation | Partly |
| Message order independence | Permuting a tick's messages to *different* actors gives the same next tick, since two actors never write the same thing | Actor model; confluence | **No.** Now checked on every example by reordering each tick's messages |
| Delayed feedback | Nothing computed in a tick can change that tick's inputs; every cycle between actors crosses a tick | Lustre's `pre` rule; Esterel causality | By construction (effects table) |
| Termination | Rule evaluation in a tick terminates if no head computes a new value and every function it calls is total | Datalog | **No**, and it didn't hold: a looping function crashed the runtime (1.1). Now a looping function fails its tick |
| Purity | A pure function's call can be replaced by its value; calls can be cached | λ-calculus, referential transparency | By construction (effects table) |
| Edge-triggering | A `when` fires once for each row added to its view, and never for a row that stayed | FRP `changes`; DBSP | Yes |
| Notation independence | Every program means the same in every syntax | — | Yes (`tests/syntax.test.ts`) |

Stating each law in a test's title, and checking it on every example, is the most direct form of "a more solid baseline": a change that breaks one fails a test named after it. Termination still depends on functions being total, which only item 10 (a `div` effect) would check before running.

## Suggested order

| # | What | Part | Gives | Cost |
|---|---|---|---|---|
| 1 ✓ | Catch runaway recursion as a Floor error | 1.1 | No more runtime crash from a looping function | S |
| 2 ✓ | Laws, with a test for each (including message-order independence) | 5 | The foundation, written down and checked | S |
| 3 ✓ | Past-time operators: `once` stays, `historically` and `since` are rules (`within` not done) | 3.1 | Rules over history; most of "what did Ana know in scene 3?" | S |
| 4 ✓ | `forall`, `or` in queries (Lloyd–Topor; `exists` not needed) | 2.1 | First-order logic as learners know it | S–M |
| 5 ✓ | Handler clauses with patterns and guards; `sender` | 4.1, 4.3 | Erlang-style objects; simpler request–reply | S |
| 6 ✓ | The message log as facts: [`received` and `emitted`](language.md#events) (`event` as a mark for other relations: not done) | 3.3 | Logic sees events; `expect received`/`emitted` in tests | S–M |
| 7 | Failure as facts: `failed`, `stop`, `restart` | 4.4 | Supervision written as rules | M |
| 8 | `--coordination` report | 4.7 | CALM made visible; groundwork for distribution | S |
| 9 ✓ | Future-time patterns in tests: `always`, `eventually`, and `at t` for the rest | 3.2 | Specifications learners can write | S–M |
| 10 | Totality checking and a `div` effect | 1.1 | Termination stated, not assumed | M |
| 11 | Type parameters and function types | 1.2 | Annotations say what learners mean | M |
| 12 | Catch-all handlers and forwarding | 4.2 | Proxies and delegation without inheritance | S–M (needs 6) |
| 13 | Capability warnings | 4.5 | Who can affect whom, from the source | S |
| 14 | Protocols in interfaces | 4.6 | Session types, checked at delivery with blame | M |
| 15 | ✓ Generic rules (HiLog, [relations that take relations](language.md#relations-that-take-relations)), ✓ [hypothetical queries](language.md#questions) (λProlog) | 2.3 | Abstraction over relations; "what if?" in the console | M each |
| 16 ✓ | Well-founded semantics | 2.2 | Games and other non-stratified programs | M–L |

Items 1–5 are independent of each other and can be done in any order. 6 is needed by 12 and makes 7 and 9 simpler. Datafun-style first-class relations and real distribution are directions to check designs against, not steps.

## What to leave out

| Idea | From | Why not |
|---|---|---|
| Laziness | Haskell | Unpredictable timing in a language about time |
| First-class continuations | Scheme | The tick owns every continuation; exposing them breaks atomic ticks |
| Clause order, cut, `assert` during search | Prolog | Order-independence of rules is a core promise |
| Full higher-order unification | Higher-order logic | Undecidable; HiLog and templates give the useful part |
| Classical inheritance, `become:` swapping identities | Smalltalk | Floor's position is composition and stable identity; forwarding (4.2) covers delegation |
| Blocking calls and futures | Erlang `call`, async/await | Break the synchronous tick; a reply is a message (3.5) |
| Shared mutable state, locks | Threads | The reason Floor has ticks |
| Unrestricted user effect handlers | Koka, Eff | The tick already handles every effect; see [effects.md](effects.md#next-steps) |
| Answer-set search inside rules | ASP | Breaks "a tick finishes quickly"; keep search in a marked sub-language |

## Sources

**Lambda calculus and types**

- Henk Barendregt, *The Lambda Calculus: Its Syntax and Semantics* (1984).
- Benjamin Pierce, *Types and Programming Languages* (2002): PCF, System F, progress and preservation.
- Robin Milner, "A Theory of Type Polymorphism in Programming" (1978).
- David Turner, "Total Functional Programming" (*Journal of Universal Computer Science*, 2004).
- Chin Soon Lee, Neil Jones and Amir Ben-Amram, "The Size-Change Principle for Program Termination" (POPL 2001).
- Philip Wadler, "Comprehending Monads" (1990).

**Logic**

- Serge Abiteboul, Richard Hull and Victor Vianu, *Foundations of Databases* (1995): Datalog, safety, Codd's theorem, stratification.
- Neil Immerman, "Relational Queries Computable in Polynomial Time" (1986); Moshe Vardi, "The Complexity of Relational Query Languages" (1982).
- Krzysztof Apt, Howard Blair and Adrian Walker, "Towards a Theory of Declarative Knowledge" (1988).
- John Lloyd and Rodney Topor, "Making Prolog More Expressive" (1984).
- Allen Van Gelder, Kenneth Ross and John Schlipf, "The Well-Founded Semantics for General Logic Programs" (*JACM*, 1991).
- Weidong Chen, Michael Kifer and David S. Warren, "HiLog: A Foundation for Higher-Order Logic Programming" (1993).
- Dale Miller and Gopalan Nadathur, *Programming with Higher-Order Logic* (2012), on λProlog.
- Michael Arntzenius and Neel Krishnaswami, "Datafun: A Functional Datalog" (ICFP 2016), and "Seminaïve Evaluation for a Higher-Order Functional Language" (POPL 2020).
- Jean-Yves Girard, "Linear Logic" (1987); Chris Martens, *Programming Interactive Worlds with Linear Logic* (PhD thesis, 2015), on Ceptre.

**Reactive systems, time and effects**

- Gérard Berry and Georges Gonthier, "The Esterel Synchronous Programming Language" (1992); Gérard Berry, *The Constructive Semantics of Pure Esterel* (1999).
- Nicolas Halbwachs et al., "The Synchronous Data Flow Programming Language Lustre" (1991).
- Conal Elliott and Paul Hudak, "Functional Reactive Animation" (ICFP 1997).
- Amir Pnueli, "The Temporal Logic of Programs" (1977); Orna Lichtenstein, Amir Pnueli and Lenore Zuck, "The Glory of the Past" (1985).
- Klaus Havelund and Grigore Roşu, "Synthesizing Monitors for Safety Properties" (TACAS 2002).
- Giuseppe De Giacomo and Moshe Vardi, "Linear Temporal Logic and Linear Dynamic Logic on Finite Traces" (IJCAI 2013).
- Matthew Dwyer, George Avrunin and James Corbett, "Patterns in Property Specifications for Finite-State Verification" (ICSE 1999).
- Peter Alvaro et al., "Dedalus: Datalog in Time and Space" (2011).
- Eugenio Moggi, "Notions of Computation and Monads" (1991); Gordon Plotkin and Matija Pretnar, "Handlers of Algebraic Effects" (ESOP 2009).
- Tomas Petricek, Dominic Orchard and Alan Mycroft, "Coeffects: A Calculus of Context-Dependent Computation" (ICFP 2014).
- Rowan Davies, "A Temporal-Logic Approach to Binding-Time Analysis" (LICS 1996); Neel Krishnaswami, "Higher-Order Functional Reactive Programming without Spacetime Leaks" (ICFP 2013).

**Message passing, actors and distribution**

- Daniel Ingalls, "Design Principles Behind Smalltalk" (*Byte*, 1981); Alan Kay, "The Early History of Smalltalk" (1993), and his 1998 note on messaging to the Squeak list.
- Carl Hewitt, Peter Bishop and Richard Steiger, "A Universal Modular ACTOR Formalism for Artificial Intelligence" (1973); Gul Agha, *Actors: A Model of Concurrent Computation in Distributed Systems* (1986).
- Robin Milner, Joachim Parrow and David Walker, "A Calculus of Mobile Processes" (1992).
- Joe Armstrong, *Making Reliable Distributed Systems in the Presence of Software Errors* (PhD thesis, 2003).
- Mark S. Miller, *Robust Composition: Towards a Unified Approach to Access Control and Concurrency Control* (PhD thesis, 2006).
- Kohei Honda, "Types for Dyadic Interaction" (CONCUR 1993); Kohei Honda, Nobuko Yoshida and Marco Carbone, "Multiparty Asynchronous Session Types" (POPL 2008).
- Robert Strom and Shaula Yemini, "Typestate: A Programming Language Concept for Enhancing Software Reliability" (1986).
- Leslie Lamport, "Time, Clocks, and the Ordering of Events in a Distributed System" (1978).
- Joseph Hellerstein, "The Declarative Imperative" (2010); Tom Ameloot, Frank Neven and Jan Van den Bussche, "Relational Transducers for Declarative Networking" (PODS 2011).
- Neil Conway et al., "Logic and Lattices for Distributed Programming" (SoCC 2012), on Bloom^L; Marc Shapiro et al., "Conflict-Free Replicated Data Types" (2011); Lindsey Kuper and Ryan Newton, "LVars" (FHPC 2013).
