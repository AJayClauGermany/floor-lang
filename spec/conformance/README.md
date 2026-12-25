# Conformance cases

Each `.floor` file here is a program and what is to be observed of it. The cases know nothing about any runtime, so one written in any language can be tested with them.

## A case

A case is a program, followed by a comment that starts with `/* expect` and holds JSON:

```
relation p(x)
never "p is small" if p(x), x > 5
at 1 { insert p(6) }
at 2 { insert p(1) }
/* expect {
  "about": "A tick that breaks a 'never' is rejected.",
  "rules": ["check.never", "check.rejected"],
  "at": {
    "1": {"rejected": true, "never": ["p is small"], "facts": {"p": []}},
    "2": {"rejected": false, "facts": {"p": [[1]]}}}
} */
```

**Only what is named is compared.** So a case says what it is about and nothing else.

| | |
|---|---|
| `about` | What it shows, in a sentence |
| `rules` | The [rules](../README.md#rules) it is for. The case is as settled as the least settled of them. None can be open |
| `at` | What to observe of a tick, by its number, or `last` |
| `last` | The number of the last tick |
| `ended` | `idle` if nothing is left to happen, `stopped` if there was no good state to go on from, `limit` if it reached the last tick it may run |
| `tests` | Whether each `test` block passes |
| `error` | The program is refused: see below |
| `input` | Messages from the host: `{"tick": 2, "to": "ana", "message": "hi", "args": []}` |
| `files` | Files that it can import, by path |
| `ticks` | The last tick that may run, 50 if it doesn't say |

Of a tick:

| | | Compared |
|---|---|---|
| `rejected` | Whether it was | |
| `facts` | Rows by relation: `{"p": [[1], [2]]}`. An actor's are `Class.field` and `Class.table`, with the actor first | In any order |
| `undefined` | Those that are neither true nor false, the same way | In any order |
| `messages` | Those that arrived, each with some of `to`, `message`, `args` and `outcome`, which is `handled`, `failed`, `refused`, `not understood` or `no such actor` | In order |
| `effects` | Each as its name and its arguments: `["print", "hi"]` | In order |
| `never`, `warn` | The messages of the checks that had an answer | In any order |
| `shown` | For each `show` in source order: `{"value": 3}`, `{"rows": [[1]], "cols": ["x"]}` where `cols` can be left out, `{"error": true}`, or `null` to skip it | Rows in any order |

### Values

Numbers, texts, booleans and lists are as in JSON. The others are objects with one of these keys:

| | |
|---|---|
| `Rect(1, 2)`, `None` | `{"ctor": "Rect", "args": [1, 2]}`, `{"ctor": "None", "args": []}` |
| `{a: 1}` | `{"record": {"a": 1}}` |
| `@ana` | `{"actor": "ana"}` |
| A function with a name | `{"fn": "double"}` |
| What JSON has no number for, which a rule about numbers forbids | `{"number": "Infinity"}`, `"-Infinity"` or `"NaN"` |

### Programs that are refused

```
fact p(1)
rule q(x, y) if p(x)
/* expect {
  "about": "Each name gets a value from some item.",
  "rules": ["query.bound"],
  "error": {"line": 2, "replace": "if p(x)", "with": "if p(x), p(y)"}
} */
```

The program has to be refused, with an error in that line. What the error says isn't compared. If the error is that two places disagree, `line` can be a list, and one of them will do.

With `replace` changed to `with`, **the program has to be accepted**. Otherwise a runtime that refuses it because it can't read it at all would pass.

## A runtime

To be tested, a runtime needs a command that answers requests:

- It reads one JSON object from each line of its input, and writes its answer as JSON on one line of its output, until the input ends.
- It is started once for all cases. If it breaks off, the case fails and it is started again.
- What it writes to its error output is only shown.

[protocol.ts](../../src/conformance/protocol.ts) has the exact types. A request is:

```json
{"program": "show 1 + 1", "ticks": 50, "input": [], "files": {}}
```

`input` and `files` can be missing. The program has only the prelude in scope, may emit any effect, and is run from tick 0 until it is over or `ticks` has run. The answer is one of:

```json
{"ticks": [{"rejected": false, "facts": {}, "undefined": {}, "messages": [], "effects": [], "never": [], "warn": [], "shown": [{"value": 2}]}], "ended": "idle", "tests": {}}
```

```json
{"errors": [{"line": 2, "message": "'y' never gets a value"}]}
```

```json
{"unsupported": "min and max columns"}
```

- **It always tells all it can observe**, since it doesn't know what the case is about: every tick from 0, and in each the facts of every relation the program can name from outside its actors.
- **`unsupported`** is for what it doesn't have. For an experimental case that is a good answer, and counts as neither passed nor failed. For any other it means that the runtime isn't finished.
- `message` in an error is for people.

[javascript.ts](../../src/conformance/javascript.ts) is an example, in some 130 lines.

## Running them

```bash
npm run conform
```

```bash
npm run conform -- --candidate time/ actors/
```

```bash
npm run conform -- --candidate -- ./target/release/floor conform
```

The first tests the JavaScript runtime with all cases. The second takes only those whose names start so and that aren't experimental, and the last tests another runtime. It exits with 1 if a case fails, or if something that isn't experimental is unsupported. `--stable` leaves out the candidates too. `--rules` lists the rules and the cases of each.

## Adding a case

- Put it in the folder of its chapter, under a name that says what it is about.
- Expect only what its rules say. If the rules don't say it, the rule is missing.
- Don't rely on anything open. A program that is certain to fail can be [refused before it runs](../5-time.md#before-it-runs), so to show that `x - 1` fails for a text, give the relation a number too.
- Every rule that isn't open has a case, and a candidate has one that is about nothing less settled. `npm test` checks both. The [laws](../README.md#laws) don't need one: they are for random programs.
