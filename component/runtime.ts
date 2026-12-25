// Floor's runtime, exported as a WebAssembly component (component/wit/runtime.wit).
// Build it with `npm run component`. This module only adapts the embedding API to the
// WIT interface: JSON for values, results for errors.

import "./intl.ts"; // first: the engine has no Intl
// @ts-expect-error: provided by the component host
import { effect } from "floor:runtime/host@0.1.0";
import { Floor, CompileErrors, FloorError, formatContract, hostContract, toJS, fromJS, type Runtime, type Value } from "../src/lang/index.ts";

let rt: Runtime | null = null;
const need = () => { if (!rt) throw new Error("no program loaded"); return rt; };
const json = (vs: readonly Value[]) => JSON.stringify(vs.map(toJS));

export const program = {
  load(source: string) {
    try {
      rt = Floor.start(source, { onEffect: (e) => effect(e.name, json(e.args), e.tick) });
    } catch (e) {
      if (e instanceof CompileErrors) throw e.errors.map((x) => x.describe());
      throw e;
    }
  },
  contract: () => formatContract(hostContract(need().prog)),
  send(actor: string, message: string, args: string) {
    try {
      need().send(actor, message, (JSON.parse(args) as unknown[]).map(fromJS));
    } catch (e) {
      throw String(e instanceof Error ? e.message : e);
    }
  },
  step() {
    const r = need().step();
    return JSON.stringify({
      tick: r.tick,
      rejected: r.rejected,
      messages: r.messages.map((m) => ({ to: m.to.id, name: m.name, status: m.status })),
      effects: r.effects.map((e) => ({ name: e.name, args: e.args.map(toJS) })),
      errors: r.errors.map((e) => e.message),
    });
  },
  idle: () => need().idle,
  now: () => need().tick,
  query(q: string) {
    try {
      const r = need().query(q);
      return JSON.stringify({ cols: r.cols, rows: r.rows.map((row) => row.map(toJS)) });
    } catch (e) {
      if (e instanceof FloorError) throw e.message;
      throw e;
    }
  },
};
