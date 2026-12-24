// Lisp declarations map directly to the same model as the other Floor syntaxes.
import { numberScenes } from "../core/scenes.ts";
import { isRelationType, type Decl, type EffectKind, type Expr, type Given, type Handler, type Table, type TestItem, type TestQuery } from "../core/model.ts";
import { atom, atomText, body, goals, statement, stmt } from "./lisp-body.ts";
import { ex, expr, params, paramsText, typeExpr, typeText } from "./lisp-expr.ts";
import { hasGiven } from "../core/rewrite.ts";
import { block, check, fail, head, list, name, str, whileAsking, type Form } from "./lisp-reader.ts";

export function declarations(fs: Form[], src?: string): Decl[] {
  const ds = fs.map(f => parseDecl(f, src));
  numberScenes(ds);
  return ds;
}

// Constructor fields and annotated rule heads use the parameter grammar inline.
function fields(f: Form) {
  const [id, ...items] = list(f);
  check(f, 1, Infinity);
  const ps = params({ text: "[", items, loc: f.loc });
  return { name: name(id), fields: ps.params, types: ps.types };
}

function effects(f: Form): EffectKind[] {
  // As in the other syntaxes, unknown effects are diagnosed by the checker.
  return list(f).slice(1).map(name) as EffectKind[];
}

export function decl(f: Form): Decl {
  return parseDecl(f);
}

