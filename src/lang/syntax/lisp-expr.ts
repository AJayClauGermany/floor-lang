import { IN, isIn } from "../core/model.ts";
import type { Annotations, Arm, BinOp, BodyItem, Expr, TypeExpr } from "../core/model.ts";
import { body } from "./lisp-body.ts";
import { testBody, testGoal } from "./lisp-decl.ts";
import { asking, block, check, fail, head, list, name, str, type Form } from "./lisp-reader.ts";

function simple(f: Form): string {
  const n = name(f);
  if (n.includes(".")) fail(f, "Expected a name without dots");
  return n;
}

/** A colon pairs two forms in a parameter vector, record or record type. */
function entries(fs: Form[]): [Form, Form?][] {
  const out: [Form, Form?][] = [];
  for (let i = 0; i < fs.length; i++) {
    const key = fs[i];
    if (fs[i + 1]?.text !== ":") out.push([key]);
    else {
      if (!fs[i + 2]) fail(fs[i + 1], "Expected a form after ':'");
      out.push([key, fs[i + 2]]);
      i += 2;
    }
  }
  return out;
}

export function params(f: Form, patterns = false, pub = false): { params: string[]; types?: Annotations; pats?: Expr[]; pubs?: number[] } {
  const params: string[] = [], types: Annotations = [], pats: Expr[] = [], pubs: number[] = [];
  for (let [key, ty] of entries(list(f, "["))) {
    if (pub && key.text === "(" && head(key) === "pub") {
      check(key, 2);
      pubs.push(params.length);
      key = key.items[1];
    }
    if (patterns) {
      const p = pattern(key);
      if (ty && p.k !== "var") fail(key, "Only a named parameter can have a type");
      pats.push(p);
      params.push(p.k === "var" ? p.name : "_");
    } else params.push(simple(key));
    types.push(ty ? typeExpr(ty) : null);
  }
  return { params, ...(types.some(Boolean) ? { types } : {}), ...(pats.some(p => p.k !== "var") ? { pats } : {}), ...(pubs.length ? { pubs } : {}) };
}

export function paramsText(ps: string[], types?: Annotations, pats?: Expr[], pubs?: number[]): string {
  return `[${ps.map((p, i) => {
    const ty = types?.[i];
    return (pats ? pat(pats[i]) : pubs?.includes(i) ? `(pub ${p})` : p) + (ty ? `: ${typeText(ty)}` : "");
  }).join(" ")}]`;
}

export function typeExpr(f: Form): TypeExpr {
  const { text, items, loc } = f;
  if (text === "[") {
    check(f, 1, Infinity);
    return items.length > 1 ? { k: "tfixed", items: items.map(typeExpr), loc } : { k: "tlist", elem: typeExpr(items[0]), loc };
  }
  if (text === "{") {
    const open = items.at(-1)?.text === "...";
    const fields = entries(open ? items.slice(0, -1) : items).map(([key, ty]) => {
      if (!ty) fail(key, "Expected a field type after ':'");
      return { name: simple(key), ty: typeExpr(ty) };
    });
    return { k: "trec", fields, open, loc };
  }
  if (text === "(") {
    check(f, 1, Infinity);
    if (head(f) === "|") {
      check(f, 3, Infinity);
      return { k: "tunion", alts: items.slice(1).map(typeExpr), loc };
    }
  }
  const key = text === "(" ? items[0] : f;
  if (!/^[A-Z]/.test(key.text)) fail(key, "Expected a type name, like Number or Option");
  return { k: "tname", name: simple(key), args: items.slice(1).map(typeExpr), loc };
}

function form(op: string, args: string[]): string {
  return `(${[op, ...args].join(" ")})`;
}

export function typeText(t: TypeExpr): string {
  switch (t.k) {
    case "tname": return t.args.length ? form(t.name, t.args.map(typeText)) : t.name;
    case "tlist": return `[${typeText(t.elem)}]`;
    case "tfixed": return `[${t.items.map(typeText).join(" ")}]`;
    case "trec": {
      const fields = t.fields.map(x => `${x.name}: ${typeText(x.ty)}`);
      if (t.open) fields.push("...");
      return `{${fields.join(" ")}}`;
    }
    case "tunion": return form("|", t.alts.map(typeText));
  }
}

// Patterns are expressions: variables bind, other expressions can compare by value.
export function pattern(f: Form): Expr { return expr(f); }
export function pat(p: Expr): string { return ex(p); }

function arm(f: Form): Arm<Expr> {
  const parts = list(f, "[");
  check(f, 2, 3);
  const p = pattern(parts[0]);
  if (parts.length === 2) return { pat: p, body: expr(parts[1]) };
  const g = parts[1];
  if (g.text !== "(" || head(g) !== "guard") fail(g, "Expected (guard condition)");
  check(g, 2);
  return { pat: p, guard: expr(g.items[1]), body: expr(parts[2]) };
}

