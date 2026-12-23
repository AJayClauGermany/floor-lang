// Run-time checks of annotations at the one boundary where values from outside enter:
// messages. Annotated code is checked statically and strictly (types.ts), but a
// message can come from the host, from the console, or from code whose target isn't
// known until it runs. So each message is checked against its handler's parameter
// types when it is delivered. If it doesn't fit, it is refused, and the refusal blames
// the sender, as with Typed Racket's contracts: one check per message, none per
// operation.

import type { Annotations, Program, TypeExpr } from "../core/model.ts";
import { Ctor, Rec, Ref, isFn, show, type Value } from "./values.ts";

/**
 * The declared parameter types of every handler, "Class.message" -> one per parameter.
 * A handler takes types it doesn't declare from the interfaces its class implements.
 * Only handlers with at least one declared type are listed.
 */
export function messageTypes(ast: Program): Map<string, Annotations> {
  const fromIface = new Map<string, Annotations>();
  for (const d of ast.decls) if (d.k === "interface") for (const m of d.msgs) if (m.types) fromIface.set(`${d.name}.${m.name}`, m.types);
  const out = new Map<string, Annotations>();
  for (const d of ast.decls) {
    if (d.k !== "actor") continue;
    for (const h of d.handlers) {
      const iface = d.implements.map((i) => fromIface.get(`${i}.${h.name}`)).find(Boolean);
      const merged = h.params.map((_, i) => h.types?.[i] ?? iface?.[i] ?? null);
      if (merged.some(Boolean)) out.set(`${d.name}.${h.name}`, merged);
    }
  }
  return out;
}

export class Contracts {
  private readonly msgs: Map<string, Annotations>;
  private readonly types = new Map<string, { name: string; types: Annotations | undefined; arity: number }[]>();
  private readonly implementers = new Map<string, Set<string>>();

  constructor(ast: Program, private readonly printType: (t: TypeExpr) => string) {
    this.msgs = messageTypes(ast);
    for (const d of ast.decls) {
      if (d.k === "type") this.types.set(d.name, d.ctors.map((c) => ({ name: c.name, types: c.types, arity: c.fields.length })));
      if (d.k === "actor") {
        for (const i of d.implements) {
          if (!this.implementers.has(i)) this.implementers.set(i, new Set());
          this.implementers.get(i)!.add(d.name);
        }
      }
    }
  }

  /**
   * Why the arguments don't fit `cls.msg`'s declared parameter types, such as
   * `a Number for amount, but got "ten"`, or null if they fit.
   */
  checkMessage(cls: string, msg: string, params: string[], args: readonly Value[], classOf: (id: string) => string | undefined): string | null {
    const types = this.msgs.get(`${cls}.${msg}`);
    if (!types) return null;
    for (let i = 0; i < types.length; i++) {
      const t = types[i];
      if (!t) continue;
      const why = this.misfit(args[i], t, classOf);
      if (why === null) continue;
      return `${this.article(t)} for ${params[i]}, but got ${show(args[i])}${why ? ` (${why})` : ""}`;
    }
    return null;
  }

  /** null if v fits t; otherwise "" or a detail saying which part doesn't fit. */
  misfit(v: Value, t: TypeExpr, classOf: (id: string) => string | undefined): string | null {
    const inner = (x: Value, ty: TypeExpr, where: string): string | null => {
      const why = this.misfit(x, ty, classOf);
      return why === null ? null : `${where}, ${show(x)}, is not ${this.article(ty)}${why ? `: ${why}` : ""}`;
    };
    switch (t.k) {
      case "tunion":
        return t.alts.some((a) => this.misfit(v, a, classOf) === null) ? null : "";
      case "tlist": {
        if (!Array.isArray(v)) return "";
        for (let i = 0; i < v.length; i++) {
          const why = inner(v[i], t.elem, `element ${i + 1}`);
          if (why !== null) return why;
        }
        return null;
      }
      case "tfixed": {
        if (!Array.isArray(v)) return "";
        if (v.length !== t.items.length) return `it has ${v.length} element${v.length === 1 ? "" : "s"}, not ${t.items.length}`;
        for (let i = 0; i < v.length; i++) {
          const why = inner(v[i], t.items[i], `element ${i + 1}`);
          if (why !== null) return why;
        }
        return null;
      }
      case "trec": {
        if (!(v instanceof Rec)) return "";
        const want = new Set(t.fields.map((f) => f.name));
        const extra = Object.keys(v.fields).find((n) => !want.has(n));
        if (extra) return `it has a field '${extra}'`;
        for (const f of t.fields) {
          if (!(f.name in v.fields)) return `it has no field '${f.name}'`;
          const why = inner(v.fields[f.name], f.ty, `field '${f.name}'`);
          if (why !== null) return why;
        }
        return null;
      }
      case "tname":
        switch (t.name) {
          case "Any": return null;
          case "Number": return typeof v === "number" ? null : "";
          case "String": return typeof v === "string" ? null : "";
          case "Bool": return typeof v === "boolean" ? null : "";
          case "Fn": return isFn(v) ? null : "";
          case "Option":
            if (v instanceof Ctor && v.name === "None" && v.args.length === 0) return null;
            if (v instanceof Ctor && v.name === "Some" && v.args.length === 1) return t.args[0] ? inner(v.args[0], t.args[0], "its value") : null;
            return "";
          case "Result": {
            const at = v instanceof Ctor && v.args.length === 1 ? ["Ok", "Error"].indexOf(v.name) : -1;
            if (at < 0) return "";
            return t.args[at] ? inner((v as Ctor).args[0], t.args[at], at ? "its error" : "its value") : null;
          }
        }
        if (this.types.has(t.name)) {
          if (!(v instanceof Ctor)) return "";
          const c = this.types.get(t.name)!.find((x) => x.name === v.name && x.arity === v.args.length);
          if (!c) return "";
          for (let i = 0; i < c.arity; i++) {
            const ty = c.types?.[i];
            if (!ty) continue;
            const why = inner(v.args[i], ty, `field ${i + 1} of ${c.name}`);
            if (why !== null) return why;
          }
          return null;
        }
        // an actor class or an interface
        if (!(v instanceof Ref)) return "";
        {
          const cls = classOf(v.id);
          if (cls === undefined) return `there is no actor @${v.id}`;
          if (cls === t.name || this.implementers.get(t.name)?.has(cls)) return null;
          return `it is a ${cls}`;
        }
    }
  }

  /** "a Number", "an Option(String)", "a [Number]" */
  private article(t: TypeExpr): string {
    const s = this.printType(t);
    return /^[AEIOU]/.test(s) ? `an ${s}` : `a ${s}`;
  }
}

/** A type in the default notation, for programs without a frontend. */
export function printTypeExpr(t: TypeExpr): string {
  switch (t.k) {
    case "tname": return t.args.length ? `${t.name}(${t.args.map(printTypeExpr).join(", ")})` : t.name;
    case "tlist": return `[${printTypeExpr(t.elem)}]`;
    case "tfixed": return `[${t.items.map(printTypeExpr).join(", ")}]`;
    case "trec": return `{${t.fields.map((f) => `${f.name}: ${printTypeExpr(f.ty)}`).join(", ")}}`;
    case "tunion": return t.alts.map(printTypeExpr).join(" | ");
  }
}

/** Who sent a message, for a sentence: "the host", "@ana", "the 'at 3' block". */
export function senderName(from: string): string {
  if (from === "host" || from === "console") return `the ${from}`;
  if (from.startsWith("at ") || from.startsWith("when ")) return `the '${from}' block`;
  return from;
}
