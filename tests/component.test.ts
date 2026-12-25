import { build } from "rolldown";
import { createContext, runInContext } from "node:vm";
import { Segmenter } from "unicode-segmenter/intl-adapter";
import { describe, expect, it } from "vitest";
import { Floor } from "../src/lang/index.ts";

// The runtime as a WebAssembly component (scripts/component.ts). Building one takes a
// download and a minute, so this only runs the code that goes into it, in an engine that
// lacks what the component's lacks.

const SOURCE = `fn parts(s) is [len(s), chars(s), reverse(chars(s))]
at 1 { for s in ["👩‍👩‍👧 e\\u{301}🇳🇱🇩🇪", "\\r\\n", "क्षि", "plain"] { emit print(parts(s)) } }`;

describe("the runtime's component", () => {
  it("runs in an engine without Intl, and takes text apart as here", async () => {
    const { output: [{ code }] } = await build({
      input: new URL("../component/runtime.ts", import.meta.url).pathname, external: ["floor:runtime/host@0.1.0"],
      platform: "neutral", write: false, output: { format: "cjs" }, logLevel: "warn",
    });
    const seen: string[] = [], exports: { program?: { load(src: string): void; step(): void } } = {};
    const engine = createContext({ exports, module: { exports }, require: () => ({ effect: (name: string, args: string) => seen.push(`${name} ${args}`) }) });
    expect(runInContext("delete globalThis.Intl; typeof Intl", engine)).toBe("undefined");
    runInContext(code, engine);
    exports.program!.load(SOURCE);
    exports.program!.step();
    const here: string[] = [];
    Floor.run(SOURCE, { onEffect: (e) => here.push(`${e.name} ${JSON.stringify(e.args)}`) });
    expect(here.length).toBe(4);
    expect(seen).toEqual(here);
  });

  it("has the characters that Intl has", () => {
    const by = (s: { segment(x: string): Iterable<{ segment: string }> }, x: string) => [...s.segment(x)].map((g) => g.segment);
    const own = new Intl.Segmenter("und", { granularity: "grapheme" }), brought = new Segmenter("und", { granularity: "grapheme" });
    const pieces = ["a", "\r", "\n", "\u0301", "👩", "👍", "🏽", "\u200d", "🇳", "🇱", "क", "\u094d", "ष", "\u1100", "\u1161", "\u11a8", "❤", "\ufe0f", "\u0600", "\u0903"];
    for (const a of pieces) for (const b of pieces) for (const c of pieces) expect(by(brought, a + b + c)).toEqual(by(own, a + b + c));
  });
});
