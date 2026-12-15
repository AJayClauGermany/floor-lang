import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { camel, compile, every, Floor, hostContract, manual, onInput, outOfFloor, show, toWit, typedExports, witName, witPlan, type TickRecord } from "../src/lang/index.ts";

const example = (f: string) => readFileSync(new URL(`../examples/${f}`, import.meta.url), "utf8");
const embedding = example("07-embedding.floor");

describe("the host contract", () => {
  it("says what the host brings and what the program offers", () => {
    const c = hostContract(compile(example("06-effects.floor")));
    expect(c.clock).toEqual({ scheduled: [1, 2, 7], readsClock: true });
    expect(c.effects).toEqual([{ name: "print", params: [{ name: "arg1", type: "String" }], from: ["Desk.lend", "Desk.give_back", "when"] }]);
    expect(c.inputs).toEqual([{
      actor: "desk", cls: "Desk",
      messages: [
        { name: "lend", params: [{ name: "title", type: "String" }, { name: "who", type: "String" }] },
        { name: "give_back", params: [{ name: "title", type: "String" }] },
      ],
    }]);
    expect(c.functions.map((f) => `${f.name} ${f.effects.join(",")}`)).toEqual(["fee ", "loans_of reads", "available reads", "due_date time"]);
    expect(c.signals.map((s) => s.query)).toEqual(["loan(title, who, due)", "busy_reader(who)"]);
    expect(c.canReject).toBe(false);
  });

  it("a program written for its host schedules nothing, and can reject a tick", () => {
    const c = hostContract(compile(embedding));
    expect(c.clock.scheduled).toEqual([]);
    expect(c.canReject).toBe(true);
    expect(c.effects.map((e) => `${e.name}/${e.params.length}`)).toEqual(["heater/2", "notify/1"]);
  });

  it("classes made only at run time are inputs too", () => {
    const c = hostContract(compile("actor Cart() { on add(item: String) { } }\nactor Shop() { on open() { let c = spawn Cart() } }\nspawn @shop = Shop()"));
    expect(c.inputs.map((i) => `${i.actor ?? "*"}:${i.cls}`)).toEqual(["shop:Shop", "*:Cart"]);
  });

  it("prints as a WIT world", () => {
    const wit = toWit(hostContract(compile(example("06-effects.floor"))), "library");
    expect(wit).toContain("package floor:library;");
    expect(wit).toContain("  print: func(arg1: string);");
    expect(wit).toContain("  desk-lend: func(actor: string, title: string, who: string) -> result<_, string>;");
    expect(wit).toContain("  fee: func(days-late: f64) -> result<f64, string>;");
    expect(wit).toContain("  loan: func() -> list<tuple<string, string, f64>>;");
    expect(wit).toMatch(/world program \{\n  import effects;\n  export inputs;\n  export clock;\n  export signals;\n  export functions;\n\}/);
  });

  it("WIT names are kebab-case, and keywords are escaped", () => {
    expect(["give_back", "Character", "takeOver", "05-story", "list", "x__y"].map(witName)).toEqual(["give-back", "character", "take-over", "n05-story", "%list", "x-y"]);
  });
});

describe("bring your own ticks", () => {
  it("onInput: what is sent in one turn of the event loop is one tick", async () => {
    const rt = Floor.start(embedding);
    const effects: string[] = [];
    const ran: TickRecord[][] = [];
    const d = onInput(rt, { onSettled: (t) => ran.push(t) });
    rt.watch("heat(room, pct)", () => {});
    const opts = (rt as unknown as { opts: { onEffect?: (e: { name: string; args: unknown[] }) => void } }).opts;
    opts.onEffect = (e) => effects.push(`${e.name}(${(e.args as Parameters<typeof show>[0][]).map(show).join(", ")})`);
    d.send("@hall", "reading", [19]);
    d.send("@study", "reading", [17]);
    expect(rt.tick).toBe(0); // nothing yet: the tick runs after this turn
    await Promise.resolve();
    expect(rt.tick).toBe(1);
    expect(ran).toHaveLength(1);
    expect(ran[0][0].messages.map((m) => m.to.id)).toEqual(["hall", "study"]);
    expect(effects.sort()).toEqual(['heater("hall", 25)', 'heater("study", 100)', 'notify("2 rooms are heating")']);
  });

  it("onInput settles: the ticks one input causes run before the host hears back", () => {
    const rt = Floor.start(`
actor Relay(n) { on ping(k: Number) { if k > 0 { self <- ping(k - 1) } else { emit done(n) } } }
spawn @r = Relay(1)`);
    const done: number[] = [];
    let flush = () => {};
    const d = onInput(rt, { schedule: (f) => { flush = f; }, onSettled: (t) => done.push(t.length) });
    d.send("@r", "ping", [3]);
    flush();
    expect(done).toEqual([4]);
    expect(rt.pending).toHaveLength(0);
  });

  it("onInput stops a message loop", () => {
    const rt = Floor.start("actor A() { on go() { self <- go() } }\nspawn @a = A()");
    const d = onInput(rt, { schedule: () => {}, maxTicks: 5 });
    d.send("@a", "go");
    const ran = d.flush();
    expect(ran).toHaveLength(5);
    expect(ran[4].errors[0].message).toMatch(/Stopped after 5 ticks/);
  });

  it("every: a tick per interval, skipping idle ones unless asked", () => {
    let fire = () => {};
    const timers = { setInterval: (f: () => void) => { fire = f; return 1; }, clearInterval: () => { fire = () => {}; } };
    const rt = Floor.start(embedding);
    const d = every(rt, 100, { timers });
    fire();
    expect(rt.tick).toBe(0); // idle: nothing to do
    d.send("@hall", "reading", [21]);
    fire();
    expect(rt.tick).toBe(1);
    d.stop();
    const quiet = Floor.start(embedding);
    const clock = every(quiet, 100, { timers, idleTicks: true });
    fire(); fire();
    expect(quiet.tick).toBe(2); // time passes with nothing to do
    clock.stop();
    fire();
    expect(quiet.tick).toBe(2);
  });

  it("the same inputs give the same history, whoever decides when ticks happen", async () => {
    const inputs: [string, string, number][] = [["@hall", "reading", 15], ["@study", "set_target", 24], ["@hall", "reading", 70], ["@hall", "reading", 22]];
    const byHand = Floor.start(embedding);
    const m = manual(byHand);
    for (const [to, msg, v] of inputs) { m.send(to, msg, [v]); m.step(); }
    const live = Floor.start(embedding);
    const d = onInput(live);
    for (const [to, msg, v] of inputs) { d.send(to, msg, [v]); await Promise.resolve(); }
    const text = (r: TickRecord) => `${r.rejected} ${r.effects.map((e) => e.name + e.args.map(show)).join(";")} ${[...r.derived.get("heat")!.sorted()].map((t) => t.map(show)).join(";")}`;
    expect(live.history.map(text)).toEqual(byHand.history.map(text));
    expect(live.history[3].rejected).toBe(true); // 70°C: the check rolled it back
  });
});

