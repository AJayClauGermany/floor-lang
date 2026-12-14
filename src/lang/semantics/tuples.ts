// TupleSet: a relation's contents, a set of tuples with lazily built hash indexes.
//
// Rows and indexes are persistent hash tries (see hamt.ts): clone() is O(1) and the
// copy shares structure with the original, so keeping every tick's version of every
// relation costs memory only for what changed. Indexes are kept up to date as rows
// are added and removed, in clones too.

import * as H from "./hamt.ts";
import { compareLists, key, tupleKey, type Value } from "./values.ts";

export type Tuple = readonly Value[];

/** A read-only view of a relation's rows, keyed by tupleKey. */
export class Rows {
  constructor(private readonly set: TupleSet) {}
  get size() { return this.set.size; }
  has(k: string) { return this.set.hasKey(k); }
  get(k: string) { return H.get(this.set.root, k); }
  keys() { return [...H.entries(this.set.root)].map(([k]) => k)[Symbol.iterator](); }
  values() { return H.collect(this.set.root, [] as Tuple[])[Symbol.iterator](); }
  [Symbol.iterator]() { return H.entries(this.set.root); }
}

type Index = H.Root<H.Root<Tuple>>; // index key -> (tuple key -> tuple)

export class TupleSet {
  /** @internal */ root: H.Root<Tuple> = null;
  private count = 0;
  private owner: H.Owner = {};
  private idx = new Map<string, Index>();
  readonly rows = new Rows(this);

  constructor(public readonly arity: number) {}

  get size() { return this.count; }

  has(t: Tuple): boolean { return this.hasKey(tupleKey(t)); }
  hasKey(k: string): boolean { return H.get(this.root, k) !== undefined; }

  add(t: Tuple): boolean {
    const k = tupleKey(t);
    const root = H.set(this.root, k, t, this.owner);
    if (!H.lastChanged()) return false;
    this.root = root;
    this.count++;
    for (const [cols, index] of this.idx) this.idx.set(cols, this.indexEdit(index, cols, k, t, true));
    return true;
  }

  deleteKey(k: string): boolean {
    const t = H.get(this.root, k);
    if (t === undefined) return false;
    this.root = H.remove(this.root, k, this.owner);
    this.count--;
    for (const [cols, index] of this.idx) this.idx.set(cols, this.indexEdit(index, cols, k, t, false));
    return true;
  }

  delete(t: Tuple): boolean { return this.deleteKey(tupleKey(t)); }

  private indexEdit(index: Index, cols: string, k: string, t: Tuple, add: boolean, h?: number): Index {
    const ik = indexKey(cols, t);
    const ih = H.hash(ik);
    const bucket = H.get(index, ik, ih) ?? null;
    const next = add ? H.set(bucket, k, t, this.owner, h) : H.remove(bucket, k, this.owner, h);
    if (next === bucket) return index;
    return next ? H.set(index, ik, next, this.owner, ih) : H.remove(index, ik, this.owner, ih);
  }

  /** An independent copy, in O(1). Both sets copy shared parts of the trie only when they change them. */
  clone(): TupleSet {
    const c = new TupleSet(this.arity);
    c.root = this.root;
    c.count = this.count;
    c.idx = new Map(this.idx);
    this.owner = {}; // nodes made so far are now shared: neither set may edit them in place
    return c;
  }

  /** All tuples whose columns `cols` equal `vals`. The result is a snapshot: later changes don't affect it. */
  lookup(cols: number[], vals: Value[]): readonly Tuple[] {
    if (cols.length === 0) return H.collect(this.root, []);
    if (cols.length === this.arity) {
      const full: Value[] = new Array(this.arity);
      cols.forEach((c, i) => (full[c] = vals[i]));
      const t = H.get(this.root, tupleKey(full));
      return t ? [t] : [];
    }
    const ck = cols.join(",");
    let index = this.idx.get(ck);
    if (index === undefined) {
      let built: Index = null;
      H.forEach(this.root, (k, t, h) => { built = this.indexEdit(built, ck, k, t, true, h); });
      index = built;
      this.idx.set(ck, index);
    }
    let k = "";
    for (let i = 0; i < vals.length; i++) k += (i ? "|" : "") + key(vals[i]);
    return H.collect(H.get(index, k) ?? null, []);
  }

  sorted(): Tuple[] {
    return H.collect(this.root, [] as Tuple[]).sort(compareLists);
  }

  static from(arity: number, tuples: Iterable<Tuple>): TupleSet {
    const s = new TupleSet(arity);
    for (const t of tuples) s.add(t);
    return s;
  }
}

function indexKey(cols: string, t: Tuple): string {
  let k = "";
  let first = true;
  for (const c of cols.split(",")) {
    k += (first ? "" : "|") + key(t[Number(c)]);
    first = false;
  }
  return k;
}

/** Difference between two versions of a relation. */
export interface Delta {
  added: Tuple[];
  removed: Tuple[];
}

export function diff(before: TupleSet | undefined, after: TupleSet | undefined): Delta {
  const added: Tuple[] = [];
  const removed: Tuple[] = [];
  if (before === after) return { added, removed };
  // versions of one relation share structure, so this costs time proportional to the change
  H.difference(before?.root ?? null, after?.root ?? null, (_, t) => removed.push(t), (_, t) => added.push(t));
  added.sort(compareLists);
  removed.sort(compareLists);
  return { added, removed };
}
