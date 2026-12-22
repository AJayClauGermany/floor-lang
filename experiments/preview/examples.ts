// What the preview shows. Code marked `sketch` is notation Floor doesn't have, so it isn't run.

const solutions = import.meta.glob<string>("../../examples/exercism/*.floor", { query: "?raw", import: "default", eager: true });
const rewritten = import.meta.glob<string>("../comprehensions/*.floor", { query: "?raw", import: "default", eager: true });
const now = (name: string) => solutions[`../../examples/exercism/${name}.floor`].trimEnd();
const after = (name: string) => rewritten[`../comprehensions/${name}.floor`].trimEnd();
/** A solution without its tests. */
const code = (src: string) => src.slice(0, src.search(/^test /m)).trimEnd();
const swap = (src: string, ...pairs: [string, string][]) => pairs.reduce((s, [a, b]) => {
  if (!s.includes(a)) throw new Error(`The example no longer has: ${a}`);
  return s.replace(a, b);
}, src);

export const TRY = `// Through a list
show [x for x in [3, 1, 3]]
show [c for c in "hello".split("")].join()
show [a * b for [a, b] in zip([2, 1], [5, 9])]
show len([1 for word in ["go", "go", "stop"], word = "go"])

// Through facts: sorted, each once, as today
fact owns("bo", "car"), owns("al", "car"), owns("al", "bike")
watch people = [who for owns(who, _)]

// Both: facts in their order, then the list in its own
watch jobs = [[who, job] for owns(who, "car"), job in ["wash", "drive"]]

// A for block goes through a list the same way
actor Robot() {
  pub on go(moves) {
    for move in moves { emit step(move) }
  }
}
spawn @robot is Robot()
scene "Go" { @robot <- go(["R", "A", "A", "L"]) }`;

export const SOLUTIONS = [
  { name: "Robot simulator", note: "The robot's moves have an order and repeat, so today the loop has to number them. It reads as if `i` mattered.", now: now("robot-simulator"), then: after("robot-simulator") },
  { name: "Hamming", note: "Today the new version is silently wrong: it counts each different pair of letters once, and gives 8 where the answer is 9.", now: now("hamming"), then: after("hamming") },
  { name: "Proverb", note: "The sentence moves to where it is used, and the pair is opened without a helper function.", now: now("proverb"), then: after("proverb") },
  { name: "Run-length encoding", note: "One line says what a run becomes.", now: now("run-length-encoding"), then: after("run-length-encoding") },
  { name: "Acronym", note: "A pattern takes the first letter, so there is no default that can never be used. Whether this reads better than the chain is a matter of taste.", now: now("acronym"), then: after("acronym") },
  { name: "Perfect numbers", note: "A cost. This one leaned on repeats being dropped (2 divides 4 twice), so it would break, and has to say `unique`.", now: now("perfect-numbers"), then: after("perfect-numbers") },
  { name: "Word count", note: "The other cost: `unique` again. The words now come in the order they are first said, not sorted.", now: now("word-count"), then: after("word-count") },
];

export const OPTIONS = [
  { name: "A. One rule for each source (recommended)", note: "A list gives every element in order. Facts come sorted, each once. No new notation.", code: `fact owns("bo", "car"), owns("al", "car")

show [x * 2 for x in [3, 1, 3]]
show [x for x in [3, 1, 3].unique()]
watch people = [who for owns(who, _)]` },
  { name: "B. Two notations", note: "`for` goes through lists, `where` asks about facts. You always see which. But every query over facts has to be rewritten, and one that uses both has no obvious form.", code: `fact owns("bo", "car"), owns("al", "car")

show [x * 2 for x in [3, 1, 3]]
show [x for x in [3, 1, 3].unique()]
watch people = [who where owns(who, _)]`, sketch: true },
  { name: "C. A warning", note: "Nothing changes, and the editor points at a list with an order to lose. Safe, but the natural way to write it stays the wrong one.", code: `fact owns("bo", "car"), owns("al", "car")

show [3, 1, 3].map(x => x * 2)
show [x for x in [3, 1, 3]]  // warning: sorts, drops repeats
watch people = [who for owns(who, _)]` },
];

