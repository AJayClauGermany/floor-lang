# Embedding Floor: what the host brings, and WebAssembly as a target

Floor is meant to be a core you can embed in another program. This note asks three questions:

1. **Where is the line** between the language and the program that embeds it (the *host*)? Today the host steps ticks by hand; what else does it decide, and what must it never decide?
2. **Can the host bring its own ticks**, so a program can be driven by input (a click, a request, a sensor reading) rather than by a script?
3. **Is WebAssembly a useful target**, both as a way to ship the implementation to hosts in other languages, and as a way to compile parts of a program, given that a WebAssembly module can only affect the world through the imports it is given?

It covers the research, the prototype that came out of it, what the prototype exposed, and what to do next.

**Short answer.**

- The line already exists: it is Floor's effect table. Everything a program *requires* from its context (`reads`, `time`) and everything it *asks for* that leaves the tick (`emits`) crosses the boundary; everything else (writes, sends, spawns, state, rollback) is handled inside the tick and never reaches the host. The prototype names the five things that cross (ticks, effects, inputs, signals, functions), derives them from any program (`--host`), and prints them as a WIT world (`--wit`), the interface language of WebAssembly components.
- Ticks are already the host's: `rt.step()` is the only way time moves. The prototype adds three drivers (by hand, on input, on a timer) and a test that the same inputs give the same history whichever one is used.
- WebAssembly fits Floor unusually well. A module's imports are listed in its binary and are its only way to affect anything, so **a function's imports are its effect row**: a pure Floor function compiles to a module that imports nothing, a `! time` function imports the clock, a `! reads` function imports a way to count rows. The prototype compiles functions over numbers, booleans and strings this way, and checks on every example that the imports equal the checker's effects and that the history is unchanged. It also packages the **whole runtime** as a WebAssembly component (16 MB, most of it a JavaScript engine) that gives the same effects as the runtime run directly on every example, and builds a **typed component for one program**, whose only imports are that program's effects: no clock, randomness, files or network. A Python host drives it through typed functions such as `room_reading("@hall", 16.0)`.
- Recommendation: keep the JavaScript runtime as the reference, make the host contract (and its WIT form) the stable boundary now, offer the runtime component to non-JavaScript hosts, and grow compilation to WebAssembly one construct at a time, guarded by the "same history" law. Constructors, lists, records and strings, built ones included, now compile, as WasmGC structs and arrays; closures are next.

## Contents

