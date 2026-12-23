import { readFileSync } from "node:fs";
import { Rec } from "../src/lang/semantics/values.ts";
import { describe, expect, it } from "vitest";
import { camel, compile, every, Floor, hostContract, manual, onInput, printWit, show, toWit, typedExports, witCodec, witName, witPlan, type TickRecord } from "../src/lang/index.ts";

const example = (f: string) => readFileSync(new URL(`../examples/${f}`, import.meta.url), "utf8");
const embedding = example("07-embedding.floor");

describe("the host contract", () => {
  it("says what the host brings and what the program offers", () => {
    const c = hostContract(compile(example("06-effects.floor")));
    expect(c.clock).toEqual({ scheduled: [1, 2, 7], readsClock: true });
    expect(c.effects).toMatchObject([{ name: "print", params: [{ name: "arg1", type: "String" }], from: ["Desk.lend", "Desk.give_back", "when"] }]);
    expect(c.inputs).toMatchObject([{
      actor: "desk", cls: "Desk",
      messages: [
        { name: "lend", params: [{ name: "title", type: "String" }, { name: "who", type: "String" }] },
        { name: "give_back", params: [{ name: "title", type: "String" }] },
      ],
    }]);
    expect(c.functions.map((f) => `${f.name} ${f.effects.join(",")}`)).toEqual(["fee ", "available reads"]);
    expect(c.signals.map((s) => s.query)).toEqual(["Desk.loan(_, title, who, due)", "busy_reader(who)"]);
    expect(c.canReject).toBe(false);
  });

  it("a program written for its host schedules nothing, and can reject a tick", () => {
    const c = hostContract(compile(embedding));
    expect(c.clock.scheduled).toEqual([]);
    expect(c.canReject).toBe(true);
    expect(c.effects.map((e) => `${e.name}/${e.params.length}`)).toEqual(["heater/2", "notify/1"]);
  });

  it("classes made only at run time are inputs too", () => {
    const c = hostContract(compile("actor Cart() { pub on add(item: String) { } }\nactor Shop() { pub on open() { let c = spawn Cart() } }\nspawn @shop = Shop()"));
    expect(c.inputs.map((i) => `${i.actor ?? "*"}:${i.cls}`)).toEqual(["shop:Shop", "*:Cart"]);
  });

  it("prints as a WIT world", () => {
    const wit = toWit(hostContract(compile(example("06-effects.floor"))), "library");
    expect(wit).toContain("package floor:library;");
    expect(wit).toContain("  print: func(arg1: string);");
    expect(wit).toContain("  desk-lend: func(actor: actor, title: string, who: string) -> result<_, string>;");
    expect(wit).toContain("  fee: func(days-late: f64) -> result<f64, string>;");
    expect(wit).toContain("  desk-loan: func() -> list<tuple<string, string, f64>>;");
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
    expect(effects.sort()).toEqual(['heater("hall", On(25))', 'heater("study", On(100))', 'notify("2 rooms are heating")']);
  });

  it("onInput settles: the ticks one input causes run before the host hears back", () => {
    const rt = Floor.start(`
actor Relay(n) { pub on ping(k: Number) { if k > 0 { self <- ping(k - 1) } else { emit done(n) } } }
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
    const rt = Floor.start("actor A() { pub on go() { self <- go() } }\nspawn @a = A()");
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
      heater: (room: string, power: { tag: string; val?: number }) => { seen.push(`heater ${room} ${power.val ?? power.tag}`); },
      notify: (msg: string) => { seen.push(`notify ${msg}`); },
    });
    return { c, seen };
  };

  it("plans one WIT function per effect, message, watch and pure function", () => {
    const plan = witPlan(hostContract(compile(embedding)), "embedding");
    expect(plan.types).toEqual([
      { name: "power", type: "Power", shown: "type Power = Off | On(pct: Number)", enum: false, cases: [{ name: "off", ctor: "Off", args: [] }, { name: "on", ctor: "On", args: ["f64"] }] },
      { name: "band-type", type: "Band", shown: "type Band = Cold | Cool | Comfortable | Warm", enum: true, cases: ["Cold", "Cool", "Comfortable", "Warm"].map((c) => ({ name: c.toLowerCase(), ctor: c, args: [] })) },
      {
        name: "advice-result", type: "{band: Band, power: Power}", shown: "{band: Band, power: Power}", enum: false, cases: [],
        record: [{ name: "band", field: "band", type: { def: "band-type" } }, { name: "power", field: "power", type: { def: "power" } }],
      },
    ]);
    expect(plan.effects.map((e) => `${e.name}(${e.params.map((p) => `${p.name}: ${printWit(p.type)}`).join(", ")})`)).toEqual(["heater(room: string, power: power)", "notify(text: string)"]);
    expect(plan.inputs.map((i) => `${camel(i.name)}(${i.params.map((p) => printWit(p.type)).join(", ")})`)).toEqual(["roomReading(actor, f64)", "roomSetTarget(actor, f64)"]);
    expect(plan.signals.map((s) => `${s.name}: ${s.cols.map(printWit).join(", ")}`)).toEqual(["heat: string, f64", "feels: string, band-type"]);
    expect(plan.functions.map((f) => `${f.name} -> ${printWit(f.result)}`)).toEqual(["fahrenheit -> f64", "demand -> f64", "band -> band-type", "advice -> advice-result"]);
  });

  it("nothing reaches the host before the first step, which runs tick 0", () => {
    const { c, seen } = world();
    expect(c.clock.now()).toBe(-1);
    expect(c.clock.idle()).toBe(false);
    expect(c.signals.heat()).toEqual([]);
    expect(seen).toEqual([]);
    expect(c.clock.step()).toEqual({ number: 0, rejected: false, errors: [] });
    expect(seen).toEqual(["heater hall 50", "heater study off"]);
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
    expect(c.functions.band(22)).toBe("comfortable"); // an enum case
    expect(c.functions.advice(18, 21)).toEqual({ band: "cool", power: { tag: "on", val: 75 } }); // a record
    const div = typedExports(compile("pub fn ratio(a: Number, b: Number): Number = a / b"), {});
    expect(() => div.functions.ratio(1, 0)).toThrow("Division by zero");
  });

  it("declared types cross as variants, with arguments as declared or inferred", () => {
    const src = `type Shape = Circle(r: Number) | Rect(w: Number, h: Number)
pub fn grow(s: Shape): Shape = match s { Circle(r) => Circle(r * 2), Rect(w, h) => Rect(w * 2, h * 2) }
pub fn sizes(s: Shape) = match s { Circle(r) => [r], Rect(w, h) => [w, h] }
pub fn biggest(xs: [Number]) = if len(xs) == 0 then None else Some(max(xs))`;
    const prog = compile(src);
    const wit = toWit(hostContract(prog));
    expect(wit).toContain("  variant shape {\n    circle(f64),\n    rect(tuple<f64, f64>),\n  }");
    expect(wit).toContain("  grow: func(s: shape) -> result<shape, string>;");
    expect(wit).toContain("  sizes: func(s: shape) -> result<list<f64>, string>;");
    expect(wit).toContain("  biggest: func(xs: list<f64>) -> result<option<f64>, string>;");
    const c = typedExports(prog, {});
    expect(c.functions.grow({ tag: "rect", val: [2, 3] })).toEqual({ tag: "rect", val: [4, 6] });
    expect(c.functions.sizes({ tag: "circle", val: 5 })).toEqual([5]);
    expect(c.functions.biggest([1, 7, 3])).toBe(7);
    expect(c.functions.biggest([])).toBeUndefined();
    expect(() => c.functions.grow({ tag: "square", val: 1 })).toThrow('"square" is not a Shape: it is one of circle, rect');
  });

  it("actors cross as their id", () => {
    const prog = compile("actor Cat(name: String) { pub relation chased(b: Cat)  pub on chase(who: Cat) { insert chased(who) } }\nspawn @tom = Cat(\"Tom\")\nspawn @kit = Cat(\"Kit\")\nshow Cat.chased(a, b)");
    expect(toWit(hostContract(prog))).toContain("cat-chase: func(actor: actor, who: actor) -> result<_, string>;");
    const c = typedExports(prog, {});
    c.clock.step();
    c.inputs.catChase("tom", "@kit");
    c.clock.step();
    expect(c.signals.catChased()).toEqual([["tom", "kit"]]);
  });

  it("records cross as WIT records, named where they first cross", () => {
    const src = `type Band = Cold | Warm
pub fn birthday(person: {name: String, age: Number}) = {...person, age: person.age + 1}
pub fn status(have: Number, want: Number) = {band: if have > 20 then Warm else Cold, demand: want - have}
pub fn crowd(people: [{age: Number, name: String}]) = len(people)
pub fn older(p) = p.age + 1
pub fn rename(person: {name: String, age: Number}, to: String) = {...person, name: to, nick: person.name}
actor Room(name) { pub on report(reading: {celsius: Number, humidity: Number}) { emit log(reading) } }
spawn @hall = Room("hall")`;
    const prog = compile(src);
    const wit = toWit(hostContract(prog));
    expect(wit).toContain("  record person {\n    name: string,\n    age: f64,\n  }");
    expect(wit).toContain("  record status-result {\n    band: band,\n    demand: f64,\n  }");
    expect(wit).toContain("  birthday: func(person: person) -> result<person, string>;"); // one shape, one record
    expect(wit).toContain("  crowd: func(people: list<person>) -> result<f64, string>;"); // whatever the order of its fields
    expect(wit).toContain("  older: func(p: value) -> result<value, string>;"); // p has an age, and maybe more
    expect(wit).toContain("  rename: func(person: person, to: string) -> result<rename-result, string>;");
    expect(wit).toContain("  log: func(reading: reading);");
    const seen: unknown[] = [];
    const c = typedExports(prog, { log: (r: unknown) => { seen.push(r); } });
    expect(c.functions.birthday({ name: "Ana", age: 31 })).toEqual({ name: "Ana", age: 32 });
    expect(c.functions.status(25, 21)).toEqual({ band: "warm", demand: -4 });
    expect(c.functions.crowd([{ name: "Ana", age: 1 }, { name: "Ben", age: 2 }])).toBe(2);
    expect(c.functions.rename({ name: "Ana", age: 31 }, "Annie")).toEqual({ name: "Annie", age: 31, nick: "Ana" });
    c.clock.step();
    c.inputs.roomReport("hall", { celsius: 20, humidity: 0.4 });
    c.clock.step();
    expect(seen).toEqual([{ celsius: 20, humidity: 0.4 }]);
    // a value going out must have exactly the record's fields
    const [person] = witPlan(hostContract(prog)).types.filter((t) => t.name === "person");
    expect(() => witCodec([person]).out(prog.interp.call(prog.interp.globals.get("rename") as never, [new Rec({ name: "A", age: 1 }), "B"]), { def: "person" }, "it"))
      .toThrow('it should be {name: String, age: Number}, but is {name: "B", age: 1, nick: "A"}');
  });

  it("types with no single WIT type cross as JSON", () => {
    const src = `type Tree = Leaf | Node(l: Tree, r: Tree)
pub fn mirror(t: Tree): Tree = match t { Leaf => Leaf, Node(l, r) => Node(mirror(r), mirror(l)) }
pub fn either(x: Number) = if x > 0 then "yes" else 0`;
    const prog = compile(src);
    const plan = witPlan(hostContract(prog));
    expect(plan.types).toEqual([]); // recursive: WIT types can't be
    expect(plan.functions.map((f) => printWit(f.result))).toEqual(["value", "value"]);
    const c = typedExports(prog, {});
    const tree = { tag: "Node", args: [{ tag: "Leaf", args: [] }, { tag: "Node", args: [{ tag: "Leaf", args: [] }, { tag: "Leaf", args: [] }] }] };
    expect(JSON.parse(c.functions.mirror(JSON.stringify(tree)) as string)).toEqual({ tag: "Node", args: [tree.args[1], tree.args[0]] });
    expect(c.functions.either(1)).toBe(JSON.stringify("yes"));
    expect(() => witCodec().out("x", "f64", "it")).toThrow("it should be a number");
  });
});

describe("real time and chance are input", () => {
  // the program in docs/embedding.md
  const doc = readFileSync(new URL("../docs/embedding.md", import.meta.url), "utf8");
  const src = /```floor\n(from unstable_random use pick[^]*?)```/.exec(doc)![1];
  const minute = 60_000, start = 1_734_300_000_000;
  const run = (seed: number) => {
    const rt = Floor.start(src);
    const d = onInput(rt, { schedule: () => {} });
    const ask = (q: string) => rt.query(q).rows.map((r) => r.map(show).join(" "));
    d.send("@door", "arrive", ["ana", start, seed]);
    d.flush();
    const greeting = ask("Door.greeting(_, _, text)");
    d.send("@door", "clock", [start + 29 * minute]);
    d.flush();
    const during = ask("Door.session(_, u, _)");
    d.send("@door", "clock", [start + 31 * minute]);
    d.flush();
    return { greeting, during, after: ask("Door.session(_, u, _)"), history: JSON.stringify(rt.history.map((h) => [h.tick, h.messages, h.errors])) };
  };

  it("a session ends half an hour after it began, by the host's clock", () => {
    const { during, after } = run(1);
    expect(during).toEqual(['"ana"']);
    expect(after).toEqual([]);
  });

  it("the same messages give the same history; another seed can greet differently", () => {
    expect(run(1)).toEqual(run(1));
    expect(new Set(Array.from({ length: 12 }, (_, i) => run(i).greeting[0])).size).toBe(3);
  });
});
