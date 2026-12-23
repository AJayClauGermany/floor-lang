// A program's typed WIT world (contract.ts, witPlan), implemented against the runtime.
//
// This is the glue of a typed component: the build script (scripts/component.ts)
// bundles it with one program and the runtime, and componentize-js turns that into a
// WebAssembly component whose exports are `inputs`, `clock`, `signals` and
// `functions`, and whose one import is the host's `effects`. It is plain TypeScript
// over the embedding API, so it also runs, and is tested, without WebAssembly.
//
// Values cross as the WIT types the plan gives them, and as JSON where there is none.
// Checking happens at the boundary: a host can't pass a string where the handler
// declared a Number, because the component's interface won't let it, and a value going
// out that doesn't fit its type is an error rather than a guess.
//
// The shapes are the ones componentize-js and jco use for WIT values: a list is an
// array, `option<T>` is the value or `undefined`, an enum case is its name ("calm"), a
// `result<T, E>` is `{ tag: "ok", val }` or `{ tag: "err", val }`, a
// variant case is `{ tag: "angry", val }` (a tuple, as an array, if the constructor has
// several arguments), a record is an object whose keys are its fields' WIT names in
// lowerCamelCase, and an actor is its id ("ana").

import { FloorError } from "../core/errors.ts";
import type { CompiledProgram } from "../semantics/checker.ts";
import { Runtime, type Effect } from "../semantics/runtime.ts";
import { Closure, Ctor, fromJS, Rec, Ref, show, toJS, type Value } from "../semantics/values.ts";
import { camel, hostContract, printWit, witPlan, type WitDef, type WitPlan, type WitType } from "./contract.ts";

/** A host's effect handler: any function. */
type Fn = (...args: never[]) => unknown;
/** An exported function: the component's bindings pass WIT values. */
type Call = (...args: unknown[]) => unknown;

/** What a component of the program exports, keyed as JavaScript bindings name WIT functions. */
export interface TypedExports {
  inputs: Record<string, Call>;
  clock: { step(): { number: number; rejected: boolean; errors: string[] }; idle(): boolean; now(): number };
  signals: Record<string, () => unknown[]>;
  functions: Record<string, Call>;
}

/** Converts values between the program and the WIT types of its world. */
export interface WitCodec {
  /** A WIT value going into the program. */
  into(x: unknown, t: WitType): Value;
  /** A program value going out as a WIT value; an error if it doesn't have the type the world gives it. */
  out(v: Value, t: WitType, what: string): unknown;
}

export function witCodec(types: WitDef[] = []): WitCodec {
  const defs = new Map(types.map((d) => [d.name, d]));
  const kind: Record<string, string> = { f64: "a number", string: "a string", bool: "true or false", actor: "an actor" };

  const into = (x: unknown, t: WitType): Value => {
    if (t === "value") return fromJS(JSON.parse(x as string));
    if (t === "actor") return new Ref(String(x).replace(/^@/, ""));
    if (typeof t === "string") return x as Value;
    if ("list" in t) return Array.from(x as ArrayLike<unknown>, (e) => into(e, t.list));
    if ("option" in t) return x === undefined || x === null ? new Ctor("None", []) : new Ctor("Some", [into(x, t.option)]);
    if ("result" in t) { const r = x as { tag: "ok" | "err"; val: unknown }; return r.tag === "ok" ? new Ctor("Ok", [into(r.val, t.result.ok)]) : new Ctor("Error", [into(r.val, t.result.error)]); }
    if ("tuple" in t) return (x as unknown[]).map((e, i) => into(e, t.tuple[i]));
    const d = defs.get(t.def)!;
    if (d.record) {
      const o = x as Record<string, unknown>;
      return new Rec(Object.fromEntries(d.record.map((f) => [f.field, into(o[camel(f.name)], f.type)])));
    }
    const tag = d.enum ? x : (x as { tag: string }).tag;
    const c = d.cases.find((k) => k.name === tag);
    if (!c) throw new Error(`${JSON.stringify(tag)} is not a ${d.type}: it is one of ${d.cases.map((k) => k.name).join(", ")}`);
    if (!c.args.length) return new Ctor(c.ctor, []);
    const val = (x as { val: unknown }).val;
    return new Ctor(c.ctor, c.args.length === 1 ? [into(val, c.args[0])] : (val as unknown[]).map((e, i) => into(e, c.args[i])));
  };

  const out = (v: Value, t: WitType, what: string): unknown => {
    const wrong = (): never => { throw new Error(`${what} should be ${typeof t === "string" ? kind[t] : printWit(t)}, but is ${show(v)}`); };
    if (t === "value") return JSON.stringify(toJS(v));
    if (t === "f64") return typeof v === "number" ? v : wrong();
    if (t === "string") return typeof v === "string" ? v : wrong();
    if (t === "bool") return typeof v === "boolean" ? v : wrong();
    if (t === "actor") return v instanceof Ref ? v.id : wrong();
    if ("list" in t) return Array.isArray(v) ? v.map((e, i) => out(e, t.list, `${what}, item ${i + 1}`)) : wrong();
    if ("option" in t) {
      if (!(v instanceof Ctor) || !(v.name === "None" || v.name === "Some")) return wrong();
      return v.name === "None" ? undefined : out(v.args[0], t.option, what);
    }
    if ("result" in t) {
      if (!(v instanceof Ctor) || !(v.name === "Ok" || v.name === "Error")) return wrong();
      return v.name === "Ok" ? { tag: "ok", val: out(v.args[0], t.result.ok, what) } : { tag: "err", val: out(v.args[0], t.result.error, what) };
    }
    if ("tuple" in t) return Array.isArray(v) && v.length === t.tuple.length ? v.map((e, i) => out(e, t.tuple[i], what)) : wrong();
    const d = defs.get(t.def)!;
    if (d.record) {
      // exactly the fields the type has: one more would be lost at the boundary
      if (!(v instanceof Rec)) return wrong();
      const extra = Object.keys(v.fields).filter((k) => !d.record!.some((f) => f.field === k));
      const missing = d.record.filter((f) => !(f.field in v.fields)).map((f) => f.field);
      if (extra.length || missing.length) throw new Error(`${what} should be ${d.type}, but is ${show(v)}`);
      return Object.fromEntries(d.record.map((f) => [camel(f.name), out(v.fields[f.field], f.type, `${what}, field ${f.field}`)]));
    }
    const c = v instanceof Ctor ? d.cases.find((k) => k.ctor === v.name) : undefined;
    if (!c) throw new Error(`${what} should be a ${d.type}, but is ${show(v)}`);
    const args = (v as Ctor).args.map((a, i) => out(a, c.args[i], `${what}, ${c.ctor}'s argument ${i + 1}`));
    if (d.enum) return c.name;
    return c.args.length === 0 ? { tag: c.name } : { tag: c.name, val: c.args.length === 1 ? args[0] : args };
  };

  return { into, out };
}

