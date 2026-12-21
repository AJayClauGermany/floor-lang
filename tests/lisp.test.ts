import { expect, it } from "vitest";
import { Floor, FloorError, Syntax, preset, show } from "../src/lang/index.ts";

const syntax = new Syntax(preset("lisp"));

it("executes handwritten Lisp and accepts prefix queries", () => {
  const rt = Floor.run(`---
syntax: lisp
---
; Smoke test: no conversion from classic syntax
(fn square [x: Number] : Number (* x x))
(fact (input 2) (input 3))
(rule (result x (square x)) (input x))
`);
  expect(rt.query("(result x y) (> y 5)").rows.map(row => row.map(show))).toEqual([["3", "9"]]);
});

it("keeps delimiters inside strings and comments out of the reader", () => {
  const e = syntax.parseExpr('; ]\n(strange "a;[b]" (+ 1 2))');
  expect(syntax.printExpr(e)).toBe('(strange "a;[b]" (+ 1 2))');
  const script = '(send @ben (go "lighthouse"))';
  expect(syntax.printStmts(syntax.parseStmts(script))).toBe(script);
});

it("reports syntax errors at the offending form", () => {
  expect(() => syntax.parse("; note\n(show [1 2)")).toThrowError(expect.objectContaining({
    phase: "syntax", loc: expect.objectContaining({ line: 2, col: 11 }),
  }));
  for (const src of ['(show "oops)', '(fn f [x] x', '()', '(show (+ 1))', '(when []) )']) {
    expect(() => syntax.parse(src), src).toThrow(FloorError);
  }
});
