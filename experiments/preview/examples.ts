// What the preview shows. Code marked `sketch` is notation Floor doesn't have, so it isn't run.

const solutions = import.meta.glob<string>("../../examples/exercism/*.floor", { query: "?raw", import: "default", eager: true });
const now = (name: string) => solutions[`../../examples/exercism/${name}.floor`].trimEnd();
/** A solution without its tests. */
const code = (src: string) => src.slice(0, src.search(/^test /m)).trimEnd();
const swap = (src: string, ...pairs: [string, string][]) => pairs.reduce((s, [a, b]) => {
  if (!s.includes(a)) throw new Error(`The example no longer has: ${a}`);
  return s.replace(a, b);
}, src);

const LUHN = now("luhn"), SPACE = now("space-age"), SADDLE = now("saddle-points"), PROTEIN = code(now("protein-translation")), PANGRAM = code(now("pangram"));

const DIFFER = `fn differ([a, b]) is a != b

fn distance(a, b) if len(a) != len(b) is None
fn distance(a, b) is Some(zip(a.split(""), b.split("")).count(differ))`;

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
    note: "Clauses, `match` and `for` all take patterns, and a lambda doesn't. It matters less now that `[… for [x, y] in …]` keeps a list's order and repeats.",
    now: DIFFER,
    then: swap(DIFFER, ["fn differ([a, b]) is a != b\n\n", ""], [".count(differ)", ".count(([x, y]) => x != y)"]),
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
