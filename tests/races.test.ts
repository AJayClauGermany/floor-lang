// A check that two messages of one tick can both pass (semantics/races.ts).
import { describe, expect, it } from "vitest";
import { compile, Floor, show } from "../src/lang/index.ts";

const actor = (handlers: string) => `actor Desk(limit) {
  pub relation seat(n key, who)
  pub relation guest(who, room)
  state sold is 0
  ${handlers}
}
spawn @desk is Desk(2)`;
const warnings = (src: string) => compile(src).warnings.map((w) => `${w.loc!.line}: ${w.message}`);
const BOTH = /^\d+: Two book messages in one tick can both pass this check, and both insert into 'Desk.seat'/;

describe("a check that two messages can both pass", () => {
  it("is what happens", () => {
    const rt = Floor.start(actor("pub on book(n, who) if seat[n] = None { insert seat(n, who) }\n  pub on book(_, _) { }"));
    rt.send("@desk", "book", [1, "Ann"]); rt.send("@desk", "book", [1, "Ben"]);
    expect(rt.step().messages.map((m) => m.status)).toEqual(["handled", "handled"]);
    expect(rt.relation("Desk.seat").map(([, ...r]) => r.map(show).join())).toEqual(['1,"Ben"']);
  });

  it.each([
    ["a guard", "pub on book(n, who) if seat[n] = None { insert seat(n, who) }\n  pub on book(_, _) { }"],
    ["a guard with not", "pub on book(n, who) if not seat(n, _) { insert seat(n, who) }\n  pub on book(_, _) { }"],
    ["an if", "pub on book(n, who) { if seat[n] = None { insert seat(n, who) } }"],
    ["an if in a longer condition, with an else", "pub on book(n, who) { if n < 9 and seat[n] = None { emit booked(n) insert seat(n, who) } else { emit full(n) } }"],
    ["a match", "pub on book(n, who) { match seat[n] { None => { insert seat(n, who) }, Some(_) => { emit full(n) } } }"],
    ["a count", "pub on book(n, who) { if len([m for seat(m, _)]) < limit { insert seat(n, who) } }"],
    ["whoever sent it", "pub on book(n) { if seat[n] = None { insert seat(n, sender) } }"],
  ])("is warned about in %s", (_, src) => {
    expect(warnings(actor(src))).toEqual([expect.stringMatching(BOTH)]);
  });

  it.each([
    ["the same row whoever inserts it", "pub on book(n, who) { if not seat(n, who) { insert seat(n, who) } }"],
    ["a row with nothing of the message in it", "pub on book(n) { if seat[n] = None { insert seat(n, \"taken\") } }"],
    ["another key", "pub on book(n, who) { if seat[n] = None { insert seat(n + 1, who) } }"],
    ["another table", "pub on book(n, who) { if seat[n] = None { insert guest(who, n) } }"],
    ["what the actor keeps itself", "pub on book(n, who) { if sold < limit { sold := sold + 1  insert seat(n, who) } }"],
    ["a loop over the rows", "pub on move(from, to) { for guest(w, from) { insert guest(w, to) } }"],
  ])("but not %s", (_, src) => {
    expect(warnings(actor(src))).toEqual([]);
  });

  it("points at the check", () => {
    const [w] = compile(actor("pub on book(n, who) {\n    if seat[n] = None { insert seat(n, who) }\n  }")).warnings;
    expect([w.loc!.line, w.loc!.col]).toEqual([6, 8]);
  });
});
