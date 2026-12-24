// The Guide tab: a one-page tour of Floor, shown in the chosen syntax.

import { PRELUDE, STD, type Syntax } from "../lang/index.ts";
import { makeFmt } from "./lessons.ts";

/** The guide's code, written in the default syntax and converted to the chosen one. */
export const SNIPPETS: Record<string, string> = {
  functional: `type Mood = Calm | Angry(at)          // algebraic data type
fn feel(mood, e) = match e {           // pure: same input, same output
  Insult(by) => Angry(by),
  _ => mood,
}
show [1, 2, 3].map(x => x * 2).sum()
show [x * x for x in range(1, 5) if x > 2]  // comprehension
show {...person, age: person.age + 1}  // records are immutable`,
  logic: `fn fade(p, age) is p / (1 + age / 64) // computed on demand
rule current(c, p) if report(c, initial, heard), now(t), fade(initial, t - heard, p)
fact parent("Ada", "Ben"), parent("Ben", "Cy")
rule ancestor(a, d) if parent(a, d)
rule ancestor(a, d) if parent(a, m), ancestor(m, d)
rule leaf(p) if parent(_, p), not parent(p, _)     // negation
rule kids(p, n) if parent(p, _), n = len([c for parent(p, c)])  // aggregate
show ancestor(who, "Cy")                           // a live query`,
  objects: `record Receipt(amount, tick)        // immutable value
interface Account { deposit(amount) }
actor Savings(owner) : Account {
  pub state balance = 0             // pub: rules can read it
  state notes = []                  // private: only this actor can
  pub relation ledger(amount, tick) // a table of its own
  pub on clear() { balance := 0 }      // next fields, computed together
  pub on deposit(amount) {
    balance := balance + amount     // the actor's own state
    insert ledger(amount, now)      // a row, added at the end of the tick
    emit print("{owner} +{amount}") // an effect for the outside world
    @bank <- audit(self)            // a message, delivered next tick
  }
}
spawn @alice = Savings("Alice")`,
  reactive: `when total(t), t > 100 {            // fires when this *becomes* true
  emit print("Over budget: {t}")
}
never "{who} is overdrawn" if balance(who, b), b < 0  // rolls the tick back
warn "No keeper" if now(_), not keeper(_)            // only flags it
at "The storm" { @ana <- go("lighthouse") }      // ordered input`,
  imports: `from unstable_random use roll, shuffle   // a library, by name
from "dice.floor" use Throw, points as worth   // another file, in quotes
show roll(6, "first")                 // the same seed, the same roll
pub fn deal(cards, round) is cards.shuffle(["deal", round])`,
};