function parseDecl(f: Form, src?: string): Decl {
  const xs = list(f), loc = f.loc;
  const k = head(f);
  switch (k) {
    case "pub": {
      check(f, 2);
      const d = parseDecl(xs[1], src);
      if (!["fn", "rel", "alias", "fact", "rule", "type", "typealias", "interface", "actor", "import"].includes(d.k)) fail(f, "pub lets other files import a definition, and there is nothing here to import");
      return { ...d, pub: true, loc };
    }
    case "type": {
      check(f, 3, Infinity);
      // (type Load (Result String Fault)) is a second name; (type (Load T) …) takes types; (type Event | (Loss [of])) has one constructor
      const bar = xs[2].text === "|", over = xs[1].text === "(";
      if (xs.length === 3 && !bar) {
        const [id, ...ps] = over ? list(xs[1]) : [xs[1]];
        return { k: "typealias", name: name(id), params: ps.map(name), of: typeExpr(xs[2]), loc };
      }
      const ctors = xs.slice(bar ? 3 : 2).map(c => c.text === "(" ? fields(c) : { name: name(c), fields: [] });
      if (!ctors.length) fail(f, "Expected a constructor");
      return { k, name: name(xs[1]), ctors, loc };
    }
    case "record": {
      check(f, 3);
      const id = name(xs[1]), ps = params(xs[2]);
      if (new Set(ps.params).size !== ps.params.length) fail(xs[2], `Duplicate field in record '${id}'`);
      return { k: "type", name: id, ctors: [{ name: id, fields: ps.params, types: ps.types }], asRecord: true, loc };
    }
    case "fn": {
      check(f, 4, 8);
      const typed = xs[3].text === ":";
      if (typed) check(f, 6, 8);
      const ret = typed ? typeExpr(xs[4]) : undefined;
      let i = typed ? 5 : 3;
      const fx = i < xs.length - 1 && head(xs[i]) === "!" ? effects(xs[i++]) : undefined;
      let guard: Expr | undefined;
      if (i < xs.length - 1 && head(xs[i]) === "guard") {
        check(xs[i], 2);
        guard = expr(list(xs[i++])[1]);
      }
      check(f, i + 1);
      return { k: "fn", name: name(xs[1]), ...params(xs[2], true), ret, effects: fx, guard, body: expr(xs[i]), loc };
    }
    case "let": {
      check(f, 3, 5);
      const typed = xs[2].text === ":";
      check(f, typed ? 5 : 3);
      return { k: "fn", name: name(xs[1]), params: [], constant: true, ...(typed ? { ret: typeExpr(xs[3]) } : {}), body: expr(xs[xs.length - 1]), loc };
    }
    case "rel": {
      check(f, 3, Infinity);
      const { params: cols, types } = params(xs[2]);
      const d: Extract<Decl, { k: "rel" }> = { k, name: name(xs[1]), cols, types, loc };
      const column = (c: Form) => {
        const i = cols.indexOf(name(c));
        if (i < 0) fail(c, `Unknown column '${c.text}' in '${d.name}'`);
        return i;
      };
      for (const option of xs.slice(3)) {
        const [op, ...args] = list(option);
        check(option, 2, Infinity);
        if (op.text === "key") {
          if (d.keys) fail(option, "List all key columns together");
          d.keys = args.map(column);
        } else if (op.text === "min" || op.text === "max") {
          check(option, 2);
          if (d.lattice) fail(option, "A relation can have only one min or max column");
          d.lattice = { col: column(args[0]), fn: op.text };
        } else fail(option, "Expected (key ...), (min column) or (max column)");
      }
      return d;
    }
    case "alias": {
      check(f, 3, 4);
      const id = name(xs[1]), target = xs[xs.length - 1];
      const cols = xs.length === 4 ? list(xs[2], "[").map(name) : undefined;
      if (!cols && target.text !== "(") return { k, name: id, of: name(target), loc };
      const [of, ...args] = list(target);
      check(target, 1, Infinity);
      return { k, name: id, cols, of: name(of), args: args.map(name), loc };
    }
    case "fact":
      check(f, 2, Infinity);
      return { k, atoms: xs.slice(1).map(atom), loc };
    case "rule": {
      check(f, 3, Infinity);
      const h = xs[1], bs = body(xs.slice(2));
      if (!h.items.some(x => x.text === ":")) return { k: "rule", head: atom(h), body: bs, loc };
      const ps = fields(h);
      if (ps.types?.some(t => t && !isRelationType(t))) fail(h, "Only Relation parameters can be annotated in a rule head");
      const args = ps.fields.map(name => ({ k: "var" as const, name, loc: h.loc }));
      return { k: "rule", head: { rel: ps.name, args, loc: h.loc }, types: ps.types, body: bs, loc };
    }
    case "never": case "warn": {
      check(f, 3, Infinity);
      const message = expr(xs[1]);
      if (message.k !== "str") fail(xs[1], "Expected a message string");
      return { k: "check", level: k, message, body: body(xs.slice(2)), loc };
    }
    case "when":
      check(f, 2, Infinity);
      return { k, body: body(list(xs[1], "[")), block: xs.slice(2).map(stmt), loc };
    case "interface": {
      check(f, 2, Infinity);
      const msgs = xs.slice(2).map(m => {
        const [id, ps] = list(m);
        check(m, 2);
        return { name: name(id), ...params(ps) };
      });
      return { k, name: name(xs[1]), msgs, loc };
    }
    case "actor": return actor(f, src);
    case "spawn": {
      check(f, 3);
      const ref = expr(xs[1]);
      if (ref.k !== "ref") fail(xs[1], "Expected an actor name like @first");
      const { rel: cls, args } = atom(xs[2]);
      return { k, name: ref.name, cls, args, loc };
    }
    case "at": {
      check(f, 2, Infinity);
      const scene = xs[1].text.startsWith('"');
      const n = scene ? 1 : tick(xs[1]);
      if (!n) fail(xs[1], "Tick 0 is the initial state; use a tick of 1 or more");
      const label = scene ? str(xs[1]) : xs[2]?.text.startsWith('"') ? str(xs[2]) : undefined;
      if (scene && !label?.trim()) fail(xs[1], "An 'at' block needs a name that isn't empty");
      return { k: "at", tick: n, label, scene: scene || undefined, block: xs.slice(!scene && label !== undefined ? 3 : 2).map(stmt), loc };
    }
    case "use": {
      check(f, 3, Infinity);
      const lib = !xs[1].text.startsWith('"');
      const items = xs.slice(2).map((x) => {
        if (x.text !== "(") return { name: name(x), loc: x.loc };
        check(x, 3);
        if (head(x) !== "as") fail(x, "Expected a name, or (as name new-name)");
        const [from, to] = [name(x.items[1]), name(x.items[2])];
        if (/^[A-Z]/.test(from) !== /^[A-Z]/.test(to)) fail(x, `'${to}' and '${from}' must both start with a capital, or neither`);
        return { name: from, ...(from !== to ? { as: to } : {}), loc: x.loc };
      });
      return { k: "import", from: lib ? name(xs[1]) : str(xs[1]), ...(lib ? { lib: true as const } : {}), items, loc };
    }
    case "show":
      check(f, 2, Infinity);
      return { k, body: body(xs.slice(1)), loc };
    case "test":
      check(f, 2, Infinity);
      return { k, name: str(xs[1]), items: xs.slice(2).map(testItem), loc };
    default: return fail(f, `Expected a declaration, got (${k} ...)`);
  }
}

