import { describe, expect, it } from "vitest";
import { Ctor, Floor, Rec, Ref, show } from "../src/lang/index.ts";

// Messages are checked against their handler's declared types when they are
// delivered. A message that doesn't fit is refused, and the sender is blamed.

const bank = `
type Coin = Gold(weight: Number) | Copper
interface Account { deposit(amount: Number) }
actor Savings(owner: String) : Account {
  pub state balance: Number = 0
  pub on deposit(amount) { balance := balance + amount }
  pub on pay(c: Coin, to: Account, tags: [String], meta: {note: String}, maybe: Option(Number), f: Fn) { }
  pub on poke(x) { }
}
actor Fwd { pub on fwd(target, v) { target <- deposit(v) } }
spawn @acct = Savings("ann")
spawn @f = Fwd()
`;

const refusal = (rt: ReturnType<typeof Floor.run>) => {
  const m = rt.history.at(-1)!.messages[0];
  return m.status === "refused" ? m.error : m.status;
};

describe("messages are checked when they are delivered", () => {
  it("refuses a message from the host that doesn't fit, and blames the host", () => {
    const rt = Floor.run(bank);
    rt.send("@acct", "deposit", ["ten"]);
    const rec = rt.step();
    expect(rec.messages[0]).toMatchObject({ status: "refused", from: "host", error: `Savings.deposit expects a Number for amount, but got "ten"` });
    expect(rec.errors.map((e) => e.message)).toEqual([`deposit("ten") to @acct from the host was refused: Savings.deposit expects a Number for amount, but got "ten"`]);
    expect(rec.rejected).toBe(false);
    rt.send("@acct", "deposit", [5]);
    expect(rt.step().messages[0].status).toBe("handled");
    expect(rt.relation("Savings.balance").map((t) => show(t[1]))).toEqual(["5"]);
  });

  it("takes types from the interface, and leaves unannotated parameters alone", () => {
    const rt = Floor.run(bank);
    rt.send("@acct", "poke", [[1, "two"]]);
    expect(rt.step().messages[0].status).toBe("handled");
  });

  it("blames the actor that sent it, at the line it sent it from", () => {
    const rt = Floor.run(bank);
    rt.perform(`@f <- fwd(@acct, "lots")`);
    const rec = rt.step();
    expect(rec.messages[0]).toMatchObject({ status: "refused", from: "@f", loc: { line: 10 } });
    expect(rec.errors[0]).toMatchObject({ from: "@f", loc: { line: 10 } });
    expect(rec.errors[0].message).toBe(`deposit("lots") to @acct from @f was refused: Savings.deposit expects a Number for amount, but got "lots"`);
  });

  it("checks inside lists, records, options, constructors and actor references", () => {
    const rt = Floor.run(bank);
    const pay = (args: string) => refusal(((rt.perform(`@acct <- pay(${args})`)), rt));
    const ok = `Copper, @acct, ["a"], {note: "n"}, None, (x) => x`;
    expect(pay(ok)).toBe("handled");
    expect(pay(`Gold(2), @acct, [], {note: "n"}, Some(1), len`)).toBe("handled");
    expect(pay(`Gold("x"), @acct, [], {note: "n"}, None, len`)).toBe(`Savings.pay expects a Coin for c, but got Gold("x") (field 1 of Gold, "x", is not a Number)`);
    rt.send("@acct", "pay", [new Ctor("Silver", []), new Ref("acct"), [], new Rec({ note: "n" }), new Ctor("None", []), 0]);
    expect(refusal((rt.step(), rt))).toBe(`Savings.pay expects a Coin for c, but got Silver`);
    expect(pay(`Copper, @f, [], {note: "n"}, None, len`)).toBe(`Savings.pay expects an Account for to, but got @f (it is a Fwd)`);
    expect(pay(`Copper, @nobody, [], {note: "n"}, None, len`)).toBe(`Savings.pay expects an Account for to, but got @nobody (there is no actor @nobody)`);
    expect(pay(`Copper, @acct, ["a", 1], {note: "n"}, None, len`)).toBe(`Savings.pay expects a [String] for tags, but got ["a", 1] (element 2, 1, is not a String)`);
    expect(pay(`Copper, @acct, [], {note: "n", extra: 1}, None, len`)).toBe(`Savings.pay expects a {note: String} for meta, but got {note: "n", extra: 1} (it has a field 'extra')`);
    expect(pay(`Copper, @acct, [], {}, None, len`)).toBe(`Savings.pay expects a {note: String} for meta, but got {} (it has no field 'note')`);
    expect(pay(`Copper, @acct, [], {note: "n"}, Some("x"), len`)).toBe(`Savings.pay expects an Option(Number) for maybe, but got Some("x") (its value, "x", is not a Number)`);
    expect(pay(`Copper, @acct, [], {note: "n"}, None, 3`)).toBe(`Savings.pay expects a Fn for f, but got 3`);
    expect(rt.history.at(-1)!.errors[0].from).toBe("console");
    expect(rt.history.at(-1)!.errors[0].loc).toBeUndefined();
  });

  it("accepts any alternative of a union", () => {
    const rt = Floor.run(`actor A { pub on go(x: Number | String) { } }\nspawn @a = A()`);
    for (const [v, want] of [[1, "handled"], ["s", "handled"], [true, "refused"]] as const) {
      rt.send("@a", "go", [v]);
      expect(rt.step().messages[0].status).toBe(want);
    }
  });
});
