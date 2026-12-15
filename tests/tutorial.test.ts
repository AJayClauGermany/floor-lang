// The tutorial's lessons must keep working as the language changes: every lesson's
// code runs in every syntax, its tasks aren't already done, and its answers do them.

import { describe, expect, it } from "vitest";
import { DEFAULT_SYNTAX, PRESETS, Syntax } from "../src/lang/index.ts";
import { LESSONS, inSyntax, makeFmt, runSource, solve } from "../src/playground/lessons.ts";

const syntaxes = PRESETS.map((p) => new Syntax(p.options, p.id));

describe("tutorial", () => {
  it("has unique lesson ids", () => {
    expect(new Set(LESSONS.map((l) => l.id)).size).toBe(LESSONS.length);
  });

  for (const lesson of LESSONS) {
    describe(lesson.id, () => {
      for (const syn of syntaxes) {
        it(`works in the ${syn.name} syntax`, () => {
          const f = makeFmt(syn);
          // text renders
          expect(lesson.body(f)).not.toContain("undefined");
          for (const t of lesson.tasks) { t.text(f); t.hint?.(f); }
          lesson.recap?.(f);

          // the starter code reads in this syntax, and runs unless it is broken on purpose
          const starter = inSyntax(syn, lesson.code, "program");
          if (syn !== DEFAULT_SYNTAX) expect(starter).not.toBe(lesson.code);
          const before = runSource(starter, syn);
          expect(before.ok, `starter of ${lesson.id}`).toBe(!lesson.broken);

          // checked tasks start undone (the syntax lesson's is done by choosing a syntax)
          for (const [i, t] of lesson.tasks.entries()) {
            if (!t.check || lesson.id === "syntax") continue;
            expect(t.check(before), `${lesson.id} task ${i + 1} is done before starting`).toBe(false);
          }

          // the answers, written in this syntax, do every task
          const { src, typed } = solve(lesson);
          const after = runSource(inSyntax(syn, src, "program"), syn, typed.map((line) =>
            inSyntax(syn, line, /^why\b/.test(line) ? "why" : /<-/.test(line) ? "stmts" : "query")));
          expect(after.ok, `solved ${lesson.id}`).toBe(true);
          for (const [i, t] of lesson.tasks.entries()) {
            if (!t.check || (lesson.id === "syntax" && syn.name === "recommended")) continue;
            expect(t.check(after), `${lesson.id} task ${i + 1} with its answer`).toBe(true);
          }
        });
      }
    });
  }
});