function actor(f: Form, src?: string): Decl {
  check(f, 3, Infinity);
  const [, id, ps, ...members] = f.items;
  const order: ("s" | "t" | "h")[] = [], tables: Table[] = [];
  const d: Extract<Decl, { k: "actor" }> = {
    k: "actor", name: name(id), ...params(ps, false, true), implements: [], state: [], handlers: [], order, loc: f.loc,
  };
  let end = ps.loc.end;
  for (const outer of members) {
    const pub = head(outer) === "pub" ? { pub: true as const } : {};
    if (pub.pub) check(outer, 2);
    const m = pub.pub ? list(outer)[1] : outer;
    const xs = list(m), k = head(m);
    const c = src && /\n\s*\n/.test(src.slice(end, outer.loc.offset)) ? { before: [null] } : undefined;
    end = outer.loc.end;
    if (k === "implements") {
      check(m, 2, Infinity);
      d.implements.push(...xs.slice(1).map(name));
    } else if (k === "state") {
      const typed = xs[2]?.text === ":";
      check(m, typed ? 5 : 3);
      const ty = typed ? typeExpr(xs[3]) : undefined;
      d.state.push({ name: name(xs[1]), ty, init: expr(xs[xs.length - 1]), ...pub, loc: outer.loc, c });
      order.push("s");
    } else if (k === "on") {
      check(m, 3, Infinity);
      const h: Handler = { ...pub, name: name(xs[1]), ...params(xs[2], true), body: [], loc: m.loc, c };
      let i = 3;
      if (xs[i] && head(xs[i]) === "!") h.effects = effects(xs[i++]);
      if (xs[i] && head(xs[i]) === "guard") {
        check(xs[i], 2);
        h.guard = expr(list(xs[i++])[1]);
      }
      h.body = xs.slice(i).map(stmt);
      d.handlers.push(h);
      order.push("h");
    } else if (k === "rel") {
      const r = parseDecl(m) as Extract<Decl, { k: "rel" }>;
      if (r.lattice) fail(m, "A min or max column is for rules to compute, and an actor's table is written by its handlers. Declare it outside the actor");
      tables.push({ name: r.name, cols: r.cols, ...(r.types ? { types: r.types } : {}), ...(r.keys ? { keys: r.keys } : {}), ...pub, loc: outer.loc, c });
      order.push("t");
    } else fail(m, "Expected implements, state, rel or on inside an actor, or one of the last three inside (pub ...)");
  }
  return tables.length ? { ...d, tables } : d;
}

function tick(f: Form): number {
  const n = Number(f.text);
  if (!/^\d+$/.test(f.text) || !Number.isSafeInteger(n)) fail(f, "Expected a whole tick number");
  return n;
}

function testItem(f: Form): TestItem {
  const xs = list(f), loc = f.loc;
  const op = head(f);
  if (op === "fact" || op === "spawn" || op === "at") return { k: "given", decl: parseDecl(f) as Given, loc };
  check(f, 2, Infinity);
  if (op === "without") {
    // without "The storm", without 3, without [(clue 0 0 _)]
    check(f, 2);
    if (xs[1].text === "[") return { k: "without", facts: xs[1].items.map(atom), loc };
    return xs[1].text.startsWith('"') ? { k: "without", tick: 0, sceneName: str(xs[1]), loc } : { k: "without", tick: tick(xs[1]), loc };
  }
  if (op !== "expect") fail(f, "A test can have expect and without, and add facts, actors (spawn) and what happens (at)");
  let i = 1;
  const first = xs[i].text;
  const over = first === "always" || first === "eventually" ? first : undefined;
  if (over) i++;
  const neg = xs[i]?.text === "not";
  if (neg) i++;
  const q = xs[i++];
  if (!q) fail(f, "Expected a test query");
  const query = whileAsking(() => testBody(q.text === "[" ? q.items : [q]));
  const it: Extract<TestItem, { k: "expect" }> = { k: "expect", neg, over, body: query, loc };
  if (it.over || i === xs.length) { check(f, i); return it; }
  check(f, i + 2);
  if (xs[i++].text !== "at") fail(xs[i - 1], "Expected at after the query");
  if (xs[i].text.startsWith('"')) it.sceneName = str(xs[i]);
  else it.at = tick(xs[i]);
  return it;
}

