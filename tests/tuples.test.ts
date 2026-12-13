import { describe, expect, it } from "vitest";
import * as H from "../src/lang/semantics/hamt.ts";
import { diff, TupleSet, type Tuple } from "../src/lang/semantics/tuples.ts";
import { key } from "../src/lang/semantics/values.ts";

// A small deterministic PRNG so failures are reproducible.
const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

describe("persistent hash trie", () => {
  it("behaves like a Map under random edits, and old versions never change", () => {
    const r = rng(7);
    let owner = {};
    let root: H.Root<number> = null;
    const model = new Map<string, number>();
    const snapshots: { root: H.Root<number>; model: Map<string, number> }[] = [];
    for (let i = 0; i < 20000; i++) {
      const k = `k${Math.floor(r() * 3000)}`;
      if (r() < 0.6) {
        root = H.set(root, k, i, owner);
        expect(H.lastChanged()).toBe(!model.has(k));
        model.set(k, i);
      } else {
        root = H.remove(root, k, owner);
        expect(H.lastChanged()).toBe(model.has(k));
        model.delete(k);
      }
      if (i % 2000 === 0) {
        // take a snapshot: a new owner, so later edits copy shared nodes instead of changing them
        snapshots.push({ root, model: new Map(model) });
        owner = {};
      }
    }
    expect(new Map(H.entries(root))).toEqual(model);
    for (const s of snapshots) expect(new Map(H.entries(s.root))).toEqual(s.model);
  });

  it("keeps entries whose hashes collide", () => {
    // find two different keys with the same 32-bit hash by brute force on short strings
    const seen = new Map<number, string>();
    let pair: [string, string] | null = null;
    for (let i = 0; !pair && i < 200000; i++) {
      const k = `c${i}`;
      const h = H.hash(k) & 0xfffff; // collide on the low 20 bits: they share 4 levels of the trie
      const prev = seen.get(h);
      if (prev) pair = [prev, k]; else seen.set(h, k);
    }
    const [a, b] = pair!;
    const owner = {};
    let root: H.Root<number> = H.set(null, a, 1, owner);
    root = H.set(root, b, 2, owner);
    expect(H.get(root, a)).toBe(1);
    expect(H.get(root, b)).toBe(2);
    root = H.remove(root, a, owner);
    expect(H.get(root, a)).toBeUndefined();
    expect(H.get(root, b)).toBe(2);
  });
});

describe("TupleSet", () => {
  const rows = (s: TupleSet) => s.sorted().map((t) => t.map(key).join(","));

  it("clones in O(1) without the copies affecting each other, and keeps indexes current", () => {
    const r = rng(3);
    const a = new TupleSet(2);
    for (let i = 0; i < 500; i++) a.add([Math.floor(r() * 50), Math.floor(r() * 50)]);
    a.lookup([0], [7]); // build an index before cloning
    const before = rows(a);
    const b = a.clone();
    for (let i = 0; i < 300; i++) {
      const t: Tuple = [Math.floor(r() * 50), Math.floor(r() * 50)];
      if (r() < 0.5) b.add(t); else b.delete(t);
    }
    expect(rows(a)).toEqual(before);
    for (const s of [a, b]) {
      for (let v = 0; v < 50; v++) {
        const viaIndex = s.lookup([0], [v]).map((t) => t.map(key).join(",")).sort();
        const viaScan = s.sorted().filter((t) => t[0] === v).map((t) => t.map(key).join(",")).sort();
        expect(viaIndex).toEqual(viaScan);
        const second = s.lookup([1], [v]).length;
        expect(second).toBe(s.sorted().filter((t) => t[1] === v).length);
      }
    }
  });

  it("diffs two versions by what changed", () => {
    const a = TupleSet.from(1, Array.from({ length: 1000 }, (_, i) => [i]));
    const b = a.clone();
    b.delete([5]);
    b.add([1000]);
    b.add([1001]);
    const d = diff(a, b);
    expect(d.removed).toEqual([[5]]);
    expect(d.added).toEqual([[1000], [1001]]);
    expect(diff(a, a)).toEqual({ added: [], removed: [] });
  });

  it("lookups are snapshots, so a relation can grow while it is being read", () => {
    const s = TupleSet.from(1, [[1], [2], [3]]);
    const seen: number[] = [];
    for (const [v] of s.lookup([], [])) { seen.push(v as number); s.add([(v as number) + 10]); }
    expect(seen.sort()).toEqual([1, 2, 3]);
    expect(s.size).toBe(6);
  });
});
