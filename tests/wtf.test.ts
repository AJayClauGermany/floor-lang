import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { compile, Runtime } from "../src/lang/index.ts";

// examples/wtf holds programs that Floor accepts without a word, and that are odd. Once it
// says something about one, that one is no longer an example of it. That their tests pass
// is checked with all other examples, in tools.test.ts.

const dir = new URL("../examples/wtf/", import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith(".floor"));

describe("examples/wtf", () => {
  it.each(files)("%s runs without an error or a warning", (f) => {
    const prog = compile(readFileSync(new URL(f, dir), "utf8"));
    expect(prog.warnings.map((w) => w.message)).toEqual([]);
    const rt = new Runtime(prog, { onEffect: () => {} });
    rt.init();
    rt.run();
    expect(rt.shows.filter((s) => s.error).map((s) => s.text)).toEqual([]);
    expect(rt.history.flatMap((r) => r.errors).map((e) => e.message)).toEqual([]);
    expect(rt.stopped).toBeUndefined();
  });

  it("are all in the README", () => {
    const linked = [...readFileSync(new URL("README.md", dir), "utf8").matchAll(/^\| \[([\w-]+)\]\(([\w-]+\.floor)\)/gm)];
    for (const [, name, file] of linked) expect(file).toBe(`${name}.floor`);
    expect(linked.map(([, , file]) => file).sort()).toEqual([...files].sort());
  });
});
