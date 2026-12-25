# What Floor is for

**Describe a world by its rules, then find out what follows, what can change, and why.** A person should be able to change one assumption, compare the consequences and inspect a concrete example that contradicts their expectations. Floor should make this small enough to teach and predictable enough to embed in another program.

The iterated prisoner's dilemma is the starting point. These five examples test the design, not the boundaries of the language. A voting rule or a puzzle can be useful in a single snapshot, with no actors or clock at all.

## Why four paradigms?

**Make it easy to reason about what stays fixed, who can change what, and when a change becomes visible.**

- **Functions** describe a relationship through an expression. Given the same moves, a pure payoff function always returns the same score.
- **Logic** describes relationships through facts and rules. Given a snapshot of the match, a query can find every unprovoked defection without changing the match.
- **Actors** give changes an owner and a cause. A player handles a message, updates its own score and chooses its next move. The message and tick tell us where to look when a score changes unexpectedly.
- **Reactivity** lets the programmer declare what to observe. A `show` follows the score; a `when` reacts to a newly matching row. The runtime tracks dependencies. The player never needs a list of listeners or a call to notify them.

The definitions stay fixed even as the answers change between ticks. Different machines can share the same rules and read the same immutable snapshot without coordinating writes during a query. Coordination belongs at the boundary where changes become visible. So [an actor changes only what is its own](language.md#who-may-change-what), its state and its tables, and asks for anything else with a message. Facts outside actors are a world that none of them changes.

## Language and runtime

**Floor specifies what a program can observe. The runtime chooses how to produce it.** A programmer should not have to choose a storage engine, schedule threads or wire up notifications to express the rules of a world.

| The language specifies | A runtime could choose |
|---|---|
| A table's columns, keys, distinct rows and query results at a given tick | An in-memory hash table, a SQL table or another representation |
| Snapshot reads, ordered messages to the same actor, next-tick sends from handlers and atomic commit or rollback | One event loop, a thread per actor, a worker pool or actors distributed across machines |
| Which rows become true or cease to hold and when reactions fire | Recompute from scratch, maintain results incrementally or combine both |

For example, if Alice and Bob play on different machines, the runtime must still ensure that neither sees the other's next move early. Network arrival order cannot decide the match. These are implementation choices, not claims that the prototype ships a distributed runtime or SQL backend.

**[The specification](../spec/README.md) says this rule by rule**, with cases that any runtime can be tested with. The JavaScript runtime in this repository is where Floor is tried out. A second one, in Rust, is to be for production, and conservative: it gets a feature once the specification [counts it as settled](../spec/README.md#rules).

Use [Floor's laws](foundations.md#part-5-laws) as the test: replay the same program with the same inputs at the same ticks. The observable history, including facts, messages, reactions and effects, must agree. The indexes, execution order of independent work and amount of recomputation need not.

## One model, different questions

| Question | How to answer it |
|---|---|
| What happened? | Inspect committed facts and the actions that produced them. Actors can change their own state while the rules for deriving consequences stay fixed. |
| What follows? | Use pure functions and relations. Ask `why` or `why not` about a particular answer. |
| Does a property hold? | Define the rows that would refute it. Show the offending round, ballot profile or scene. Only use `never` if the change itself must be rejected. |
| What if something were different? | Vary inputs, a policy or a rule. Compare separate runs or represent alternatives as rows with a world ID. Exploring one must not change the actual world. |

**Say what was checked.** One counterexample can disprove a universal claim. A passing [timeline test](language.md#tests) describes that run. Exhaustive enumeration covers only the stated domain and horizon. A sample estimates outcomes under a stated sampling policy. Undefined truth, an unsupported query and a search stopped early are not evidence that no answer exists.

## Five design examples

### 1. Iterated prisoner's dilemma

In [the six-round match](../examples/12-dilemma.floor), both players copy the opponent after their opening move. Each reads the same prior snapshot, so neither gains an advantage from message order. **Both score 15. Only Bob defects first.** The score alone cannot tell us whether either player was nice.

Define *nice* here as never defecting unless the opponent defected in a **strictly earlier** round of this match. [One row for each move](experiments.md#who-defected-first) is enough to find who broke it, and when. Alice's reply in round 2 is allowed. If both open with defection, both violate the property. This is a **measurement**, not a prohibition: rolling the round back would change the game. Give turns a match ID when the same players meet again.

To check a **strategy**, separate the pure choice from scoring and message delivery. Feed it every legal opponent history up to a stated round limit, including the empty history, and return a failing prefix. Reuse the same choice function in the actor. This [catches a strategy](experiments.md#a-strategy-that-fails-late) that opens cooperatively but defects unprovoked in round 3, even if the example opponent always defects first.

### 2. Electoral systems

Keep a ranked ballot as an ordered list. Derive rows such as `rank(ballot, candidate, position)` for pairwise comparisons, then pass different winner relations to the [same property](language.md#relations-that-take-relations). The **Condorcet criterion** says to elect a candidate who beats every rival head to head whenever one exists. Take three `A > B > C`, two `B > C > A` and two `C > B > A` ballots. Plurality elects A with three first-place votes. B beats A 4 to 3 and C 5 to 2. This profile shows that plurality fails the criterion ([as a program](experiments.md#a-voting-rule-that-passes-over-the-favourite)).

Keep the ballot ID through aggregation: `len([1 for rank(i, c, 0)])` counts first-place votes for a bound candidate `c`; replacing `i` with `_` counts at most one. State how ties are treated. For properties such as monotonicity, compare two profiles linked by a permitted change, such as raising a winner on a ballot without changing the order of the other candidates. Tallying many ballots and searching many possible profiles are different scaling problems.

### 3. Storytelling

[The Lighthouse](../examples/05-story.floor) already separates a report from what a character believes. Named scenes, past-time rules, `warn` and `never` check continuity. `without "Ben comes to help"` removes that input without moving the other scenes and shows why Dov learned the secret. A test can also [put another scene in its place](language.md#a-setup-of-its-own). The author decides which contradictions are impossible and which are interesting.

Checking a written sequence works better than finding one. To explore a missing scene, supply a finite set of candidate actions and ask which preserve continuity **and** reach the intended ending. Show the first conflicting scene in a rejected version. This is a planning problem shared with puzzles, not a request for a prose generator.

### 4. Game simulation

Model the decisions that matter to the design question, not every input of a full game. For example, compare cooperation rates and score spreads under different policies. The [host](embedding.md) can run independent instances of one compiled model, supply recorded choices or dice rolls, and collect results. Small finite alternatives can also be joined as rows in one snapshot. Floor does not automatically group plays into strategies or share work across runs.

Choose what counts as equivalent **for the question**. In the dilemma, the two mixed openings both score 15 per player after six rounds but reverse who defected first. Grouping by score is fine for a histogram, wrong for niceness. Keep run IDs and counts when grouping. To skip replaying branches, first show that the retained state predicts the same future choices and outcomes, including any relevant memory and pending messages.

### 5. Puzzle development

Separate what the mechanics **derive** from what a solver must **guess**. Recursive rules can derive reachable positions. For small puzzles, generate candidate assignments, filter illegal ones, then ask what holds in some or all solutions with `possibly` and `necessarily`. Check `satisfiable` first. The [colouring tests](../tests/roadmap.test.ts) cover multiple solutions, one solution and none.

Change one clue and show a second solution if uniqueness breaks. Count distinct solutions, not derivations of the same solution. Enumeration grows quickly; finding one solution is not proof of uniqueness. Floor's [backwards equations](equations.md) help with individual constraints but do not generally solve linked unknowns or prune a whole search.

## Recommended priorities

**What the five lack today, and what could be cut to make room,** is in [A smaller core](core.md).

These are experiments, not changes to the [roadmap's recorded decisions or status](relation-roadmap.md#progress). The first three are done: [what they showed](experiments.md).

1. **Make a counterexample easy to reproduce.** *Done with ordinary relations, for all three.* Start with the dilemma above, a strategy that fails late, and the voting profile. Use ordinary relations and existing temporal tests first. Where manual logging repeats, [`received`](language.md#events) says what was handled. A delivered `play` request is not itself the chosen move. Check that repeated identical actions remain distinguishable and a rejected tick produces no committed action.
2. **Bring host-driven comparisons forward.** Stopping on an observation is done ([stage 6a](relation-roadmap.md#6a-iterative-refinement-and-convergence)). *So is the [host experiment](experiments.md#varying-one-input).* It varies one input at a time, stops on a matching observation, inactivity or a budget, and reports which occurred. Replay a failing run from its inputs. Compare batch summaries with individual runs and measure the cost of retaining every tick before changing history storage.
3. **Measure aggregation before adding array features.** *Done: [rows or counts](experiments.md#counting-ballots) are quick enough without new notation.* Extend the [array comparison](relation-roadmap.md#array-programming-comparison) with ballots and repeated games. Compare lists, indexed rows and grouped counts against a direct tally, including duplicate ballots and tied outcomes. Measure time and memory as input size grows. Use the results to decide whether [counting rows](relation-roadmap.md#12-defaults-that-now-stand) needs new notation or better library support.
4. **Move up the finite part of [stage 6](relation-roadmap.md#6-constraint-propagation).** *Done for whole numbers, within a query and through rules too large to list; [scene choices](experiments.md#one-row-for-each-world) and [strategy histories](experiments.md#a-strategy-that-fails-late) work as lists of candidates, which aren't narrowed.* Count candidates before optimizing. Compare pruned search with exhaustive small puzzles, strategy histories and scene choices. Require the same witnesses and solution sets, fewer candidates, and an explicit incomplete result on cutoff. Keep general solver integration optional.

**Defer** runtime selection of arbitrary relations and alternative-valued expressions until an example needs them. Joint probability needed [no machinery of its own](relation-roadmap.md#14-joint-distributions-are-ordinary-rules). Named relations, policy tags and explicit inputs suffice for the comparisons above. A set of possible worlds alone tells us nothing about how often each will occur.

## For future design work

Start with a question someone cannot answer easily today. Show the smallest example, the expected answer or counterexample, and what would make that answer misleading. Try a Floor definition or host experiment before adding syntax. If a language change is needed, explain how it preserves [Floor's laws](foundations.md#part-5-laws) and what another domain gains. Add new examples when they expose a missing capability rather than forcing them into these five.