export function guideHtml(syntax: Syntax): string {
  const f = makeFmt(syntax);
  const code = (id: string) => f.code(SNIPPETS[id]);
  const lisp = syntax.options.lisp;
  return /* html */ `
<div class="guide">
<h2>Floor in one page</h2>
<p class="tut-cta">New to Floor? The <a href="#learn-welcome" data-example="learn-welcome">tutorial</a> walks through the language one idea at a time, with code to change and tasks that check themselves. Or see it all at once: <a href="#learn" data-example="learn">Learn Floor in Y minutes</a> is the whole language in one commented program.</p>
<p>Floor gives each paradigm the one job it does best, and they all share one model of state: <strong>immutable facts that change only between ticks</strong>.</p>

<div class="diagram" aria-label="How the parts fit together">
  <div class="box world">Outside world: at blocks, the console, a host program</div>
  <div class="box objs">Actors receive messages, change their own state and tables, emit effects</div>
  <div class="core">
    <div class="box pure">Facts<br><small>immutable relations</small></div>
    <div class="box pure">Rules<br><small>Datalog-style logic</small></div>
    <div class="box pure">Derived facts<br><small>views and reactions</small></div>
    <div class="box pure" style="grid-column:2">Pure functions<br><small>the maths</small></div>
    <div class="cap">Reactive core: recomputes only what changed, once per tick</div>
  </div>
</div>

<h3 class="p-fun">Functional: values and pure functions</h3>
${code("functional")}
<p>Functions can't read relations, see the time or touch actors unless they say so (see Effects below). The checker enforces it.</p>

<h3 class="p-logic">Logic: facts, rules, queries</h3>
${code("logic")}
<p>Body order never matters: Floor plans each query. Aggregates are <em>stratified</em>, so a result can't flip back and forth. A plain ${f.kw("not")} may go through a cycle: for example, ${f.q("win(x)")} depends on ${f.q("move(x, y), not win(y)")}. Then each fact is true, false, or <em>undefined</em>, shown hatched (the well-founded semantics). Rules always terminate unless arithmetic in a head keeps inventing values (Floor stops at a limit).</p>

<h3 class="p-obj">Objects: records and actors</h3>
${code("objects")}
<p>A record is an immutable value with named fields. An actor has a stable identity and owns its state and its tables across ticks. No one else can write them, and rules can read only what is marked ${f.kw("pub")}: ${f.q("Savings.balance(a, b)")}, ${f.q("Savings.ledger(a, amount, tick)")}. Facts outside actors are the world, which every actor can read and none can change. Messages are private too: without ${f.kw("pub")}, or an interface that has it, a message is one the actor can only send itself. Interfaces give polymorphism without inheritance, and are relations too: ${f.q("Account(a)")}.</p>

<h3 class="p-react">Reactive: ticks and reactions</h3>
${code("reactive")}
<p>Named <code>at</code> blocks run in source order, one per tick. They are your own hand on the program, so they may change any fact. Use numbered <code>at</code> blocks instead for sparse schedules.</p>

<h3>Imports: libraries and other files</h3>
${code("imports")}
<p>A definition is private to its file until ${f.kw("pub")} makes it public. Only the names in the list come in, and each brings what it needs. You can import functions, relations, types, interfaces and actor classes. Particular actors, <code>at</code> blocks, reactions, checks and what a file shows stay with the file that runs. Both orders work: ${f.kw("from")} … ${f.kw("use")} … or ${f.kw("use")} … ${f.kw("from")} …. Add a file with <strong>+ File</strong> above the editor, or open the <a href="#imports" data-example="imports">Imports example</a>.</p>
<p>Every program has the <em>prelude</em>: ${PRELUDE.map((n) => `<code>${n}</code>`).join(" ")}. The rest is in libraries: ${Object.keys(STD).map((n) => `<code>${n}</code>`).join(", ")}. This playground also brings all of them but <code>unstable_random</code> into scope, so importing from those is optional and changes nothing. Tick <strong>Prelude only</strong> above the editor to run without that.</p>
<p>Names starting with <code>unstable_</code> are libraries that may change in any version. A random draw is a function of its last argument, the seed, so a run can be replayed. Make draws differ by what you put in the seed, such as ${f.e(`[now, self, "attack"]`)}. For a different run each time, send the program a seed. See the <a href="#random" data-example="random">Random example</a>.</p>

<h3>Effects: what each place may do</h3>
<p>Code never changes the world while it runs: it asks, and the tick decides. So each place you write code allows some effects and not others, and you can see where a program moves from computing to changing things.</p>
<table class="effects">
  <tr><th>Tier</th><th>Where</th><th>May</th></tr>
  <tr><td>pure</td><td>functions, initial values</td><td>compute a value</td></tr>
  <tr><td>reads</td><td>rules, checks, <code>show</code></td><td>+ read this tick's facts (<code>reads</code>) and, except rules, the clock (<code>time</code>)</td></tr>
  <tr><td>requests</td><td><code>when</code> reactions, the console</td><td>+ send messages (<code>sends</code>), emit effects (<code>emits</code>)</td></tr>
  <tr><td>changes</td><td>handlers (and <code>at</code> blocks)</td><td>+ insert and delete rows of their own tables (<code>writes</code>; an <code>at</code> block, any facts), create actors (<code>spawns</code>), change their own state (<code>state</code>)</td></tr>
</table>
<p>A function can declare <code>${lisp ? "(! reads)" : "! reads"}</code> or <code>${lisp ? "(! time)" : "! time"}</code> to read facts or the clock; it can then only be used where that is allowed. A handler can declare what it does, <code>${lisp ? "(on lend [t] (! reads writes) …)" : "on lend(t) ! reads, writes { … }"}</code>, and Floor checks it. See the <a href="#effects" data-example="effects">Effects example</a>.</p>

<h3>What happens in one tick</h3>
<ol>
  <li>The <code>at</code> block for this tick runs.</li>
  <li>Queued messages are delivered, one at a time. Handlers read the state as it was at the start of the tick; an actor sees its own updates, to its state and its tables.</li>
  <li>All buffered changes are applied together.</li>
  <li>Rules are re-derived, skipping rule groups whose inputs didn't change.</li>
  <li><code>never</code> checks run; one failure rolls back every change in the tick.</li>
  <li><code>when</code> reactions fire for newly true answers; their messages go to the next tick.</li>
  <li>Effects leave the program.</li>
</ol>

<h3>Syntax and front matter</h3>
<p>How Floor looks is a choice (the Syntax tab); what a program means is not. A file can start with front matter that says which syntax it is in, so whatever reads it reads it right:</p>
<pre>---
syntax: ${lisp ? "lisp" : "python"}
---</pre>
<p>Without front matter a file is in the latest default syntax. <code>syntax: 4</code> pins this version. Use <code>syntax: 3</code> for the previous default, which has more ways to write the same, or <code>syntax: 1</code> for classic Floor. ${lisp ? "Lisp has fixed notation and uses <code>;</code> for line comments." : "Single options and keyword spellings can follow the preset."}</p>

<h3>Console</h3>
<p>Type a query (${f.q("knows(who, s)")}), an expression (${f.e("len([c for Character(c)])")}) or a message (${f.s(`@ana <- go("cave")`)}). Queries and expressions run against the selected tick; a message runs one more tick, and is replayed whenever you edit the code.</p>

<h3>Why and why not</h3>
<p>Click any row in the State, Shown or Tick tab, or type <code>why</code> followed by a query like ${f.q("knows(@ana, s)")} in the console, to see why it holds at the selected tick: the rule, its bindings and the facts it used, down to the facts the program started with and the messages that changed them. If nothing matches, the Why tab shows, for each rule, the first part of its body that ruled it out.</p>

<h3>Examples</h3>
<p><a href="#learn" data-example="learn">The whole language</a> · <a href="#functions" data-example="functions">Functional</a> · <a href="#logic" data-example="logic">Logic</a> · <a href="#reactive" data-example="reactive">Reactive</a> · <a href="#objects" data-example="objects">Objects</a> · <a href="#story" data-example="story">Story: all four together</a> · <a href="#effects" data-example="effects">Effects</a> · <a href="#random" data-example="random">Random</a> · <a href="#imports" data-example="imports">Imports</a></p>
</div>
`;
}