const binary = new Set<string>(["or", "and", "==", "<", ">", "++", "+", "-", "*", "/", "%"] satisfies BinOp[]);
const forms = new Set(["not", "=", "!=", "<=", ">=", "|>", "fn", "if", "let", "match", "lookup", "comp", "interpolate", ".", "var", "call", "|", "in"]);

/** Also used by the query reader to distinguish goals from conditions. */
export function special(s: string): boolean { return binary.has(s) || forms.has(s); }

function application(f: Form): Expr {
  check(f, 1, Infinity);
  const { items, loc } = f;
  const [fn, a, b, c] = items;
  const op = fn.text;
  if (op === "not" || (op === "-" && items.length === 2)) {
    check(f, 2);
    return { k: "unary", op, e: expr(a), loc };
  }
  if (binary.has(op) || op === "=" || op === "!=" || op === "<=" || op === ">=") {
    check(f, 3);
    const l = expr(a), r = expr(b);
    if (op === "!=" || op === "<=" || op === ">=") {
      const cmp = op === "!=" ? "==" : op === "<=" ? ">" : "<";
      return { k: "unary", op: "not", e: { k: "binary", op: cmp, l, r, loc }, loc };
    }
    return { k: "binary", op: op === "=" ? "==" : op as BinOp, l, r, loc };
  }
  switch (op) {
    case "in":
      check(f, 3);
      return { k: "call", fn: { k: "var", name: IN, loc }, args: [expr(a), expr(b)], loc };
    case "|>": {
      check(f, 3);
      const x = expr(a), r = expr(b);
      return r.k === "call" ? { ...r, args: [x, ...r.args], loc } : { k: "call", fn: r, args: [x], loc };
    }
    case "fn": {
      check(f, 3);
      const { params: names, pats, types } = params(a, true);
      if (types) fail(a, "A lambda's parameters have no types");
      return { k: "lambda", params: names, ...(pats ? { pats } : {}), body: expr(b), loc };
    }
    case "|":
      check(f, 3, Infinity);
      return { k: "alt", alts: items.slice(1).map(pattern).flatMap(p => p.k === "alt" ? p.alts : [p]), loc };
    case "if":
      check(f, 4);
      return { k: "if", cond: expr(a), t: expr(b), e: expr(c), loc };
    case "let":
      check(f, 4);
      return { k: "let", pat: pattern(a), value: expr(b), body: expr(c), loc };
    case "match":
      check(f, 2, Infinity);
      return { k: "match", e: expr(a), arms: items.slice(2).map(arm), loc };
    case "lookup":
      check(f, 2, Infinity);
      return { k: "lookup", rel: name(a), keys: items.slice(2).map(expr), loc };
    case "comp":
      check(f, 3, Infinity);
      return { k: "comp", head: expr(a), body: asking ? testBody(items.slice(2)) as BodyItem[] : body(items.slice(2)), loc };
    case "interpolate":
      return { k: "str", parts: items.slice(1).map(p => p.text.startsWith('"') ? str(p) : expr(p)), loc };
    case ".":
      check(f, 3);
      return { k: "field", obj: expr(a), name: simple(b), loc };
    case "var":
      check(f, 2);
      return { k: "var", name: simple(a), loc };
    case "call":
      check(f, 2, Infinity);
      return { k: "call", fn: expr(a), args: items.slice(2).map(expr), loc };
  }
  const args = items.slice(1).map(expr);
  if (/^[A-Z]/.test(op)) {
    const [cls, field, extra] = name(fn).split(".");
    if (!field) return { k: "ctor", name: cls, args, loc };
    if (!extra) return { k: "qcall", cls, name: field, args, loc };
  }
  return { k: "call", fn: expr(fn), args, loc };
}

