// Source spans and errors. Spans are metadata on the semantic model: they say where
// a node came from (for error messages) but never change what it means.

export interface Loc {
  line: number; // 1-based
  col: number; // 1-based
  offset: number; // 0-based character offset
  end: number; // offset just past the node
  file?: string; // the imported file it is in; absent in the program's own file
}

export class FloorError extends Error {
  /** The message already says which values it failed for (interp.ts). */
  named?: boolean;
  /** A limit was reached: stop the whole evaluation, whatever the other conditions say. */
  fatal?: boolean;
  constructor(
    message: string,
    public loc?: Loc,
    public phase: "syntax" | "check" | "runtime" = "runtime",
  ) {
    super(message);
  }
  describe(): string {
    return this.loc ? `${this.loc.file ? `${this.loc.file}:` : ""}${this.loc.line}:${this.loc.col}: ${this.message}` : this.message;
  }
}

/** Places in a question from outside start here, so that none is a place in the program too (semantics/questions.ts). */
export const OUTSIDE = 2 ** 40;

/** A place in words, for messages: `line 3`, or `line 3 of dice.floor` in an imported file. */
export const lineOf = (loc: Loc) => loc.offset >= OUTSIDE ? "given in the question" : `line ${loc.line}${loc.file ? ` of ${loc.file}` : ""}`;

/** Places in reading order: the program's own file first, then each imported one. */
export const byPlace = (a?: Loc, b?: Loc) =>
  (a?.file ?? "") < (b?.file ?? "") ? -1 : (a?.file ?? "") > (b?.file ?? "") ? 1 : (a?.offset ?? 0) - (b?.offset ?? 0);

/** A span for nodes built by tools rather than parsed from text. */
export const NOWHERE: Loc = { line: 0, col: 0, offset: 0, end: 0 };
