// What to write instead of a sign or a word that Floor doesn't have.
//
// People bring them from mathematics, where `≤` is usual and text pasted from a paper is full
// of `×` and `−`, from languages for specifications, and from other programming languages.
// None is a second way to write something: each is an error, and the error says what to write.
// (A function that Floor doesn't have is in semantics/names.ts: only the checker knows it is missing.)

import type { SyntaxOptions } from "./options.ts";
import type { Token } from "./lexer.ts";

const logic = (o: SyntaxOptions) => o.logicOps === "words" ? { and: "and", or: "or", not: "not " }
  : { and: o.logicOps === "c" ? "&&" : "&", or: o.logicOps === "c" ? "||" : "|", not: "!" };
const write = (s: string) => `Write '${s}'`;
const requirement = (o: SyntaxOptions) => `For what has to be so, say what must never be: ${o.words.never} "…" if p(x), ${logic(o).not}q(x)`;
const implies = (o: SyntaxOptions) => `If it means 'implies', write '${o.words.forall} p(x) { q(x) }'`;
const answers = "Leave it out: a query asks whether there is an answer";

/** A character that is in no notation. */
export function insteadOfChar(c: string, o: SyntaxOptions): string | undefined {
  const l = logic(o), full = o.comparisons === "full";
  const plain: Record<string, string> = {
    "≤": full ? "<=" : "", "⩽": full ? "<=" : "", "≥": full ? ">=" : "", "⩾": full ? ">=" : "", "≠": full ? "!=" : "",
    "×": "*", "·": "*", "⋅": "*", "∗": "*", "÷": "/", "∕": "/", "−": "-", "–": "-", "—": "-",
    "∈": "x in xs", "∉": `${l.not}x in xs`, "∋": "x in xs",
    "∧": l.and, "∨": l.or, "¬": l.not.trim(), "≔": o.words.let && o.definition === "is" ? "is" : "=",
    "…": "...",
    "²": "x * x", "³": "pow(x, 3)", "√": "sqrt(x)", "∑": "sum([x for p(x)])", "∏": "product([x for p(x)])",
  };
  const w = plain[c];
  if (w) return write(w);
  if (c === "∀") return write(`${o.words.forall} p(x) { q(x) }`);
  if (c === "∃") return answers;
  if ("⇒→⟹⟶".includes(c)) return implies(o);
  if (c === "'" || c === "‘" || c === "’" || c === "“" || c === "”" || c === "„") return 'A text goes in plain double quotes, "like this"';
  if (c === "\u00a0" || c === "\u202f" || c === "\u2009") return "It is a space of another kind. Write an ordinary one";
  return undefined;
}

/**
 * The sign or word that a notation has no place for, and what to write instead. `token` is where reading
 * stopped, between `before` and `after`. `starting`: an expression should start there, so nothing is on its left.
 */
export function insteadOf(token: Token, before: Token | null, after: Token, starting: boolean, o: SyntaxOptions): [shown: string, instead: string] | undefined {
  const l = logic(o), w = o.words;
  if (token.kind === "punct") {
    const joined = (a: Token | null, b: Token) => (a?.kind === "punct" && b.kind === "punct" && a.loc.end === b.loc.offset ? a.value + b.value : "");
    for (const sign of [joined(before, token), joined(token, after)]) {
      const instead: Record<string, string> = { "**": write("pow(x, 2)"), "<>": write("!="), "/=": write("!="), "->": implies(o), "&&": write(l.and), "||": write(l.or) };
      if (Object.hasOwn(instead, sign)) return [sign, instead[sign]];
    }
    switch (token.value) {
      case "^": return ["^", write("pow(x, 2)")];
      case "|": return starting ? ["|", "For the size of a number, write 'abs(x)'"] : undefined;
      case "!": return starting ? ["!", write(l.not.trim())] : undefined;
      case "=>": return starting ? undefined : ["=>", implies(o)];
      case ":=": return [":=", `It changes an actor's state. For a definition, write '${o.definition === "is" ? "is" : "="}'`];
    }
    return undefined;
  }
  const word = token.value;
  if (starting) return word === w.never && before?.value === w.expect ? [word, write(`${w.expect} ${w.always} ${l.not}p(x)`)] : undefined;
  if (before?.kind === "ident" && before.value === "exists") return ["exists", answers];
  switch (word) {
    case "mod": case "rem": return [word, write("x % 3")];
    case "xor": return [word, write("p != q")];
    case "implies": return [word, write(`${w.forall} p(x) { q(x) }`)];
    case "unless": return [word, `Write ', ${l.not}q(x)' after the other conditions`];
    case "where": return [word, write(o.rules === "if" ? "if" : ":-")];
    case "not": return after.value === "in" ? ["not in", write(`${l.not}x in xs`)] : undefined;
    default: return undefined;
  }
}

/** What a word that starts no declaration is elsewhere. */
export function insteadOfDecl(word: string, o: SyntaxOptions): string | undefined {
  const w = o.words;
  switch (word.toLowerCase()) {
    case "while": case "whenever": case "during":
      return `For what is so as long as p is, write a rule: ${[w.rule, "q(x)", o.rules === "if" ? "if" : ":-", "p(x)"].filter(Boolean).join(" ")}. '${w.when} p(x) { … }' runs once, as p becomes true`;
    case "must": case "shall": case "require": case "requires": case "ensure": case "ensures": case "assert": case "invariant": return requirement(o);
    case "should": return requirement(o).replace(`${w.never} "`, `${w.warn} "`);
    case "feature": case "scenario": case "background": case "example": case "examples":
      return `A scenario is a test: ${w.test} "…" { … ${w.expect} q(x) }`;
    case "given": case "then": return `In a test, facts say what is given and '${w.expect}' what follows: ${w.test} "…" { ${[w.fact, "p(1)"].filter(Boolean).join(" ")}, ${w.expect} q(1) }`;
    case "exists": return answers;
    default: return undefined;
  }
}