/** A query in which `(at t goal …)` says when its goals held, and `(given [setup …] goal)` in which world. */
export function testBody(fs: Form[]): TestQuery[] {
  return fs.map((f): TestQuery => {
    const h = f.text === "(" ? head(f) : "";
    if (h === "at") {
      check(f, 3, Infinity);
      const [, when, ...goals] = f.items;
      const items = testBody(goals);
      return when.text.startsWith('"') ? { k: "at", items, tick: { k: "num", v: 0, loc: when.loc }, sceneName: str(when), loc: f.loc } : { k: "at", items, tick: expr(when), loc: f.loc };
    }
    if (h === "given") {
      check(f, 3);
      const items = testBody([f.items[2]]);
      if (hasGiven(items)) fail(f, "A query is asked in one other world");
      const setup = whileAsking(() => list(f.items[1], "[").map((x) => {
        const it = testItem(x);
        return it.k === "expect" ? fail(x, "Only the setup of the other world goes here") : it;
      }), false);
      return { k: "given", items, setup, loc: f.loc };
    }
    if (h === "forall") {
      check(f, 3);
      return { k: "forall", cond: testBody(list(f.items[1], "[")), then: testBody(list(f.items[2], "[")), loc: f.loc };
    }
    return body([f])[0];
  });
}

// ---------- printing ----------

function compact(start: string, lines: string[]): string {
  const text = [start, ...lines].join(" ") + ")";
  return text.length <= 90 && !text.includes("\n") ? text : block(start, lines);
}

function effectText(fx?: EffectKind[]): string {
  return fx ? ` (${["!", ...fx].join(" ")})` : "";
}

function start(d: Extract<Decl, { k: "actor" | "interface" | "at" | "test" | "when" | "check" }>): string {
  switch (d.k) {
    case "actor": return `(actor ${d.name} ${paramsText(d.params, d.types, undefined, d.pubs)}`;
    case "interface": return `(interface ${d.name}`;
    case "at": {
      const label = d.label !== undefined ? ` ${JSON.stringify(d.label)}` : "";
      return (d.scene ? "(at" : `(at ${d.tick}`) + label;
    }
    case "test": return `(test ${JSON.stringify(d.name)}`;
    case "when": return `(when [${goals(d.body).join(" ")}]`;
    case "check": return `(${d.level} ${ex(d.message)}`;
  }
}

const tableText = (t: Table) => `(rel ${t.name} ${paramsText(t.cols, t.types)}${t.keys ? ` (key ${t.keys.map((i) => t.cols[i]).join(" ")})` : ""})`;

function actorText(d: Extract<Decl, { k: "actor" }>): string {
  const lines: string[] = [];
  if (d.implements.length) lines.push(`(implements ${d.implements.join(" ")})`);
  const order = d.order ?? [...d.state.map(() => "s"), ...(d.tables ?? []).map(() => "t"), ...d.handlers.map(() => "h")];
  let si = 0, ti = 0, hi = 0;
  for (const kind of order) {
    if (kind === "s") {
      const s = d.state[si++];
      if (s.c?.before?.includes(null)) lines.push("");
      const ty = s.ty ? `: ${typeText(s.ty)}` : "";
      const text = compact(`(state ${s.name}${ty}`, [ex(s.init)]);
      lines.push(s.pub ? `(pub ${text})` : text);
    } else if (kind === "t") {
      const t = d.tables![ti++];
      if (t.c?.before?.includes(null)) lines.push("");
      const text = tableText(t);
      lines.push(t.pub ? `(pub ${text})` : text);
    } else {
      const h = d.handlers[hi++];
      if (h.c?.before?.includes(null)) lines.push("");
      const guard = h.guard ? ` (guard ${ex(h.guard)})` : "";
      const signature = `(on ${h.name} ${paramsText(h.params, h.types, h.pats)}${effectText(h.effects)}${guard}`;
      const text = block(signature, h.body.map(statement));
      lines.push(h.pub ? `(pub ${text})` : text);
    }
  }
  return block(start(d), lines).replaceAll("\n  \n", "\n\n");
}

