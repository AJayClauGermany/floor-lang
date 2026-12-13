// TupleSet: a relation's contents, a set of tuples with lazily built hash indexes.

import { compareLists, key, tupleKey, type Value } from "./values.ts";

export type Tuple = readonly Value[];

export class TupleSet {
  readonly rows = new Map<string, Tuple>();
  private idx = new Map<string, Map<string, Tuple[]>>();

  constructor(public readonly arity: number) {}

  get size() { return this.rows.size; }

  has(t: Tuple): boolean { return this.rows.has(tupleKey(t)); }
  hasKey(k: string): boolean { return this.rows.has(k); }

  add(t: Tuple): boolean {
    const k = tupleKey(t);
    if (this.rows.has(k)) return false;
    this.rows.set(k, t);
    for (const [cols, index] of this.idx) {
      const ik = indexKey(cols, t);
      const bucket = index.get(ik);
      if (bucket) bucket.push(t); else index.set(ik, [t]);
    }
    return true;
  }

  deleteKey(k: string): boolean {
    if (!this.rows.delete(k)) return false;
    this.idx.clear();
    return true;
  }

  delete(t: Tuple): boolean { return this.deleteKey(tupleKey(t)); }

  clone(): TupleSet {
    const c = new TupleSet(this.arity);
    for (const [k, t] of this.rows) c.rows.set(k, t);
    return c;
  }

  /** All tuples whose columns `cols` equal `vals`. */
  lookup(cols: number[], vals: Value[]): Iterable<Tuple> {
    if (cols.length === 0) return this.rows.values();
    if (cols.length === this.arity) {
      const full: Value[] = new Array(this.arity);
      cols.forEach((c, i) => (full[c] = vals[i]));
      const t = this.rows.get(tupleKey(full));
      return t ? [t] : [];
    }
    const ck = cols.join(",");
    let index = this.idx.get(ck);
    if (!index) {
      index = new Map();
      for (const t of this.rows.values()) {
        const ik = indexKey(ck, t);
        const bucket = index.get(ik);
        if (bucket) bucket.push(t); else index.set(ik, [t]);
      }
      this.idx.set(ck, index);
    }
    let k = "";
    for (let i = 0; i < vals.length; i++) k += (i ? "|" : "") + key(vals[i]);
    return index.get(k) ?? [];
  }

  sorted(): Tuple[] {
    return [...this.rows.values()].sort(compareLists);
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
  if (after) for (const [k, t] of after.rows) if (!before?.hasKey(k)) added.push(t);
  if (before) for (const [k, t] of before.rows) if (!after?.hasKey(k)) removed.push(t);
  added.sort(compareLists);
  removed.sort(compareLists);
  return { added, removed };
}