const LUHN = now("luhn"), SPACE = now("space-age"), SADDLE = now("saddle-points"), PROTEIN = code(now("protein-translation")), PANGRAM = code(now("pangram")), HAMMING = code(now("hamming"));

export const MORE: { name: string; note: string; now: string; then: string; sketch?: boolean }[] = [
  {
    name: "Text and list helpers",
    note: "Needs only a library: `chars`, `digit`, `numbered`, `replace`, `repeat`, `pad_left` and a few more. It exists as a draft written in Floor, and the right side runs with it.",
    now: LUHN,
    then: swap(LUHN,
      ['fn is_digit(c) is "0123456789".contains(c)\n\n', ""],
      ['code.split("")', "code.chars()"],
      ["all(cs, is_digit)", "cs.all(c => c.digit() != None)"]),
  },
  {
    name: "Numbered lists",
    note: "Four solutions write `numbered` and two write the same thing as `indexed`. Also only a library.",
    now: SADDLE,
    then: swap(SADDLE,
      ["fn numbered(xs) is zip(range(1, len(xs) + 1), xs)\n\n", ""],
      ["in numbered(rows)", "in rows.numbered(1)"],
      ["in numbered(heights)", "in heights.numbered(1)"]),
  },
  {
    name: "Go on if there is a value",
    note: "`and_then` passes on a missing value, so only the case that matters is written. The draft library has it. A `map` for options would drop the inner `Some` as well.",
    now: SPACE,
    then: swap(SPACE, [`is match orbital_period[planet] {
  Some(period) => Some(two_decimals(earth_years(seconds) / period)),
  None => None,
}`, `is
  orbital_period[planet].and_then(period => Some(two_decimals(earth_years(seconds) / period)))`]),
  },
  {
    name: "Patterns in lambdas",
    note: "Clauses, `match` and `for` all take patterns, and a lambda doesn't. With the list proposal this matters less, because `for [x, y] in …` does the same job.",
    now: HAMMING,
    then: swap(HAMMING, ["fn differ([a, b]) is a != b\n\n", ""], [".count(differ)", ".count(([x, y]) => x != y)"]),
    sketch: true,
  },
  {
    name: "Either pattern",
    note: "The codons become a table again, instead of guards that hide one.",
    now: PROTEIN,
    then: swap(PROTEIN,
      ['protein(codon) if ["UUU", "UUC"].contains(codon)', 'protein("UUU" | "UUC")'],
      ['protein(codon) if ["UUA", "UUG"].contains(codon)', 'protein("UUA" | "UUG")'],
      ['protein(codon) if ["UCU", "UCC", "UCA", "UCG"].contains(codon)', 'protein("UCU" | "UCC" | "UCA" | "UCG")'],
      ['protein(codon) if ["UAU", "UAC"].contains(codon)', 'protein("UAU" | "UAC")'],
      ['protein(codon) if ["UGU", "UGC"].contains(codon)', 'protein("UGU" | "UGC")']),
    sketch: true,
  },
  {
    name: "Constants",
    note: "11 solutions have a function without arguments that is really a value. This gives it a name and drops the empty brackets.",
    now: PANGRAM,
    then: swap(PANGRAM, ["fn alphabet() is", "let alphabet is"], ["is alphabet().all", "is alphabet.all"]),
    sketch: true,
  },
  {
    name: "Rules with an input",
    note: "The largest one, and only a direction. Ten puzzles carry a name such as `g` through every row, because rules see one fixed world. Here a function states the facts that its rules should see.",
    now: code(SADDLE),
    then: `// Saddle Points: the good trees for a tree house, tallest in their row and shortest in their column.

fn numbered(xs) is zip(range(1, len(xs) + 1), xs)

relation grid(rows)
rule tree(row, column, height) if
  grid(rows), [row, heights] in numbered(rows), [column, height] in numbered(heights)

rule good_tree(row, column) if
  tree(row, column, height),
  forall tree(row, _, other) { other <= height },
  forall tree(_, column, other) { other >= height }

fn saddle_points(rows) is
  [[row, column] for good_tree(row, column)] given grid(rows)`,
    sketch: true,
  },
];