function testText(it: TestItem): string {
  const scene = it.k !== "given" && it.sceneName !== undefined ? JSON.stringify(it.sceneName) : undefined;
  if (it.k === "given") return declaration(it.decl);
  if (it.k === "without") return `(without ${it.facts ? `[${it.facts.map(atomText).join(" ")}]` : scene ?? it.tick})`;
  const query = (bs: TestQuery[]) => {
    const gs = bs.map(testGoal);
    return gs.length === 1 && gs[0].startsWith("(") ? gs[0] : `[${gs.join(" ")}]`;
  };
  const start = `(expect${it.over ? ` ${it.over}` : ""}${it.neg ? " not" : ""}`;
  const parts = [query(it.body)];
  if (scene !== undefined || it.at !== undefined) parts.push(`at ${scene ?? it.at}`);
  return compact(start, parts);
}

export function testGoal(b: TestQuery): string {
  if (b.k === "at") return `(at ${b.sceneName !== undefined ? JSON.stringify(b.sceneName) : ex(b.tick)} ${b.items.map(testGoal).join(" ")})`;
  if (b.k === "given") return `(given [${b.setup.map(testText).join(" ")}] ${b.items.map(testGoal).join(" ")})`;
  if (b.k === "asked" || b.k === "gather") return "…";
  if (b.k === "forall") return `(forall [${b.cond.map(testGoal).join(" ")}] [${b.then.map(testGoal).join(" ")}])`;
  return goals([b])[0];
}

export function declaration(d: Decl): string {
  if (d.pub) return `(pub ${declaration({ ...d, pub: undefined })})`;
  switch (d.k) {
    case "type": {
      if (d.asRecord) return `(record ${d.name} ${paramsText(d.ctors[0].fields, d.ctors[0].types)})`;
      return compact(`(type ${d.name}${d.ctors.length === 1 ? " |" : ""}`, d.ctors.map(c => c.fields.length
        ? `(${c.name} ${paramsText(c.fields, c.types).slice(1, -1)})` : c.name));
    }
    case "typealias": return `(type ${d.params.length ? `(${[d.name, ...d.params].join(" ")})` : d.name} ${typeText(d.of)})`;
    case "fn": {
      const ret = d.ret ? ` : ${typeText(d.ret)}` : "";
      if (d.constant) return compact(`(let ${d.name}${ret}`, [ex(d.body)]);
      const guard = d.guard ? ` (guard ${ex(d.guard)})` : "";
      return compact(`(fn ${d.name} ${paramsText(d.params, d.types, d.pats)}${ret}${effectText(d.effects)}${guard}`, [ex(d.body)]);
    }
    case "rel": {
      const key = d.keys ? ` (key ${d.keys.map(i => d.cols[i]).join(" ")})` : "";
      const lattice = d.lattice ? ` (${d.lattice.fn} ${d.cols[d.lattice.col]})` : "";
      return `(rel ${d.name} ${paramsText(d.cols, d.types)}${key}${lattice})`;
    }
    case "alias": {
      const cols = d.cols ? ` [${d.cols.join(" ")}]` : "";
      const target = d.args ? `(${[d.of, ...d.args].join(" ")})` : d.of;
      return `(alias ${d.name}${cols} ${target})`;
    }
    case "fact": return compact("(fact", d.atoms.map(atomText));
    case "rule": {
      const h = d.types
        ? `(${d.head.rel} ${paramsText(d.head.args.map(e => e.k === "var" ? e.name : ex(e)), d.types).slice(1, -1)})`
        : atomText(d.head);
      return block(`(rule ${h}`, goals(d.body));
    }
    case "check": return block(start(d), goals(d.body));
    case "when": case "at": return block(start(d), d.block.map(statement));
    case "interface": return block(start(d), d.msgs.map(m => `(${m.name} ${paramsText(m.params, m.types)})`));
    case "actor": return actorText(d);
    case "spawn": return compact(`(spawn @${d.name}`, [atomText({ rel: d.cls, args: d.args, loc: d.loc })]);
    case "import": return compact(`(use ${d.lib ? d.from : JSON.stringify(d.from)}`, d.items.map(i => i.as ? `(as ${i.name} ${i.as})` : i.name));
    case "show": return compact("(show", goals(d.body));
    case "test": return block(start(d), d.items.map(testText));
  }
}

/** One line for diagnostics and the playground, omitting statement blocks. */
export function header(d: Decl): string {
  if (d.pub) return header({ ...d, pub: undefined });
  switch (d.k) {
    case "test": case "when": case "check": case "actor": case "at": case "interface":
      return start(d).replace(/\n */g, " ") + ")";
    default: return declaration(d).replace(/\n */g, " ");
  }
}