/**
 * Implement a program's world. `effects` is the host's side: one function per effect,
 * named as the plan names them (camelCase). The runtime starts at the first `step()`,
 * which runs tick 0, so nothing calls the host while the component is being made.
 */
export function typedExports(prog: CompiledProgram, effects: Record<string, Fn>, plan: WitPlan = witPlan(hostContract(prog))): TypedExports & { runtime: Runtime } {
  const { into, out } = witCodec(plan.types);
  const byEffect = new Map(plan.effects.map((e) => [e.effect, e]));
  const onEffect = (e: Effect) => {
    const p = byEffect.get(e.name);
    const f = p && effects[camel(p.name)];
    if (!p || !f) return;
    (f as (...a: unknown[]) => unknown)(...e.args.map((a, i) => out(a, p.params[i]?.type ?? "value", `${e.name}'s argument ${i + 1}`)));
  };
  const rt = new Runtime(prog, { onEffect });

  // the actors a message can go to: spawned at tick 0, or since
  const isA = (id: string, cls: string) =>
    rt.tick < 0 ? prog.spawns.some((s) => s.name === id && s.cls === cls) : rt.actors.get(id)?.cls === cls;

  const inputs: Record<string, Call> = {};
  for (const i of plan.inputs) {
    inputs[camel(i.name)] = (actor, ...args) => {
      const id = String(actor).replace(/^@/, "");
      if (!isA(id, i.cls)) throw `@${id} is not a ${i.cls}`; // a WIT result's error
      rt.send(id, i.message, args.map((a, k) => into(a, i.params[k + 1].type)));
    };
  }

  const clock = {
    step() {
      const r = rt.step();
      return { number: r.tick, rejected: r.rejected, errors: r.errors.map((e) => e.message) };
    },
    idle: () => rt.tick >= 0 && rt.idle,
    now: () => rt.tick,
  };

  const signals: Record<string, () => unknown[]> = {};
  for (const s of plan.signals) {
    signals[camel(s.name)] = () => {
      if (rt.tick < 0) return [];
      const r = rt.watchRows(prog.watches[s.watch]);
      return r.rows.map((row) => {
        const vals = row.map((v, k) => out(v, s.cols[k], `watch ${s.query}, column ${r.cols[k]}`));
        return s.cols.length === 0 ? true : s.cols.length === 1 ? vals[0] : vals;
      });
    };
  }

  const functions: Record<string, Call> = {};
  for (const f of plan.functions) {
    functions[camel(f.name)] = (...args) => {
      const fn = prog.interp.globals.get(f.fn) as Closure;
      try {
        return out(prog.interp.call(fn, args.map((a, k) => prog.interp.adopt(into(a, f.params[k].type)))), f.result, `${f.fn}'s result`);
      } catch (e) {
        if (e instanceof FloorError) throw e.message;
        throw e instanceof Error ? e.message : e;
      }
    };
  }

  return { inputs, clock, signals, functions, runtime: rt };
}
