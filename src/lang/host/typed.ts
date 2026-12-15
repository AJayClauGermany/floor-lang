// A program's typed WIT world (contract.ts, witPlan), implemented against the runtime.
//
// This is the glue of a typed component: the build script (scripts/component.ts)
// bundles it with one program and the runtime, and componentize-js turns that into a
// WebAssembly component whose exports are `inputs`, `clock`, `signals` and
// `functions`, and whose one import is the host's `effects`. It is plain TypeScript
// over the embedding API, so it also runs, and is tested, without WebAssembly.
//
// Values cross as the WIT types the plan gives them (f64, string, bool) and as JSON
// otherwise. Checking happens at the boundary: a host can't pass a string where the
// handler declared a Number, because the component's interface won't let it, and a
// value going out that doesn't fit its declared type is an error rather than a guess.

import { FloorError } from "../core/errors.ts";
import type { CompiledProgram } from "../semantics/checker.ts";
import { Runtime, type Effect } from "../semantics/runtime.ts";
import { Closure, fromJS, show, toJS, type Value } from "../semantics/values.ts";
import { camel, hostContract, witPlan, type WitPlan, type WitType } from "./contract.ts";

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

/** A WIT value going into the program. */
export function intoFloor(x: unknown, t: WitType): Value {
  if (t === "value") return fromJS(JSON.parse(x as string));
  return x as Value;
}

/** A program value going out as a WIT value; an error if it doesn't have the type the world declares. */
export function outOfFloor(v: Value, t: WitType, what: string): unknown {
  if (t === "value") return JSON.stringify(toJS(v));
  const ok = t === "f64" ? typeof v === "number" : t === "string" ? typeof v === "string" : typeof v === "boolean";
  if (!ok) throw new Error(`${what} should be ${t === "f64" ? "a number" : t === "string" ? "a string" : "true or false"}, but is ${show(v)}`);
  return v;
}

/**
 * Implement a program's world. `effects` is the host's side: one function per effect,
 * named as the plan names them (camelCase). The runtime starts at the first `step()`,
 * which runs tick 0, so nothing calls the host while the component is being made.
 */
export function typedExports(prog: CompiledProgram, effects: Record<string, Fn>, plan: WitPlan = witPlan(hostContract(prog))): TypedExports & { runtime: Runtime } {
  const byEffect = new Map(plan.effects.map((e) => [e.effect, e]));
  const onEffect = (e: Effect) => {
    const p = byEffect.get(e.name);
    const f = p && effects[camel(p.name)];
    if (!p || !f) return;
    (f as (...a: unknown[]) => unknown)(...e.args.map((a, i) => outOfFloor(a, p.params[i]?.type ?? "value", `${e.name}'s argument ${i + 1}`)));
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
      rt.send(id, i.message, args.map((a, k) => intoFloor(a, i.params[k + 1].type)));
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
        const vals = row.map((v, k) => outOfFloor(v, s.cols[k], `watch ${s.query}, column ${r.cols[k]}`));
        return s.cols.length === 0 ? true : s.cols.length === 1 ? vals[0] : vals;
      });
    };
  }

  const functions: Record<string, Call> = {};
  for (const f of plan.functions) {
    functions[camel(f.name)] = (...args) => {
      const fn = prog.interp.globals.get(f.fn) as Closure;
      try {
        return outOfFloor(prog.interp.call(fn, args.map((a, k) => intoFloor(a, f.params[k].type))), f.result, `${f.fn}'s result`);
      } catch (e) {
        if (e instanceof FloorError) throw e.message;
        throw e instanceof Error ? e.message : e;
      }
    };
  }

  return { inputs, clock, signals, functions, runtime: rt };
}
