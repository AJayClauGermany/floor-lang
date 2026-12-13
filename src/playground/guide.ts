// The Guide tab: a one-page tour of Floor.

export const guideHtml = /* html */ `
<div class="guide">
<h2>Floor in one page</h2>
<p>Floor gives each paradigm the one job it does best, and they all share one model of state: <strong>immutable facts that change only between ticks</strong>.</p>

<div class="diagram" aria-label="How the parts fit together">
  <div class="box world">Outside world: <code>at</code> blocks, the console, a host program</div>
  <div class="box objs">Objects (actors): receive messages, change their own state and facts, emit effects</div>
  <div class="core">
    <div class="box pure">Facts<br><small>immutable relations</small></div>
    <div class="box pure">Rules<br><small>Datalog-style logic</small></div>
    <div class="box pure">Derived facts<br><small>views and reactions</small></div>
    <div class="box pure" style="grid-column:2">Pure functions<br><small>the maths</small></div>
    <div class="cap">Reactive core: recomputes only what changed, once per tick</div>
  </div>
</div>

<h3 class="p-fun">Functional: values and pure functions</h3>
<pre>type Mood = Calm | Angry(at)          // algebraic data type
fn feel(mood, e) = match e {           // pure: same input, same output
  Insult(by) => Angry(by),
  _ => mood,
}
show [1, 2, 3] |> map(x => x * 2) |> sum
show [x * x | x in range(1, 5), x > 2] // comprehension
show {...person, age: person.age + 1}  // records are immutable</pre>
<p>Functions can't read relations, see the time or touch actors. The checker enforces it.</p>

<h3 class="p-logic">Logic: facts, rules, queries</h3>
<pre>fact parent("Ada", "Ben"), parent("Ben", "Cy")
rule ancestor(a, d) :- parent(a, d)
rule ancestor(a, d) :- parent(a, m), ancestor(m, d)
rule leaf(p) :- parent(_, p), not parent(p, _)     // negation
rule kids(p, n) :- parent(p, _), n = len([c | parent(p, c)])  // aggregate
watch ancestor(who, "Cy")                           // a live query</pre>
<p>Body order never matters: Floor plans each query. Negation and aggregates are <em>stratified</em>, so a result can't flip back and forth. Rules always terminate unless arithmetic in a head keeps inventing values (Floor stops at a limit).</p>

<h3 class="p-obj">Objects: actors and messages</h3>
<pre>interface Account { deposit(amount) }
actor Savings(owner) : Account {
  state balance = 0                 // public: rules see Savings.balance(a, b)
  private state notes = []          // hidden from rules
  on deposit(amount) {
    balance := balance + amount     // the actor's own state
    insert ledger(self, amount, now) // a fact, applied at the end of the tick
    emit print("{owner} +{amount}") // an effect for the outside world
    @bank &lt;- audit(self)            // a message, delivered next tick
  }
}
spawn @alice = Savings("Alice")</pre>
<p>An actor is a stable identity whose state is a series of immutable values. No one else can write its state; rules can read the public part. Interfaces give polymorphism without inheritance, and are relations too: <code>Account(a)</code>.</p>

<h3 class="p-react">Reactive: ticks and reactions</h3>
<pre>when total(t), t > 100 {            // fires when this *becomes* true
  emit alert("Over budget: {t}")
}
never "{who} is overdrawn" :- balance(who, b), b &lt; 0  // rolls the tick back
warn "No keeper" :- now(_), not keeper(_)            // only flags it
at 3 "The storm" { @ana &lt;- go("lighthouse") }       // scheduled input</pre>

<h3>What happens in one tick</h3>
<ol>
  <li><code>at</code> blocks for this tick run.</li>
  <li>Queued messages are delivered, one at a time. Handlers read the state as it was at the start of the tick; an actor sees its own updates.</li>
  <li>All buffered changes are applied together.</li>
  <li>Rules are re-derived, skipping rule groups whose inputs didn't change.</li>
  <li><code>never</code> checks run; one failure rolls back every change in the tick.</li>
  <li><code>when</code> reactions fire for newly true answers; their messages go to the next tick.</li>
  <li>Effects leave the program.</li>
</ol>

<h3>Console</h3>
<p>Type a query (<code>knows(who, s)</code>), an expression (<code>len([c | Character(c)])</code>) or a message (<code>@ana &lt;- go("cave")</code>). Queries and expressions run against the selected tick; a message runs one more tick, and is replayed whenever you edit the code.</p>

<h3>Examples</h3>
<p><a href="#functions" data-example="functions">Functional</a> · <a href="#logic" data-example="logic">Logic</a> · <a href="#reactive" data-example="reactive">Reactive</a> · <a href="#objects" data-example="objects">Objects</a> · <a href="#story" data-example="story">Story: all four together</a></p>
</div>
`;