- [The boundary: language and host](#the-boundary-language-and-host)
- [Bring your own ticks](#bring-your-own-ticks)
- [Why WebAssembly fits](#why-webassembly-fits)
- [Mapping Floor onto WebAssembly](#mapping-floor-onto-webassembly)
- [What other systems do](#what-other-systems-do)
- [The prototype](#the-prototype)
- [What the prototype exposed](#what-the-prototype-exposed)
- [Ways to ship the implementation](#ways-to-ship-the-implementation)
- [What isn't covered yet](#what-isnt-covered-yet)
- [Next steps](#next-steps)
- [Sources](#sources)

## The boundary: language and host

Floor's [effects](effects.md) split into two groups ([foundations.md 3.4](foundations.md#34-effects-and-coeffects)): **coeffects** are what code *requires* from its context (facts, the clock, an actor), and **effects** are what it *asks for* afterwards (writes, spawns, messages, host effects). The tick handles all of them. Only some of them involve the host:

| What | Effect | Who handles it | Crosses to the host? |
|---|---|---|---|
| Facts as of the start of the tick | `reads` (coeffect) | The tick's snapshot | No: facts are the program's |
| The clock | `time` (coeffect) | The tick number | Only *when* a tick happens: the host decides |
| An actor's own state and tables | `state`, `reads` (coeffects) | The handler's draft | No |
| Insert, delete | `writes` | Buffered, applied at the end of the tick | No |
| Create actors | `spawns` | Buffered | No |
| Messages between actors | `sends` | Queued for the next tick | No (but the host can send them too) |
| `emit name(args)` | `emits` | Handed over after the tick commits | **Yes**: the host runs it |
| A failed `never` | (abort) | Throws the tick's requests away | Only as "this tick was rejected" |

So five things cross the boundary, and each belongs to one side:

| The host brings | The program offers |
|---|---|
| **Ticks**: when time moves | **Inputs**: the messages its actors understand |
| **Effects**: a handler for each `emit` name. What it has a handler for is what a program [may ask for](language.md#what-a-runtime-offers) | **Signals**: the queries it shows, whose answers change from tick to tick |
| (optional) **Budgets**: calls per evaluation (`stepLimit`), ticks per input, history kept | **Functions**: pure ones the host may call directly |

And the language makes five promises to every host, whatever the program:

1. A tick runs only when the host asks for one; between ticks nothing happens.
2. Messages from the host are delivered at the next tick, in the order they were sent.
3. Effects are handed over after their tick commits, never during it; a rejected tick hands over none.
4. The same program, given the same messages at the same ticks, makes the same history.
5. Facts, rules, checks and reactions are the program's: a host reads them (query, watch, why), never writes them.

Some things are deliberately **not** in the language, because only the host knows them:

- **Wall-clock time.** `now` is a tick count, not a time of day. A host that needs real time sends it in a message (`@thermostat <- reading(19.5, 1734300000)`), so it is an input like any other, recorded in the history and replayable ([how](#real-time-and-chance-are-input)). Making it an implicit effect would break promise 4.
- **Randomness.** Same reason: a host that wants dice sends a seed, in a message or as a fact. [`unstable_random`](language.md#the-standard-library) turns seeds into rolls, picks and shuffles, and the same seed gives the same ones, so a run with a seed in it can be replayed. The host decides where the seed comes from.
- **What is in scope.** Every program has the [prelude](language.md#the-standard-library). The host decides which libraries are there without an import: `env: []` for none, or a list such as `env: ["unstable_math"]`. The default, `JS_ENV`, is every library but `unstable_random`. Importing something the environment already has changes nothing, so a program that imports all it uses runs in any environment.
- **Where files are.** A program can [import from other files](language.md#imports-and-libraries), but Floor reads none itself. The host passes `compile`, `start` or `run` a `read(path)` that gives a file's text or `null`, and the program's own path as `file`, which imports are relative to. Without `read`, only libraries can be imported. A program's own component (`npm run component -- main.floor`) has the files it imports inside it. The component of the whole runtime loads one text, so a program loaded into that can import only libraries.
- **I/O of any kind.** Floor programs `emit` requests; the host decides which there are, and what `print`, `heater` or `save` mean. An `emit` of one it doesn't have is an error when the program is compiled for it. In a test the host can simply record them.
- **How long history is kept.** The runtime keeps every tick, which the playground and `why` need. A long-running service would keep a window, or write ticks to storage (ticks are already an event log). That is a budget the host should set.

`hostContract(prog)` derives the contract from a compiled program. `npm run floor -- examples/06-effects.floor --host` prints:

```
The host brings:
  ticks: call step() when time should move; at blocks run at ticks 1, 2, 7; the program reads the clock, so what a tick means shows in its answers
  effects: a handler for each
    print(text: String)   from Desk.lend, Desk.give_back, when
The program offers:
  inputs: messages, each delivered at the next tick
    @desk: lend(title: String, who: String), give_back(title: String)
  signals: queries that are shown, whose answers the host can subscribe to
    Desk.loan(_, title, who, due)
    busy_reader(who)
  functions:
    fee(days_late: Number)
    available(title) ! reads
The language guarantees:
  ...
```

Only what the program marks `pub` is offered: its own `pub` functions, and the messages its actors make public. Functions it imports are not passed on.

`--wit` prints the same contract as a [WIT](https://component-model.bytecodealliance.org/design/wit.html) world: the effects become an imported interface, and the inputs, clock, signals and pure functions become exported ones. It is what a WebAssembly component of the program declares to a host in any language ([below](#one-program-as-a-typed-component)). All seven examples' worlds parse with the reference WIT parser (jco), which generates typed bindings from them, such as `deskLend(actor: string, title: string, who: string)`. Types come from declarations and inference. An effect's arguments are typed as the type checker infers them over every `emit` of it, and a constructor's arguments over every place it is built. Numbers, strings and booleans map onto `f64`, `string` and `bool`; an actor crosses as its id (`type actor = string`); lists and options map onto `list<T>` and `option<T>`. A declared type becomes a WIT `enum` or `variant`, documented with its declaration, and a record a WIT `record`:

```wit
  /// type Power = Off | On(pct: Number)
  variant power { off, on(f64) }
  /// type Band = Cold | Cool | Comfortable | Warm
  enum band-type { cold, cool, comfortable, warm }
  /// {band: Band, power: Power}
  record advice-result {
    band: band-type,
    power: power,
  }
```

WIT puts an interface's functions and the types it uses in one namespace, so a type takes a `-type` suffix where a function has its name (`band` the function returns `band-type`). A constructor with several arguments carries a tuple. Floor's records have no names, but WIT's must, so a record is named after the first place it crosses: a parameter (`person`), a field, or a function's result (`advice-result`); records of the same fields and types share one, whatever the order of their fields. A record crosses only if its type says exactly which fields it has: `fn older(p) = p.age + 1` says only that `p` has an `age`, so `p` crosses as JSON, and a record going out with a field its type doesn't have is an error rather than a field quietly dropped. What has no single WIT type crosses as JSON (`type value = string`): a record that may have more fields, a function, a value that can be of several kinds, an undeclared parameter, and a type that contains itself (`type Tree = Leaf | Node(l, r)`), since WIT types can't be recursive.

## Bring your own ticks

Floor's tick is the *synchrony hypothesis* of Esterel and Lustre ([foundations.md Part 3](foundations.md#part-3-reactive-systems-time-and-effects)): computation within an instant takes no time, and an instant is whatever the environment says it is. For Esterel that is one activation of the reactive kernel by its host; for a UI framework it is one event; for a game it is a frame. Floor's runtime has always been shaped this way (`step()` is the only thing that advances time), so "bring your own ticks" needs no change to the runtime, only a few common answers to *when* to call `step()`:

| Driver | A tick happens… | Good for |
|---|---|---|
| `manual(rt)` | when the host calls `step()` | tests, scripted scenes, the playground's timeline |
| `onInput(rt)` | when input arrives; everything sent in one turn of the event loop shares a tick, then the ticks it causes run until no message is in flight | UIs, servers, devices: input-driven programs |
| `every(rt, ms)` | every `ms` milliseconds (idle ticks skipped unless asked) | games, simulations, polling |

A host can also stop when a query has an answer: `rt.runUntil("solved(x)", { maxTicks: 100 })` asks after each tick, and says whether it ended with a `match`, `idle` with nothing left to happen, at the `limit`, or `stopped`. Calling it again goes on from there.

How long a tick may take is the host's decision too. `searchLimit` is how many candidates a tick may try before it is [rejected](relation-roadmap.md#9-a-search-that-is-too-large), and `rt.search(query, { limit })` gives what was found within a limit, with `complete` to say whether that is everything.

Two choices in `onInput` matter:

- **Batching.** Inputs sent together are one tick, as React batches the state updates of one event. Two sensor readings that arrive together are seen together by every rule, and can't produce a flicker of half-updated state.
- **Settling.** A tick's messages are delivered at the next tick, so one input can cause a cascade. With `settle` (the default), the driver runs ticks until nothing is in flight before the host hears back, which is a synchronous language's "reaction runs to completion" and Stateflow's super-step. A cap (100 ticks per input) stops message loops, reported as an error like `run()`'s.

`at` blocks are scripted input tied to the tick count. In a host-driven program the tick count depends on how much input arrived, so `at` is for scenes and tests; [examples/07-embedding.floor](../examples/07-embedding.floor) has none, and its contract says it schedules nothing. Its readings come from the host; in the playground, the console is the host.

`tests/host.test.ts` checks that the same inputs give the same history whether they are stepped by hand or delivered by `onInput`, including a reading of 70°C that a `never` check rejects.

### Asking "what if?"

`rt.ask` answers [what a test could expect](language.md#questions), and what an expression is:

```js
rt.ask("line(item, cost)", { tick: 3 });                    // { cols: ["item", "cost"], rows: [...], tick: 3, worlds: 0 }
rt.ask("total() given { without line(\"tea\", _) }").value;  // the total, had there been no tea
```

For `given`, the program is run again from the start. It gets what this run got from outside, at the same ticks: `rt.send`, `rt.perform`, and ticks in which nothing was left to do. If nothing is left to happen in this run, it goes on until that is so there too, and otherwise to the tick this one is at. Its effects aren't passed to the host. If a host answers effects with messages, the other run gets the answers that this one got, whatever it asked.

It costs a compilation and one run for each world, at most 1,000 of them unless `worldLimit` says otherwise. `rt.why` and `rt.whyNot` take a `given` as well, and `rt.elsewhere(q)` gives the run they look at.

### Real time and chance are input

A program has no clock but the tick count and no dice but [`unstable_random`](language.md#the-standard-library), so the host brings both, as messages. The history then holds everything the program saw, and sending the same messages again gives the same history, however long either run took.

```floor
from unstable_random use pick

// at: milliseconds since 1970, from the host's clock. seed: anything the host won't repeat.
actor Door() {
  pub relation session(user: String key, since: Number)
  pub relation greeting(user: String key, text: String)
  pub on arrive(user: String, at: Number, seed: Number) {
    insert session(user, at)
    let hello is getOr(pick(["Hello", "Welcome", "Good to see you"], [seed, user]), "Hello")
    insert greeting(user, "{hello}, {user}")
  }
  // the host says what time it is, as often as the program needs to know
  pub on clock(at: Number) {
    for session(user, since), at - since > 30 * 60 * 1000 { delete session(user, since) }
  }
}
spawn @door is Door()
```

```js
const door = onInput(Floor.start(source)); // batches what arrives together into a tick
door.send("@door", "arrive", ["ana", Date.now(), crypto.getRandomValues(new Uint32Array(1))[0]]);
setInterval(() => door.send("@door", "clock", [Date.now()]), 60_000);
```

What follows from it:

- **Send the time with the event it belongs to**, not in a message of its own: `arrive(user, at, seed)` can't be read with another event's time.
- **Send a clock message only as often as the program can care**, here once a minute. Each is a tick in the history.
- **One seed goes a long way.** Put it in a list with what makes a draw different (`[seed, user]`), instead of sending one per draw.
- **Times can go backwards** when a machine's clock is corrected. A program that must not notice keeps the latest it has seen; a host can do the same before it sends.
- **To replay a run, keep the messages** and the ticks they arrived at. Nothing else came in.

`tests/host.test.ts` runs this program twice with the same messages and compares the histories.

## Why WebAssembly fits

WebAssembly (Wasm) is a portable, sandboxed instruction format with engines in browsers, Node, Deno, and standalone runtimes embedded from Rust, C, Go, Python, .NET and more. Five of its properties line up with promises Floor already makes:

| Wasm property | Floor promise it matches |
|---|---|
| **A module can only act through its imports**, and the imports are listed in the binary. There is no ambient I/O, clock or randomness. | Effects are tracked: what code can do is what it was given (`Ctx` in `interp.ts`). The import list *is* an effect row, checked by the sandbox instead of by the checker. |
| **No clock or scheduler of its own.** A module runs when its host calls an export. | Time moves only when the host calls `step()`. |
| **A deterministic profile** (Wasm 3.0): every instruction whose result could vary (NaN bit patterns, relaxed SIMD) has a specified deterministic default, for replay and consensus systems. | Determinism: same inputs, same history. |
| **Fuel**: an engine can charge a unit per instruction and stop a module that runs out. In wasmtime, fuel is deterministic, unlike time-based interruption. | Termination: a looping function fails its tick, not the host. Fuel turns "the interpreter's recursion limit" into a budget the host chooses. |
| **The component model and WIT**: typed interfaces between components and hosts in different languages, with imports and exports grouped into a *world*. WASI 0.3 (ratified June 2026) adds native `async`, streams and futures. | The host contract: what a program imports (effect handlers) and exports (inputs, clock, signals, functions). |

It does not fit everything. Wasm 1.0 has only numbers, so structured values need either linear memory and an encoding, or **WasmGC** (in Wasm 3.0, shipped in every major browser), whose immutable structs and arrays match Floor's immutable values closely. And a JavaScript host can already run Floor directly, so Wasm mainly helps hosts in *other* languages, untrusted programs, and anything that needs fuel or byte-for-byte determinism.

## Mapping Floor onto WebAssembly

Each construct has a natural place. The "status" column says what the prototype does.

| Floor | In WebAssembly | Status |
|---|---|---|
| Pure function | A function in a module with **no imports** | Built, for numbers, booleans, strings, actors, constructors, lists, records and functions |
| `! time` function | Imports `floor:time now() -> f64`: the coeffect is provided by the host | Built |
| `! reads` function | Imports `floor:reads count <rel>(bound, counted, args…) -> f64`: the runtime answers from the snapshot | Built for `p(x)`, `rel[k] == None`, `len([x for p(…)])` |
| Builtins with no instruction (`%`, `pow`) | Compiled into the modules that use them, so every host gets the same bits | Built |
| Recursion limit, termination | A call-depth global matching the interpreter's limit; fuel per call | Built |
| Constructors, lists, records | WasmGC structs and arrays of `anyref` | Built ([below](#constructors-lists-and-records-as-gc-values)) |
| Strings, built ones included | WasmGC arrays of UTF-16 code units | Built ([below](#strings-and-actors)) |
| Closures | WasmGC structs holding a typed function reference and the values they capture; a call is `call_ref` | Built ([below](#closures)) |
| Relations, rules | Either answered by the host (as `floor:reads` today), or compiled to loops over indexes in linear memory, the way Soufflé compiles Datalog to C++ | Not yet |
| `emit name(args)` | An import per effect name: the `effects` interface of the WIT world | Declared (`--wit`); built in the runtime component as one generic import |
| Inputs (messages) | Exported functions, one per message, or one generic `send` | Declared (`--wit`); built generically in the component |
| The tick | An exported `step()` the host calls | Built in the component |
| Shown queries | Exported functions returning the current answers | Declared (`--wit`); generic `query` built |
| `writes`, `spawns`, `sends`, `state`, rollback | Never leave the module: buffers the tick drains | Inside the component's runtime |

The last row is the point of the design: of Floor's seven effects, only `emits` ever leaves the sandbox. Writes, spawns and messages are requests the tick itself handles, so a compiled Floor program needs **one** outward import per effect name and nothing else.

## What other systems do

| System | What it does | What Floor can take |
|---|---|---|
| **Open Policy Agent** | Compiles Rego (a Datalog-like policy language) to Wasm with `opa build -t wasm`. The module exports entrypoints and an ABI version; built-ins with no Wasm version are imported from the host, which is told at load time which ones a policy needs. Data crosses as JSON in linear memory. | The closest precedent: a declarative logic language compiled to Wasm, with host built-ins as imports. Floor's `floor:reads` follows the same shape, and `floor:abi` exports the ABI version. |
| **Roc** | An application is pure; a *platform* (written in another language) provides every effect and drives the main loop. | Floor's host contract is a platform: the host provides ticks and effect handlers, the program stays deterministic. |
| **Elm** | `update` returns commands; ports carry values to and from JavaScript, as JSON. | `emit` is a command; the component's JSON boundary is a port. |
| **Extism, Shopify Functions, proxy-wasm** | Plugins as Wasm modules with a small host API, run under instruction or time budgets. | Per-call fuel set by the host; a plugin that can only compute and return requests. |
| **wasmtime** | Deterministic fuel, NaN canonicalization, and guidance for deterministic execution. | Fuel for the termination law; deterministic imports for the determinism law. |
| **Lua, SQLite** | Embedded through a small C API: the host owns the event loop, I/O and memory limits. | Keep the runtime's API small and the host in control of time and budgets. |
| **Esterel, Lustre** | The environment calls the reactive kernel once per instant. | The tick as an exported `step()`; the host decides what an instant is. |

## The prototype

Everything below is in the repository and tested.

### Host contract and drivers (`src/lang/host/`)

- `contract.ts`: `hostContract(prog)` derives the clock, inputs (per actor, and per class for actors made at run time, with declared types), effects (every `emit`, where it is written, and its arguments' types when they are literals), signals (shown queries with column types), functions (with their effects), and whether a tick can be rejected. `formatContract` prints it, `toWit` prints a WIT world. CLI: `--host`, `--wit`.
- `drive.ts`: `manual`, `onInput` and `every`, each a few lines over the public API, so a host with other needs can write its own.

### Functions compiled to WebAssembly (`src/lang/wasm/`)

- `encode.ts`: a dependency-free encoder for the Wasm binary format, so modules can be built wherever Floor runs, the browser included.
- `functions.ts`: `compileFunctions(prog)` compiles every function it can and says why it skipped the rest; `useWasm(prog)` instantiates the module and makes the interpreter call it. CLI: `--wasm`, `--wasm-out file.wasm`.

```
$ npm run floor -- examples/06-effects.floor --wasm
WebAssembly: 1453 bytes, 4 functions compiled
  fn fee(num) -> num   imports nothing: pure
  fn loans_of(str) -> num   imports floor:reads
  fn available(str) -> bool   imports floor:reads
  fn due_date() -> num   imports floor:time
  the host provides: floor:reads count Desk.loan(_,_,str,_); floor:reads count book(str,_); floor:reads count Desk.loan(actor,str,_,_); floor:time now
```

How it works:

- **Kinds, not types.** A small unification pass gives each parameter, local and result a kind: number (`f64`), boolean (`i32`), string (an array reference), actor (a struct reference), constructor (a struct reference), list (an array reference), record (a struct reference), function (a closure, held as an `anyref` and cast when it is called), or anything (`anyref`, for what is only stored, shown or compared and handed back). Annotations, literals, operators, patterns and relation column types all constrain it. Anything else (comprehensions, `self`, a builtin with no WebAssembly version used as a value) is reported: `squares: builds a list from a query`, `shouted: uses upper as a value, which has no WebAssembly version yet`.
- **Exactly the interpreter's answers.** A result that isn't finite traps, and the interpreter reports the error: `+`, `-` and `*` need one check for a whole formula, as nothing in it makes an infinity finite again. Only a host can pass one in, by calling the module itself. For that, Floor orders numbers totally with NaN first, so `<` compiles to `a < b or (a is NaN and b isn't)`, not to `f64.lt`. `min`/`max` follow the same order, `round` follows `Math.round` (including `-0`), and `clamp` uses `f64.min`/`f64.max`, which match `Math.min`/`Math.max` exactly.
- **Errors are the interpreter's.** A compiled function runs only when its arguments have the kinds it was compiled for. Anything that would be an error (division by zero, no match arm, too-deep recursion, `now` where there is no clock) traps, and the call is run again in the interpreter, which reports it in its own words at its own location. The only new error is running out of fuel, a budget the host sets.
- **Hooked in at one point.** `Interp.native` maps a function to its implementation elsewhere; `Interp.call` tries it first and falls back when it answers `undefined`. Rules, handlers, reactions and checks all call functions through it, so nothing else changed.

Measured on the examples: modules are 69 bytes (nothing compiled) to 6.8 KB. Every example compiles all its functions: `01-functions` 8 of 8 (`adder` returns a closure), `05-story` 2 of 2, `06-effects` 4 of 4, `07-embedding` 5 of 5. Most of a module that uses more than numbers is shared helpers (equality, showing values, joining lists, merging records, and the host's builders and readers). The module keeps only the ones its functions call and its host needs for the kinds that cross, so `06-effects`, whose functions take strings, is 1.2 KB, while the story, which shows constructors holding actors, is 6.1 KB. A module of numbers alone carries no helpers, and stays a few hundred bytes.

### Constructors, lists and records as GC values

`fn feel(mood, event)` from the story compiles to a module that imports nothing:

```
$ npm run floor -- examples/05-story.floor --wasm
WebAssembly: 6086 bytes, 2 functions compiled
  fn feel(ctor, ctor) -> ctor   imports nothing: pure
  fn describe(ctor) -> str   imports nothing: pure
```

- **One shape for every constructor.** A constructor value is an immutable struct: an `i32` tag, then its fields. Every struct extends one holding only the tag, so code reads the tag of any constructor value, and the number of fields alone decides a struct's type (WasmGC types are structural: `Some(x)` and `Angry(at)` share one).
- **A field holds anything.** Floor lets `Some` hold a number in one place and a constructor in another, so a field is an `anyref`: a boxed `f64`, a boolean as an `i31ref`, or a reference to a string, an actor, a list, a record, another constructor, or a value of the host's (a function), which the module can hold and return but never open. `feel` builds `Angry(by)` around an actor, and the host gets the very same object back. Reading a field as a number casts it; a failed cast traps, and the interpreter takes over, as with any other error.
- **Patterns test before they cast.** `Some(Circle(0))` checks that the field is a constructor, then its tag, then that its field is a number equal to 0, each only if the last matched. Literal, constructor, variable and wildcard patterns nest; guards work as before.
- **Equality as Floor's, decided when it runs.** `==` between constructors calls a generated function that compares tags and then fields, by what each value turns out to be. Inside a constructor, Floor compares by key, so `One(NaN) == One(NaN)` is true and `One(-0) == One(0)` too, though `NaN == NaN` is false; the function does the same. Only two host values (two functions) are left to the interpreter.
- **The host builds and reads values through exports.** The module exports a maker for each constructor (`floor:new Circle`), boxing functions, a kind reader and field readers, so the adapter turns a Floor value into a struct and back. A module of numbers and booleans alone has none of this, and is still WebAssembly 1.0.

Lists and records came next, on the same `anyref`s:

```
$ npm run floor -- examples/01-functions.floor --wasm
WebAssembly: 6779 bytes, 8 functions compiled
  fn length(list) -> num   imports nothing: pure
  fn birthday(rec) -> rec   imports nothing: pure
  ...
  fn adder(num) -> fn   imports nothing: pure
```

- **A list is an array of `anyref`.** `[x, ...xs]` and `xs ++ ys` build a new array (`array.new_fixed`, then `array.copy`), never change one, so Floor's values stay immutable though WasmGC arrays are mutable. A list pattern checks the length (`==` without `...rest`, `>=` with it), then each item the way a field is checked; `...rest` is a slice. `len(xs)` is `array.len`.
- **A record is two arrays.** Its field names, as strings, and their values, in the order the interpreter keeps them, so a record that comes back prints the same. `{...r, x: 1}` merges as the interpreter does: `r`'s fields in their order with the new values, then the new names. `r.x` searches the names; on a constructor it finds the field by tag and name. A missing field traps, and the interpreter reports it.
- **Equality is by key, as for constructors.** Two lists are equal if they are as long and each item is; two records if they have the same names and equal values, in any order.
- **What doesn't fit falls back.** A match with list and constructor arms (`[x] => …, One(x) => …`) needs one scrutinee to be of two kinds, which the kinds don't express; it is skipped with "mixes lists and constructors".

### Strings and actors

Strings came last, and with them the story's `describe` (`Angry(at) => "angry at {at}"`) and `01-functions`' `greet`:

- **A string is an array of UTF-16 code units** (`(array (mut i16))`), as a JavaScript string is, so `len`, `<` and `==` give the interpreter's answers by comparing code units (`<` puts the halves of characters above U+FFFF last), and `"{x}"`, `++` and `+` with a string build new arrays. A string constant is an immutable global, made once when the module is instantiated. Strings used to be interned ids, which gave `==` and nothing else.
- **An actor is a struct holding its id.** Two actors are equal if their ids are, `@ana` is a constant, `One(@ana)` a pattern, and `"{at}"` shows `@ana`. The host gets back the very object it passed in. Only functions the interpreter made are left as host values ([closures](#closures)).
- **Values are shown as the interpreter shows them.** A generated `floor:show` writes any value as `show` in values.ts does: constructors, lists and records with their contents, strings quoted as `JSON.stringify` quotes them (escapes, `\u001f`, lone surrogates as `\ud83d`), and numbers. A whole number is written exactly; any other is rounded to six decimals, as `show` rounds it (`Math.round(x * 1e6) / 1e6`). Both are exact without JavaScript's own number formatting: a whole number below 2^53 has an exact decimal form, and a rounded one has at most 15 significant digits, which a double always prints back the same. Past that (a whole number of 2^53 or more, or 10^9 or more with a fraction), the module traps and the interpreter prints it.
- **Which `++` is which is decided once every kind is known.** `a ++ b ++ ""` joins strings, `xs ++ [x]` lists; if nothing says, it is a list.
- **The host copies strings in and out**, a code unit at a time through exports. That is slow for long strings; JavaScript's string builtins for WebAssembly (`wasm:js-string`) would make it free in JavaScript hosts, and a component's `string` does it for others.

Two more tests guard it: 8,000 calls on random nested values whose fields hold the numbers floating point gets wrong (NaN, -0, infinities), and 6,000 whose fields mix numbers, strings, booleans and constructors under literal patterns and `==` across kinds. Every answer equals the interpreter's, with no fallbacks; the story, the thermostat and a constructor-heavy program give the same history either way. For lists and records, 16,000 calls on random nested lists, records and constructors (rebuilt with their fields in reverse order to test equality) match the interpreter: each call whose arguments have the kinds the function was compiled for is answered by the module, unless the interpreter would report an error, and then the module traps and the interpreter reports it. For strings, 30,000 calls build, show, join, measure, order and match strings with escapes, emoji and lone surrogates, numbers that floating point prints badly (`0.1 + 0.2`, `1e-7`, `999999999.9999999`, `5e-324`), actors, and values nested in lists, records and constructors. Every answer equals the interpreter's, and every fallback is an error the interpreter reports or a number too large to print exactly. The story's functions run with no fallbacks. The modules validate in wasmtime too. (wasmtime-py can't yet pass GC references into a plain module, so only functions of numbers run there: see [closures](#closures).)

### Closures

Functions are values in Floor, and most code that uses them passes a lambda to `map`, `filter` or `fold`, or returns one. They compile now, so every function in the examples does:

```
fn scale(k) = (x) => x * k
fn pipeline(k) = [inc, scale(k), (x) => x - k]
fn run(k, x) = fold(pipeline(k), x, (acc, f) => f(acc))
```

- **A closure is a struct.** It holds the id of its source, a text that tells it from others (a function's name, or how a lambda is written), what is shown of it, the values it captured, as a list of `anyref`, whether it is a built-in function, one with a name or a lambda, and a typed reference to its code. Its code takes the captured values and its arguments, each an `anyref`, and returns an `anyref`. There is one struct type for each number of parameters, and all of them extend one base struct, so a call casts to the struct for its number of arguments and calls through `call_ref`. A value that isn't a closure taking that many arguments fails the cast, and the interpreter reports the error.
- **A lambda is a function of its own.** It unpacks what it captured, unboxes its arguments to the kinds its body uses them as, and starts like every compiled function, with the depth check and a unit of fuel. So calls through lambdas count toward the depth limit as the interpreter counts them: one level per call of a closure. What a lambda's parameters are is decided by its body, and what nothing decides is `anyref`. `ref.func` needs the function to be declared in the module, which one declarative element segment does.
- **A named function used as a value** (`map(xs, double)`, `[inc, ...]`) is a closure of a small function that unboxes the arguments and calls it. That small function has no prologue of its own, because the function it calls has one.
- **`map`, `filter`, `fold`, `count`, `any`, `all`, `find` and `sortBy` are loops in the module.** Each calls the function on the items in order, as builtins.ts does, and a callback that returns something other than a boolean, where one is needed, traps. `sortBy` computes every key first, then runs a stable merge sort. JavaScript's sort is stable too, so the two give the same list.
- **Values are ordered as values.ts `compare` orders them.** Kinds come first: booleans, numbers, strings, actors, constructors, lists, records, functions. Within a kind, numbers come NaN first, strings by Unicode number, actors by id, lists item by item and then the shorter first. Constructors go by their place in the declaration, then by field: their tags are numbered in that order, so comparing two is comparing two integers. Functions go by kind (built-in ones, those with a name, lambdas), then by their text, then by what they captured. Two records trap and the interpreter orders them, as it does for two of the host's values, and for actors whose names end in a number.
- **Builtins with a WebAssembly version and a fixed number of arguments are values too** (`abs`, `floor`, `ceil`, `sqrt`, `round`, `len`, `pow`, `clamp`): `map(xs, abs)`, `sortBy(xs, len)`, `fold(xs, 1, pow)`. Each is a closure of a small function that unboxes its arguments and does what a call of the builtin compiles to. `len` takes a string or a list, as any array. A builtin that comes out is the interpreter's own `Builtin` object. It is equal to itself and not to a function of the same name (`key` tells `<builtin abs>` from `<fn abs>`), so a closure records which kind it is. `min` and `max` take any number of arguments, which no one closure type does, and other builtins have no WebAssembly version yet. Both stay in the interpreter.
- **Equal and shown as the interpreter does.** Two closures are equal if their names are, or for lambdas, if they are written the same and captured equal values (`key` in values.ts). A function is shown as its name, and a lambda as `<fn lambda>`. A function of the host's compared with a closure is left to the interpreter.
- **A closure that comes out is the interpreter's, and runs in the module.** A lambda the module returns becomes an interpreter `Closure` of its source and the values it captured, decoded. The interpreter calls it through `floor:apply`, so it runs in the module, and a closure passed back in is the module's own struct again. A named function comes back as the program's own function.
- **A lambda the interpreter made isn't called by the module.** It is held, as any value of the host's is, and handed back untouched. A call of it traps, so the interpreter runs that function. A parameter that is only ever called (kind `fn`) sends such a call to the interpreter before it starts. Calling it from the module would need an import that calls back into the interpreter. That would make the module re-entrant, and would add the interpreter to the module's imports, so it isn't done.
- **Effects belong to the function that makes the lambda.** A lambda that reads facts adds `floor:reads` to the module, so `fn later() = () => now` imports `floor:time`, though calling `later` reads no clock. This is conservative, and the effect row stays a bound. When a lambda runs, it reads its caller's facts and clock, as in the interpreter.

The closure program in the tests (a pipeline of closures, captured tags and limits, every higher-order builtin, `sortBy(xs, abs)`) gives the same history with and without WebAssembly. Every function and every lambda in it runs in the module, with no fallbacks. 27,000 calls compare with the interpreter. They make closures, capture values, pass closures in and out, call them, nest them (`nested(n)(a)(b)`) and show and compare them, with arguments of mixed kinds; every answer agrees. 24,000 more sort lists of every kind of value (NaN, -0, infinities, strings, actors, constructors, nested lists, functions, records), call builtins as values and compare them. Every answer agrees, and the only calls the module gives back are those that compare two records. In wasmtime, functions of numbers that run closures and sorts inside (`total(map([1, 2, 3], scale(k))) + run(k, 10) + …`, and a sort of one value of each kind) give the interpreter's answers. That checks `call_ref`, the element segment and the order in an engine that isn't V8.

### The whole runtime as a component (`component/`)

`component/wit/runtime.wit` is a program-agnostic world: the host imports `effect(name, args, tick)`; the component exports `load`, `contract`, `send`, `step`, `idle`, `now` and `query`, with values as JSON. `component/runtime.ts` adapts the embedding API to it. `npm run component` bundles the runtime with rolldown and builds a component with componentize-js, which compiles it together with SpiderMonkey. `npm run component -- --check` then loads the component as another host would (through jco's transpiler, so it runs through its imports and exports) and runs every example through it:

```
same  01-functions.floor: 0 effects, at tick 0
same  02-logic.floor: 0 effects, at tick 0
same  03-reactive.floor: 6 effects, at tick 7
same  04-objects.floor: 3 effects, at tick 6
same  05-story.floor: 20 effects, at tick 8
same  06-effects.floor: 6 effects, at tick 7
same  07-embedding.floor: 2 effects, at tick 0
```

Compile errors, query errors, and messages refused by a handler's declared types (with the sender blamed) all cross the boundary as they should. The component is 16 MB; the bundled runtime is 366 KB of that, the rest is the engine. jco is fetched with `npx` rather than added as a dependency, since it is large and only this script needs it.

### One program as a typed component

`npm run component -- examples/07-embedding.floor` builds the program's own component, `dist-component/embedding/embedding.wasm`, whose world is the one `--wit` prints:

```wit
interface types { variant power { off, on(f64) }  enum band-type { ... }  type actor = string; ... }
interface effects {                       // imported: the host's side
  heater: func(room: string, power: power);
  notify: func(arg1: string);
}
interface inputs {                        // one function per message of each class
  room-reading: func(actor: actor, c: f64) -> result<_, string>;
  room-set-target: func(actor: actor, c: f64) -> result<_, string>;
}
interface clock { step: func() -> tick; idle: func() -> bool; now: func() -> s32; }
interface signals { heat: func() -> list<tuple<string, f64>>; feels: func() -> list<tuple<string, band-type>>; }
interface functions { fahrenheit: func(c: f64) -> result<f64, string>; band: func(c: f64) -> result<band-type, string>; ... }
```

- **One plan, two outputs.** `witPlan` lists every function of the world with what it stands for in the program (an effect, a class's message, a shown query, a function) and its WIT types. `toWit` prints it; `host/typed.ts` implements it over the runtime. The build bundles that with the program, compiled while the component is made, so a host never waits for the compiler.
- **It brings its own characters.** The engine has no `Intl`, which Floor [takes text apart](language.md#text) with, so `component/intl.ts` puts `unicode-segmenter` in its place. `tests/component.test.ts` runs the component's code without `Intl`, and compares the two.
- **Nothing reaches the host before it asks.** The runtime starts at the first `clock.step()`, which runs tick 0, so the component makes no calls to its host while it is being made (componentize-js snapshots initialisation) or loaded.
- **Declared types are the host's types.** `emit heater(room, On(pct))` reaches a JavaScript host as `{ tag: "on", val: 50 }` and a Python one as `50.0` (or `None` for `Off`); `band(22)` returns the enum case `"comfortable"`, and `advice(18, 21)` the record `{ band: "cool", power: { tag: "on", val: 75 } }` (in Python, an object with `.band` and `.power`). A value going out that doesn't fit its type is an error, not a guess, and a case the host sends that the type doesn't have is refused by name.
- **Inputs are checked at the boundary.** A message's argument types are its handler's declared types, so a Rust or Python host can't send a string where a Number is declared. An actor that doesn't exist, or is of another class, is the input's `result` error.
- **No capabilities the program doesn't use.** The components are built with every WASI feature disabled. `jco wit` on the component lists its imports: `floor:embedding/types` and `floor:embedding/effects`, nothing else. The sandbox enforces the [boundary](#the-boundary-language-and-host) for the whole program: it can compute and ask its host to act, and nothing more. The generic runtime component is built the same way, and imports only `floor:runtime/host`.

`-- --check` loads the component through jco, runs the program's own script (its `at` blocks) and reads every signal, and compares effects and answers with the same world implemented in-process. All seven examples match.

`component/hosts/thermostat.py` is a host in Python, using wasmtime. It links two Python functions as the `effects` interface, and nothing else, then drives the thermostat:

```
$ python component/hosts/thermostat.py dist-component/embedding/embedding.wasm
  host: heater in the hall set to 50%
  host: heater in the study off
tick 0: start
  host: notify 'study: 23°C (73°F)'
  host: heater in the hall set to 100%
  host: heater in the study set to 50%
  host: notify '2 rooms are heating'
tick 1: the hall cools to 16°C, the study asks for 23°C
  program: heat = [('hall', 100.0), ('study', 50.0)]
  program refused a reading for @cellar: @cellar is not a Room
tick 2: a broken sensor reads 75°C (rejected by a check)
  program: heat = [('hall', 100.0), ('study', 50.0)]  fahrenheit(21) = 70.0
  program: feels = [('hall', 'cool'), ('study', 'comfortable')]  band(22) = comfortable
  program: advice(18, 21) = band cool, power 75.0
host's heaters: {'hall': '100%', 'study': '50%'}
```

The Python file knows nothing about Floor, and the component nothing about Python: they meet at the WIT world.

### Tests

- `tests/wasm.test.ts`:
  - **Law: compiled functions give the same history.** Every example, plus a program built to exercise the compiler (reads, time, strings, recursion, division by zero), runs with and without WebAssembly, and every tick's facts, actors, messages, effects and errors must match.
  - **Imports are the effect row.** For every compiled function in every example, the import modules it reaches equal the checker's inferred effects; a module of pure functions has an empty import section.
  - **A differential fuzz**: 300 random functions over numbers and booleans, each called at 50 inputs drawn from `0, -0, ±0.5, ±2.5, 1e308, ±Infinity, NaN, 0.49999999999999994, …`. Over 10,000 answers are compared with `Object.is`; every trap must be a case where the interpreter reports an error.
  - **Constructors**: a constructor-heavy program (shapes, options, moods holding actors) under the same-history law; 8,000 calls on random nested values with tricky numbers in their fields, and 6,000 with fields of mixed kinds; host values passed through untouched; and a module without constructors staying WebAssembly 1.0.
  - **Lists and records**: a program whose actors keep a list and a record in their state, under the same-history law with every function compiled and no fallbacks; 16,000 calls on random nested values through list patterns, `...rest`, `++`, spreads, field reads and `==`.
  - **Function values**: a program of closures (pipelines, captured state, every higher-order builtin, `sortBy` by a builtin) under the same-history law, every lambda in the module and no fallbacks; 27,000 calls that make, capture, pass, call, nest, show and compare closures; 24,000 that sort values of every kind and use builtins as values; a closure crossing to the interpreter and back, keeping what it captured, as the same object; a lambda the interpreter made, held and never called; and calls through lambdas at the depth limit.
  - **Strings and actors**: the story with both its functions compiled and no fallbacks; 30,000 calls on random strings (escapes, emoji, lone surrogates), awkward numbers, actors and nested values through interpolation, `++`, `+`, `len`, `<`, `==`, string and actor patterns, each answer equal to the interpreter's.
  - Fuel, the recursion limit at the same depth, contexts without a clock or facts, and the reasons for skipping.
- `tests/host.test.ts`: the contract of two examples, WIT names and output, batching and settling in `onInput`, the loop cap, `every` with fake timers, the same history whichever driver is used, and the typed world in-process: its plan, tick 0 at the first step, typed and checked inputs, signals, functions and their errors; declared types as enums and variants in both directions, actors as ids, lists and options; records as WIT records, named and shared by shape, with exactly their fields; and JSON for recursive types, open records and values of several kinds.
- `npm run component -- --check` (with or without a program): the components themselves, as described above. Not part of `npm test`, since it fetches and runs componentize-js. There, `tests/component.test.ts` only runs the code that goes into one.

## What the prototype exposed

1. **The sandbox can check the effect system.** Imports and inferred effects agree on every example. That makes the effect checker's claims independently checkable: whatever the checker says about a function, a module that imports nothing *cannot* read facts or the clock.
2. **Host math is a determinism risk (fixed for `%` and `pow`).** They have no Wasm instruction, so the prototype imported them from the host. `%` (fmod) is exact everywhere, but ECMAScript leaves the last bits of `Math.pow` to the engine: Node's differs from fdlibm's for about 3 in 100 random arguments. Both are now compiled *into* the module (`wasm/math.ts`), and the interpreter uses the same `pow` (`core/pow.ts`) instead of `Math.pow`. `tests/pow.test.ts` compares the two bit for bit. `sqrt` is exact in IEEE, so it is safe. Any future `log`, `exp` or trigonometry needs the same treatment.
3. **Most real functions need structured values, and function values.** Constructors, lists, records, strings and closures compile now. WasmGC structs and arrays of `anyref` fit Floor's untyped values well, at the cost of boxing numbers in them. Closures fit too: typed function references and `call_ref` are just what a closure needs, and one struct type per number of parameters keeps each call to a cast and an indirect call. Typed fields and items (unboxed `f64`) are a possible optimisation where declarations say what they hold.
4. **Strings want a better boundary.** Strings are now WasmGC arrays of UTF-16 code units, which build and compare exactly as JavaScript's do, but a JavaScript host copies each one in and out a code unit at a time. JavaScript's string builtins for WebAssembly would remove the copy; another host would use the component model's `string`. Showing a number exactly needed no host help, because Floor's `show` rounds to six decimals: had it printed shortest round-trip digits, as JavaScript does, the module would need an algorithm such as Ryū, or an import from the host, and the import would make printing a host's choice.
5. **`at` blocks and host-driven time are different things.** In a program driven by input, `at 3` means "after the third burst of input", which is rarely what anyone means. The contract now reports scheduled ticks so a host can see them; a later step could let a program say it is host-driven and warn on `at`.
6. **A checker gap, found while testing the component (fixed).** `fn f(x) = y` compiled: an unknown name in a function body was reported only when the function ran. Now unknown names and constructors are compile errors everywhere: in functions, handlers, reactions, scenes and the comprehensions inside them (`semantics/names.ts`).
7. **A typed boundary needs typed programs.** Declared types cross as variants, records as records and actors as ids, but only where the program says what they are. The story example's world was mostly JSON: its handlers and functions took undeclared parameters (`on experience(event)`, `fn feel(mood, event)`), and success typing can't say more than "anything" about those. Declaring them (`on experience(event: Event)`, `Angry(at: Character)`) was all it took: its world now has no JSON at all, and its typed component gives the same history. A program meant to be embedded has a reason to declare its boundary that a script doesn't: the declarations become the host's API. Records need one more thing, a name, which the plan takes from where a record first crosses; a way to name a record type in the language (`type Person = {name: String, age: Number}`) would let the program choose it.
8. **Bindings differ in how strict they are.** jco's JavaScript bindings turn a string passed for an `f64` into NaN instead of refusing it, and return a list of numbers as a `Float64Array`. wasmtime's Python bindings return a `result`'s error as a value rather than raising it, and leave a variant or result untagged when its cases differ in Python type: `power` arrives as `None` or `50.0`, `result<f64, string>` as the number or the error, but `result<band-type, string>`, both strings, as `Variant(tag='ok', payload='comfortable')`. The host in `component/hosts/` has a two-line `ok()` for it. The WIT world is the contract; each host language's bindings decide how it feels, which is worth a line in each host's guide.
9. **The sandbox is complete only if the build says so.** componentize-js adds WASI imports (clocks, random, stdio, HTTP for `fetch`) by default, and the first component imported `wasi:http`: a Floor program could not use it, but a host had to provide it. Disabling them all costs nothing, and makes the component's import list exactly the program's effects.
10. **Recursive declared types didn't check (fixed).** `type Tree = Leaf | Node(l: Tree, r: Tree)` with `fn mirror(t: Tree): Tree` failed with "Argument 't' of mirror is declared Tree, but r could be Tree": declared types were expanded a fixed depth and then cut off to "anything", so a value one level down no longer fit the declaration. Now the cut keeps the declared type's name (`Ty.named`), which `within` and `meet` expand when they need to, assuming a pair they are already deciding (as is usual for recursive types); and a constructor built with a declared field holds that field's declared type, so recursive values stay finite.
11. **History is unbounded.** A host embedding Floor in a long-running service needs to choose how many ticks to keep. `why` explanations and `prev` and `once` need different amounts, which makes this a real design question rather than a setting.
12. **The interpreter's depth limit isn't its only one.** It stops at 3,000 nested calls, but its JavaScript stack can run out first. Through lambdas, each call costs more stack. In a test, `down(1000)` (2,000 calls deep) ran out of stack, and so did `down(400)`, though `down(500)` didn't: it depends on what the JIT has compiled. The module counts the same 3,000 levels and reaches them, so near that depth a compiled function can answer where the interpreter reports "Recursion too deep". The interpreter is the one that isn't deterministic there. **Mostly fixed:** a tail call takes the place of its caller in both, and both count calls against one budget (`stepLimit`), so a loop stops at the same call. Only calls that wait for a result are still limited by the stack. An explicit stack would settle those too.

## Ways to ship the implementation

| Option | What it is | Size and speed | Effort | When |
|---|---|---|---|---|
| **A. The JavaScript runtime, as is** | `import { Floor }`, in Node, Deno, Bun and browsers | 366 KB bundled, JIT speed | Done | JavaScript hosts: today |
| **B. The runtime as a component** | componentize-js packages the same code with SpiderMonkey, for any program or, typed, for one | 16–18 MB, interpreted JS (startup is snapshotted) | Built, both | Hosts in other languages, plugins, servers and edge runtimes: now, while the design moves |
| **C. Compile programs to Wasm** | Functions first (built), then structured values with WasmGC, then rules as specialised loops | Hundreds of bytes to kilobytes, native speed | Incremental | Untrusted or hot code; a step at a time, each step guarded by the "same history" law |
| **D. Port the runtime to Rust (or Zig), compiled to Wasm** | One small, fast implementation for every host | ~1 MB, fast | Large | Once the semantics settle; the laws and examples become its conformance suite |

They combine: B now (one implementation, every host, the reference semantics), C growing underneath it (compiled functions already plug into the same runtime through `Interp.native`), and D only if B's size or speed becomes the problem. The JavaScript runtime stays the reference, and the laws (`tests/laws.test.ts`, the compiled-function law, the component check) are what any other implementation has to pass.

## What isn't covered yet

The prototype stops here. This is what it leaves open, so later work can pick it up. Each entry falls back to the interpreter or is a known limit; none of them changes what a program does. Numbers in brackets refer to the [next steps](#next-steps).

**Functions the module leaves to the interpreter** (each skip says why, through `--wasm`):

- Calling a lambda the interpreter made. The module holds it and hands it back, but a call needs an import that calls back into the interpreter, which makes the module re-entrant [5e].
- `<`, `>`, `min` and `max` on values other than numbers and strings. `floor:compare` exists now, so this is mostly inference and codegen [5e]. `min` and `max` as values need a closure that takes any number of arguments.
- The string and list builtins (`upper`, `split`, `join`, `take`, `drop`, `reverse`, `sort`, `unique`, `range`, `zip`, `keys`, `get`, `getOr`, `sum`, `show`, `typeOf`, …), and the one-argument `count`, `any` and `all` [5e].
- Comprehensions other than `len([x for p(...)])`, lookups other than `rel[k] == None`, `self`, destructuring `let`, and patterns on computed values.
- One variable used as two kinds: a match with both list and constructor arms, or a lambda whose arms unify a list with its items. Kinds are not types. A sum kind, or a pass of the type checker's own types, would cover these.

**Known limits of what compiles:**

- Two records can't be ordered in the module (their keys print numbers with JavaScript's formatting), and a number of 2^53 or more can't be shown. Both trap, and the interpreter answers.
- A lambda's effects count for the function that makes it, so the effect row is an upper bound.
- A JavaScript host copies strings in and out one code unit at a time (`wasm:js-string` would remove the copy), and numbers in fields and items are boxed. Typed fields, where declarations say what they hold, are an optimisation left out.
- The interpreter's own stack can run out before its depth limit, where the module doesn't (finding 12) [8].

**Not started:** rules compiled to WebAssembly [9]; history retention as a host budget [7]; a second runtime against the laws [10].

## Next steps

Smallest first. Each is independent unless it says otherwise.

| # | What | Gives | Cost |
|---|---|---|---|
| 1 ✓ | Report unknown names in function bodies at compile time, and recursive declared types | Fixes the gap found in 6 | S |
| 2 ✓ | Compile `%` and `pow` into the module instead of importing them; export an ABI version global (`floor:abi`) | Determinism across hosts (2); OPA-style versioning | S |
| 3 ✓ | Wall-clock time and randomness as documented inputs, with an example | Clear guidance for hosts | S |
| 4 ✓ | Per-program typed components: each message, watch, function and effect a typed function | A host in Python gets `room_reading("@hall", 16.0)` instead of `send(...)` | M |
| 4b ✓ | Declared types as WIT enums and variants; actors as their id; lists and options | Less JSON at the boundary (7) | S–M |
| 4c ✓ | Records as WIT records; declare the story example's boundary | The rest of the JSON (7) | S |
| 5 ✓ | Constructors with WasmGC | `feel`, `band`, `area`, options compile (3) | M |
| 5b ✓ | Lists, records and strings with WasmGC | The rest of the typical function (3, 4) | M |
| 5c ✓ | Closures with WasmGC: lambdas, function values, `map`/`filter`/`fold` and the other higher-order builtins | Every function in the examples compiles (3) | M |
| 5d ✓ | `sortBy`, and builtins as values | Floor's order on values in the module | S |
| 5e | Calling a lambda the interpreter made (a re-entrant import); `<` and `min`/`max` on any values, with the same order; the string and list builtins (`upper`, `split`, `take`, …) | The last functions the module leaves to the interpreter | S–M |
| 6 | Declared host effects (`effect print(msg: String)`, [effects.md step 4](effects.md#next-steps)) | The `effects` interface gets real types; tests can handle effects | S–M |
| 7 | History retention as a host budget | Long-running hosts (11) | M |
| 8 | Fuel for the interpreter too, so both backends share one termination budget | The termination law stated in one place | S–M |
| 9 | Rules compiled to Wasm: a stratum's semi-naive loop over indexes in linear memory | Small, fast, sandboxed programs, the OPA model | L |
| 10 | A Rust runtime, against the laws as a conformance suite | Option D | L |

## Sources

- [WebAssembly 3.0 announcement](https://webassembly.org/news/2025-09-17-wasm-3.0/) (September 2025): GC, 64-bit memory, exception handling, the deterministic profile.
- [WASI 0.3](https://bytecodealliance.org/articles/WASI-0.3) and [wasi.dev releases](https://wasi.dev/releases): native async in the component model, ratified June 2026.
- [The component model and WIT](https://component-model.bytecodealliance.org/design/wit.html).
- [Wasmtime: deterministic execution](https://docs.wasmtime.dev/examples-deterministic-wasm-execution.html) and [interrupting execution with fuel or epochs](https://docs.wasmtime.dev/examples-interrupting-wasm.html).
- [Open Policy Agent: WebAssembly](https://openpolicyagent.org/docs/wasm): Rego compiled to Wasm, host built-ins as imports, ABI versions.
- [jco](https://github.com/bytecodealliance/jco) and [ComponentizeJS](https://github.com/bytecodealliance/ComponentizeJS): JavaScript to and from components.
- [wasmtime-py](https://github.com/bytecodealliance/wasmtime-py): the Python embedding of wasmtime, with the component model.
- [Roc](https://www.roc-lang.org/) (platforms and applications), [Elm ports](https://guide.elm-lang.org/interop/ports.html), [Extism](https://extism.org/).
- Gérard Berry, *The Esterel v5 Language Primer* (2000), on the reactive kernel and its host.
- Herbert Jordan, Bernhard Scholz and Pavle Subotić, *Soufflé: On Synthesis of Program Analyzers* (CAV 2016), on compiling Datalog to specialised code; see [souffle-lang.github.io](https://souffle-lang.github.io/).
