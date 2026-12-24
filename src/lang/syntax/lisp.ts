import { commentsOf } from "../core/compare.ts";
import { FloorError } from "../core/errors.ts";
import { REFERENCE_WORDS, type Concept, type Frontend } from "../core/frontend.ts";
import type { Program, Stmt } from "../core/model.ts";
import { body, statement, stmt } from "./lisp-body.ts";
import { declaration, declarations, header, testBody, testGoal } from "./lisp-decl.ts";
import { ex, expr, typeText } from "./lisp-expr.ts";
import { head, readForms, whileAsking } from "./lisp-reader.ts";

const words: Partial<Record<Concept, string>> = {
  assign: "set!", send: "send", eq: "=", implements: "implements", neck: "",
};

function parse(src: string): Program {
  const comments: { offset: number; text: string }[] = [];
  const forms = readForms(src, (offset, text) => comments.push({ offset, text }));
  const program: Program = { decls: declarations(forms, src) };
  let i = 0, end = 0;
  function leading(until: number) {
    const lines: (string | null)[] = [];
    const gap = (to: number) => {
      if (end && /\n\s*\n/.test(src.slice(end, to))) lines.push(null);
    };
    while (i < comments.length && comments[i].offset < until) {
      const { offset, text } = comments[i++];
      gap(offset);
      lines.push(text);
      end = offset + text.length + 1;
    }
    gap(until);
    return lines;
  }
  for (const d of program.decls) {
    const before = leading(d.loc.offset);
    // Keep nested notes with their enclosing declaration when reformatting.
    while (i < comments.length && comments[i].offset < d.loc.end) before.push(comments[i++].text);
    if (before.length) d.c = { before };
    end = d.loc.end;
    if (comments[i] && !src.slice(end, comments[i].offset).includes("\n")) {
      const { offset, text } = comments[i++];
      (d.c ??= {}).after = text;
      end = offset + text.length + 1;
    }
  }
  if (i < comments.length) program.c = { trailing: leading(src.length) };
  return program;
}

function print(p: Program): string {
  const lines: string[] = [];
  function notes(cs?: (string | null)[]) {
    for (const c of cs ?? []) {
      if (c === null) { if (lines.length && lines.at(-1)) lines.push(""); }
      else lines.push(";" + c.trimEnd().replaceAll("\n", "\n;"));
    }
  }
  for (const d of p.decls) {
    notes(d.c?.before);
    notes(commentsOf({ ...d, c: undefined }).map(t => t ? " " + t : ""));
    const after = d.c?.after?.trimEnd();
    lines.push(declaration(d) + (after === undefined ? "" : "  ;" + after.replaceAll("\n", "\n;")));
    notes(d.c?.trailing);
  }
  notes(p.c?.trailing);
  return lines.join("\n").trimEnd() + "\n";
}

export const lisp: Frontend & {
  parse(src: string): Program;
  print(p: Program): string;
  printStmts(ss: Stmt[]): string;
} = {
  name: "lisp", parse, print,
  word: c => words[c] ?? REFERENCE_WORDS[c],
  parseExpr(src) {
    const fs = readForms(src);
    if (fs.length !== 1) throw new FloorError("Expected one expression", fs[1]?.loc, "syntax");
    return expr(fs[0]);
  },
  parseQuery(src) {
    const fs = readForms(src);
    const items = fs.length === 1 && fs[0].text === "(" && head(fs[0]) === "query" ? fs[0].items.slice(1) : fs;
    if (!items.length) throw new FloorError("Expected a query", fs[0]?.loc, "syntax");
    return body(items);
  },
  parseQuestion(src) {
    const fs = whileAsking(() => testBody(readForms(src)));
    if (!fs.length) throw new FloorError("Expected a query", undefined, "syntax");
    return fs;
  },
  parseStmts: src => readForms(src).map(stmt),
  printQuery: q => q.map(testGoal).join(" "),
  printExpr: ex,
  printType: typeText,
  printHeader: header,
  printStmts: ss => ss.map(statement).join("\n"),
};
