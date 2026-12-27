# WTF, Floor?

**Small programs that Floor accepts without a word, and that do something else than they seem to.** They are here to find the edges of the language: is this what we want, should Floor say something, or should it change?

Each program runs without an error or a warning, says at the top what is odd, and has a `test` with what Floor does **today**. That isn't a promise. When a decision changes one, its test fails: update the program, or delete it.

```bash
npm run floor -- examples/wtf/two-decimals.floor
```

The suggestions are only that. Nothing has been decided here, and nothing in the language was changed. Most are a hint or a warning, which leaves what programs mean as it is. *(c)* marks a rule that is a [candidate](../../spec/README.md#rules).

## Should change, or say something

The ones most likely to give a wrong answer that nobody notices are first.

| Program | What happens | Why | Suggestion |
|---|---|---|---|
| [not-and](not-and.floor) | `expect not has(_, "key"), lost("map")` passes, though Ana has the key | `not` is about [the whole query](../../spec/6-tests.md) after `expect`, and about one item anywhere else | **Change:** ask for brackets when a `,` follows |
| [typo](typo.floor) | A misspelled `fact`, `insert` or `@name` does nothing, silently | They [declare](../../spec/4-relations.md#facts-and-rules) a relation. A message to nobody [does nothing](../../spec/5-time.md#messages) *(c)* | **Warn** if nothing reads the relation, or nothing spawns the actor. In a test's setup the misspelled fact is [an error already](../../docs/relation-roadmap.md#27-what-if-in-the-console) |
| [two-decimals](two-decimals.floor) | `round(3.14159, 2)` is `false` | One argument too many asks [whether the result is that](../../spec/4-relations.md#queries). In `[round(3.14159, 2)]` it is an error | **Warn** if that last argument is a number or text written out |
| [taken-name](taken-name.floor) | With `let x is 2`, `[x for x in [1, 2, 3]]` is `[2]` | A name from outside [keeps its value](../../spec/4-relations.md#lists-from-queries), which grouping needs. A lambda hides it | **Hint** when the list is of that name alone, `[x for x in …]` |
| [same-pay](same-pay.floor) | Give Ben the same pay as Ana, and the total goes down | [Decided](../../docs/relation-roadmap.md#5-comprehensions-aggregation-and-evidence-identity): one element for each distinct answer, and `_` isn't in it | **Keep, and hint more:** there is none for `len`, or in a plain `show` ([below](#probably-bugs)) |
| [hidden-state](hidden-state.floor) | `n := n + n` with a parameter `n` writes the field and reads the parameter | Not written down anywhere | **Error** for a parameter or `let` with the name of a field that the handler assigns |
| [match-anything](match-anything.floor) | `match n { limit => … }` fits every number, though `limit` is 3 | A name in a [pattern](../../spec/3-functions.md#patterns) is new *(c)*. In a query it is the constant | **Error** for an arm that can never run. Function clauses have one |
| [not-three-hundred](not-three-hundred.floor) | `price["tea"] != 300` is true for tea at 300 | A lookup gives [`Some(300)`](../../spec/4-relations.md#keys) *(c)* | **Error**, as `=` has already in a query |
| [for-while](for-while.floor) | `for i in range(0, 10), n < 3 { n := n + 1 }` goes on to 10 | All answers are found before the block runs. [The rule](../../spec/5-time.md#statements) could say so | **Hint** if a condition reads a field that the block assigns |
| [two-bosses](two-bosses.floor) | A key has two rows for the whole run | A broken key is [as if a `never` had found it](../../spec/4-relations.md#keys), but it is only looked at when it changes | **Change:** one behaviour for both |
| [bad-start](bad-start.floor) | One wrong fact at the start, and every later tick is rejected | A `never` at tick 0 is [reported, and the run goes on](../../spec/5-time.md#checks) | **Change:** don't start, as when [a rule fails](../../spec/5-time.md#when-something-fails) at tick 0 |
| [equal-on-screen](equal-on-screen.floor) | `0.1 + 0.2` shows `0.3` and isn't `0.3`. A table can show one key twice | Six decimals are [shown](../../spec/2-values.md#written-out), and all are compared *(c)* | **Change** `show(x)` to all digits, so that it [can be read back](../../docs/relation-roadmap.md#29-what-javascript-had-decided). Keep six in texts |
| [one-plus-two](one-plus-two.floor) | `"Total: " + 1 + 2` is `"Total: 12"` | `+` with a text [joins anything](../../spec/2-values.md#calculating) | **Drop it.** `"{x}"` and `++` do this, and there should be [one way](../../docs/relation-roadmap.md#20-one-way-to-write-each-thing) |
| [minus-five](minus-five.floor) | `-5.abs()` is `-5` | Only [the grammar](../../spec/1-notation.md#grammar) says that the dot goes first. `--convert` writes it as `-abs(5)`, which is clearer | **Error** for a number written with a minus and a dot: ask for brackets |
| [next-line](next-line.floor) | A line that starts with `-` or `(` belongs to the one before | The end of a line [means nothing](../../spec/1-notation.md#files) | **Hint** if such a line starts at the margin |
| [not-so-private](not-so-private.floor) | A handler without `pub` that anyone can send to | Handling an [interface's message](../../spec/5-time.md#messages) makes it public | **Change:** ask for `pub` there too |
| [best-is-none](best-is-none.floor) | The `max` of some results is `None`, or `Error("broken")` | [Decided](../../docs/relation-roadmap.md#29-what-javascript-had-decided) for sorting: what is missing is last | **Error** for `max` and `min` of what [`<` refuses](../../spec/2-values.md#order). Leave `sort` |

## Odd, and probably right

These follow from what Floor is about. They are worth a line where the language is taught.

| Program | What happens | Why it is so |
|---|---|---|
| [swap](swap.floor) | `a := b, b := a` doesn't swap. Two actors that take each other's value do | An actor sees [its own changes at once](../../spec/5-time.md#one-tick) *(c)*, and everyone else's after the tick |
| [nobody-has-it](nobody-has-it.floor) | "I have the map. Nobody has the map." | The same: a rule reads the actor's table [as others see it](../../docs/language.md#who-may-change-what) |
| [lost-sale](lost-sale.floor) | 10, less 3, less 4, is 6 | An `at` block reads what was there [before the tick](../../spec/5-time.md#one-tick) *(c)*. An actor's own table gets it right. Perhaps a warning when a tick writes one key twice |
| [eaten-message](eaten-message.floor) | Ben breaks a rule, and Ana's payment is gone too | [A tick happens as a whole or not at all](../../spec/5-time.md#checks) *(c)*. The question is whether the message should come back |
| [never-mind](never-mind.floor) | The balance was -90, and `never` didn't mind | It looks at [the end of a tick](../../spec/5-time.md#one-tick) |
| [off-and-on](off-and-on.floor) | Off and on in one tick is no change. On and off leaves it off | [Only the end counts](../../spec/5-time.md#reactions) *(c)*, and the last change wins |
| [still-hot](still-hot.floor) | `when hot()` runs once, `when hot(), now(t)` at every tick | Each tick gives [a new answer](../../spec/5-time.md#reactions) *(c)* |
| [three-hits](three-hits.floor) | Three hits hurt three times, and `received` has one | A relation has each row once. [Decided](../../docs/relation-roadmap.md#26-the-small-questions) |
| [pink-unicorns](pink-unicorns.floor) | All unicorns are pink, and none is | [`forall`](../../spec/4-relations.md#queries) over nothing is true. A test could say that it checked nothing |
| [liar](liar.floor) | The liar doesn't lie, and isn't honest | [Undefined](../../spec/4-relations.md#negation-and-aggregates) counts as not holding. Its second test is [probably a bug](#probably-bugs) |
| [which-first](which-first.floor) | `[2, 1, 2]` or `[1, 2]`, depending on which condition is first | The [one place](../../docs/language.md#queries) where the order of a query shows |
| [no-root](no-root.floor) | 0.09 has square roots, and 0.01 has none | Floor [checks its answers](../../docs/equations.md), and 0.1 * 0.1 isn't quite 0.01 |
| [load-bearing-comment](load-bearing-comment.floor) | Delete a comment, and the program is refused | [Decided](../../docs/relation-roadmap.md#30-front-matter-is-about-the-notation): comments speak to the runtime |
| [words](words.floor) | `relation key(key key, test)`, and `pub on expect(test) { state := test }`. Even `let is is "is"` works | Most words are [only special in their place](../../spec/1-notation.md#words) |

## Probably bugs

Found on the way. Here Floor doesn't do what its own reference or specification says, so there is nothing to decide, only to fix.

1. **Which side of `=` a lookup is on matters in `show`.** Both sides read the same facts, and [the reference](../../docs/language.md#reactive) says that either is a value at each tick.

   ```floor
   relation price(item key, cents)
   fact price("tea", 300)
   show Some(300) = price["tea"]   // true
   show price["tea"] = Some(300)   // "Functions are pure, so they can't read relations"
   show 0 = now                    // true
   show now = 0                    // "'now' is only available in rules, handlers, …"
   ```

2. **In a test, `not` of an undefined fact is true.** In a rule, a check, a `when` and a `show` it is undefined too, as [the reference](../../docs/language.md#queries) says. So `expect either()` fails, and `expect liar() or not liar()`, which is all that `either` says, passes. See [liar](liar.floor).

3. **A plain `show` gives no hint about `_`.** `rule t(sum([p for pay(_, p)])) if now(_)` has one, and `show sum([p for pay(_, p)])`, where a beginner would try it, has none.

4. **`"abc".reverse()` is an error**, "reverse expects a list". So are `take` and `drop`. [The reference](../../docs/language.md#text) lists all three as working on text.

5. **The command line shows "yes" as an empty line.** `show all_pink()` prints nothing where it holds, and `(no results)` where it doesn't. Run [pink-unicorns](pink-unicorns.floor) to see it.

6. **`--convert subject-first` and `--convert minimal` can write a program that they can't read**: `show (-5).abs()`. The older notations [needn't be kept in step](../../docs/relation-roadmap.md#23-one-notation), so this one may not matter.