describe("a program's typed world", () => {
  const world = () => {
    const seen: string[] = [];
    const c = typedExports(compile(embedding), {
      heater: (room: string, pct: number) => { seen.push(`heater ${room} ${pct}`); },
      notify: (msg: string) => { seen.push(`notify ${msg}`); },
    });
    return { c, seen };
  };

  it("plans one WIT function per effect, message, watch and pure function", () => {
    const plan = witPlan(hostContract(compile(embedding)), "embedding");
    expect(plan.effects.map((e) => `${e.name}(${e.params.map((p) => `${p.name}: ${p.type}`).join(", ")})`)).toEqual(["heater(room: string, arg2: f64)", "notify(arg1: string)"]);
    expect(plan.inputs.map((i) => `${camel(i.name)}(${i.params.map((p) => p.type).join(", ")})`)).toEqual(["roomReading(string, f64)", "roomSetTarget(string, f64)"]);
    expect(plan.signals.map((s) => `${s.name}: ${s.cols.join(", ")}`)).toEqual(["heat: string, f64", "feels: string, string"]);
    expect(plan.functions.map((f) => `${f.name} -> ${f.result}`)).toEqual(["fahrenheit -> f64", "demand -> f64", "band -> string"]);
  });

  it("nothing reaches the host before the first step, which runs tick 0", () => {
    const { c, seen } = world();
    expect(c.clock.now()).toBe(-1);
    expect(c.clock.idle()).toBe(false);
    expect(c.signals.heat()).toEqual([]);
    expect(seen).toEqual([]);
    expect(c.clock.step()).toEqual({ number: 0, rejected: false, errors: [] });
    expect(seen).toEqual(["heater hall 50", "heater study 0"]);
  });

  it("inputs are typed, checked against the actor's class, and delivered at the next tick", () => {
    const { c, seen } = world();
    c.inputs.roomReading("@hall", 16); // before tick 0: queued for tick 1
    c.clock.step();
    seen.length = 0;
    c.inputs.roomSetTarget("study", 23);
    expect(() => c.inputs.roomReading("@cellar", 1)).toThrow("@cellar is not a Room");
    expect(c.clock.step().number).toBe(1);
    expect(seen).toEqual(["notify study: 23°C (73°F)", "heater hall 100", "heater study 50", "notify 2 rooms are heating"]);
    expect(c.signals.heat()).toEqual([["hall", 100], ["study", 50]]);
    c.inputs.roomReading("hall", 75);
    expect(c.clock.step()).toMatchObject({ number: 2, rejected: true });
  });

  it("pure functions are callable, and their errors are results", () => {
    const { c } = world();
    expect(c.functions.fahrenheit(21)).toBe(70);
    expect(c.functions.band(22)).toBe("comfortable");
    const div = typedExports(compile("fn ratio(a: Number, b: Number): Number = a / b"), {});
    expect(() => div.functions.ratio(1, 0)).toThrow("Division by zero");
  });

  it("values with no WIT type cross as JSON", () => {
    const c = typedExports(compile("type Shape = Circle(r) | Square(s)\nfn grow(s) = match s { Circle(r) => Circle(r * 2), Square(s) => Square(s * 2) }"), {});
    expect(JSON.parse(c.functions.grow(JSON.stringify({ tag: "Square", args: [4] })) as string)).toEqual({ tag: "Square", args: [8] });
    expect(() => outOfFloor("x", "f64", "it")).toThrow("it should be a number");
  });
});