export function expr(f: Form): Expr {
  const { text, items, loc } = f;
  switch (text) {
    case "(": return application(f);
    case "[": {
      const i = items.findIndex(x => x.text === "...");
      if (i < 0) return { k: "list", items: items.map(expr), loc };
      if (i !== items.length - 2) fail(items[i], "Expected one final list tail after '...'");
      return { k: "list", items: items.slice(0, i).map(expr), rest: expr(items[i + 1]), loc };
    }
    case "{": {
      const spread = head(f) === "...";
      if (spread) check(f, 2, Infinity);
      const fields = entries(spread ? items.slice(2) : items).map(([key, value]) => {
        const n = simple(key);
        return { name: n, value: value ? expr(value) : { k: "var" as const, name: n, loc: key.loc } };
      });
      return { k: "record", spread: spread ? expr(items[1]) : undefined, fields, loc };
    }
    case "true": case "false": return { k: "bool", v: text === "true", loc };
    case "now": case "self": return { k: text, loc };
    case "_": return { k: "wild", loc };
    case "%next": return { k: "var", name: text, loc };
  }
  if (text.startsWith('"')) return { k: "str", parts: [str(f)], loc };
  if (/^@[A-Za-z0-9_]+$/.test(text)) return { k: "ref", name: text.slice(1), loc };
  if (/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)) {
    // As in the other syntaxes, -2 is unary negation of 2.
    const n: Expr = { k: "num", v: Math.abs(Number(text)), loc };
    return text.startsWith("-") ? { k: "unary", op: "-", e: n, loc } : n;
  }
  const [base, ...fields] = name(f).split(".");
  let e: Expr = text.startsWith("?") ? { k: "var", name: base, loc }
    : fields.length ? expr({ ...f, text: base })
    : /^[A-Z]/.test(base) ? { k: "ctor", name: base, args: [], loc }
    : { k: "var", name: base, loc };
  for (const field of fields) e = { k: "field", obj: e, name: field, loc };
  return e;
}

export function ex(e: Expr): string {
  switch (e.k) {
    case "num": case "bool": return String(e.v);
    case "self": case "now": return e.k;
    case "wild": return "_";
    case "ref": return `@${e.name}`;
    case "var": return /^(?:true|false|now|self|_)$|^[A-Z]/.test(e.name) ? `(var ${e.name})` : e.name;
    case "str": {
      if (e.parts.length === 1 && typeof e.parts[0] === "string") return JSON.stringify(e.parts[0]);
      return form("interpolate", e.parts.map(p => {
        if (typeof p === "string") return JSON.stringify(p);
        const s = ex(p);
        // A quoted chunk is literal text, not an embedded string expression.
        return s.startsWith('"') ? `(interpolate ${s})` : s;
      }));
    }
    case "list": {
      const items = e.items.map(ex);
      if (e.rest) items.push(`... ${ex(e.rest)}`);
      return `[${items.join(" ")}]`;
    }
    case "record": {
      const fields = e.fields.map(x => x.value.k === "var" && x.value.name === x.name ? x.name : `${x.name}: ${ex(x.value)}`);
      if (e.spread) fields.unshift(`... ${ex(e.spread)}`);
      return `{${fields.join(" ")}}`;
    }
    case "field": {
      const obj = ex(e.obj);
      return /^[A-Za-z_]\w*(?:\.\w+)*$/.test(obj) ? `${obj}.${e.name}` : `(. ${obj} ${e.name})`;
    }
    case "ctor": return e.args.length ? form(e.name, e.args.map(ex)) : e.name;
    case "qcall": return form(`${e.cls}.${e.name}`, e.args.map(ex));
    case "alt": return form("|", e.alts.map(ex));
    case "call": {
      if (e.bare && e.fn.k === "var") return ex(e.fn);
      if (isIn(e)) return form("in", e.args.map(ex));
      const fn = ex(e.fn);
      // A literal constructor or Class.field in head position would change the node kind.
      return form(special(fn) || /^[A-Z]/.test(fn) ? `call ${fn}` : fn, e.args.map(ex));
    }
    case "unary": {
      const x = e.e;
      if (e.op === "not" && x.k === "binary" && (x.op === "==" || x.op === "<" || x.op === ">")) {
        return form(x.op === "==" ? "!=" : x.op === "<" ? ">=" : "<=", [ex(x.l), ex(x.r)]);
      }
      return `(${e.op} ${ex(x)})`;
    }
    case "binary": return `(${e.op} ${ex(e.l)} ${ex(e.r)})`;
    case "if": return `(if ${ex(e.cond)} ${ex(e.t)} ${ex(e.e)})`;
    case "let": return `(let ${pat(e.pat)} ${ex(e.value)} ${ex(e.body)})`;
    case "lambda": return `(fn ${paramsText(e.params, undefined, e.pats)} ${ex(e.body)})`;
    case "match": {
      const subject = ex(e.e);
      const arms = e.arms.map(a => `[${pat(a.pat)}${a.guard ? ` (guard ${ex(a.guard)})` : ""} ${ex(a.body)}]`);
      const flat = form("match", [subject, ...arms]);
      return flat.length > 64 ? block(`(match ${subject}`, arms) : flat;
    }
    case "lookup": return form("lookup", [e.rel, ...e.keys.map(ex)]);
    case "comp": return form("comp", [ex(e.head), ...e.body.map(testGoal)]);
  }
}
