// Source spans and errors. Spans are metadata on the semantic model: they say where
// a node came from (for error messages) but never change what it means.

export interface Loc {
  line: number; // 1-based
  col: number; // 1-based
  offset: number; // 0-based character offset
  end: number; // offset just past the node
}

export class FloorError extends Error {
  constructor(
    message: string,
    public loc?: Loc,
    public phase: "syntax" | "check" | "runtime" = "runtime",
  ) {
    super(message);
  }
  describe(): string {
    return this.loc ? `${this.loc.line}:${this.loc.col}: ${this.message}` : this.message;
  }
}

/** A span for nodes built by tools rather than parsed from text. */
export const NOWHERE: Loc = { line: 0, col: 0, offset: 0, end: 0 };
