// The boundary between meaning and notation.
//
// The semantic layer never imports a parser or printer. When it needs text (a host
// typing a query into the console, or an error message that names a keyword), it
// asks a Frontend, which the syntax layer provides. Swapping the Frontend changes
// how Floor looks without touching what it does.

import type { BodyItem, Decl, Expr, Stmt, TypeExpr } from "./model.ts";

/**
 * Concepts that have a spelling in the surface syntax. Error messages refer to
 * these, never to literal keywords, so they read correctly in any syntax.
 */
export type Concept =
  // keywords
  | "type" | "fn" | "let" | "then" | "else" | "match" | "case" | "true" | "false" | "show"
  | "rel" | "fact" | "rule" | "never" | "warn" | "watch" | "for"
  | "actor" | "interface" | "implements" | "state" | "private" | "on" | "spawn" | "self"
  | "insert" | "retract" | "emit" | "when" | "now" | "key" | "prev" | "test" | "expect" | "without"
  | "once" | "historically" | "since" | "forall" | "always" | "eventually" | "leads_to" | "within" | "only_after"
  | "from" | "use"
  // operators and notation
  | "not" | "and" | "or" | "assign" | "send" | "neck" | "spread" | "concat" | "eq" | "wild";

export interface Frontend {
  /** A short name for the notation, e.g. "classic". */
  readonly name: string;
  /** How a concept is written, e.g. word("assign") is ":=" in classic Floor. */
  word(c: Concept): string;
  parseQuery(src: string): BodyItem[];
  parseExpr(src: string): Expr;
  parseStmts(src: string): Stmt[];
  printQuery(q: BodyItem[]): string;
  printExpr(e: Expr): string;
  printType(t: TypeExpr): string;
  /** A one-line summary of a declaration's header, e.g. `when total(t), t > 5`. */
  printHeader(d: Decl): string;
}

/**
 * Spellings used when no frontend is given (for example when a tool builds a model
 * directly). They match classic Floor so messages stay readable.
 */
export const REFERENCE_WORDS: Record<Concept, string> = {
  type: "type", fn: "fn", let: "let", then: "then", else: "else", match: "match", case: "case",
  true: "true", false: "false", show: "show", rel: "rel", fact: "fact", rule: "rule", never: "never",
  warn: "warn", watch: "watch", for: "for", actor: "actor", interface: "interface", implements: ":",
  state: "state", private: "private", on: "on", spawn: "spawn", self: "self", insert: "insert",
  retract: "retract", emit: "emit", when: "when", now: "now", key: "key", prev: "prev", test: "test", expect: "expect",
  without: "without", once: "once", historically: "historically", since: "since", forall: "forall",
  always: "always", eventually: "eventually", leads_to: "leads to", within: "within", only_after: "only after", from: "from", use: "use", not: "not", and: "and", or: "or",
  assign: ":=", send: "<-", neck: ":-", spread: "...", concat: "++", eq: "==", wild: "_",
};

/** Quote a concept for an error message: `'<word>'`, or a description if it has no spelling. */
export function quoteWord(fe: Pick<Frontend, "word"> | null | undefined, c: Concept, fallback?: string): string {
  const w = fe ? fe.word(c) : REFERENCE_WORDS[c];
  return w ? `'${w}'` : (fallback ?? `a ${c}`);
}
