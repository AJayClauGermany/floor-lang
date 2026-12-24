// What an actor sees of itself during a tick.
//
//   pub on order(name, qty) {
//     for product(name, price, left), left >= qty { insert product(name, price, left - qty) }
//   }
//
// Messages to one actor are handled one after the other. Each finds what is the actor's own
// as the last one left it: its fields, and also its tables. So of two orders for the last
// loaf in one tick, the second finds none. That is safe because nobody else changes them
// (owned.ts), so it doesn't matter when the messages to other actors are handled.
//
// Which of the two is read shows in the name. `product(…)`, without whose it is, is the
// actor's own as it is now. `Bakery.product(b, …)` is what everyone sees, as it was when the
// tick began, and so is what rules say of it: `b` can be any bakery, and a rule describes a
// finished tick. State works the same way, with `open` and `Bakery.open(b, x)`.
//
// The changes themselves are kept as a list, which the runtime carries out for everyone when
// the tick ends. Here they are carried out on a copy, and only if the actor reads the table.

import type { RelInfo } from "./checker.ts";
import { tupleKey, key, type Ref, type Value } from "./values.ts";
import type { Tuple, TupleSet } from "./tuples.ts";

/** A change to a table. In the pattern of rows to delete, null fits anything. */
export type Change =
  | { op: "insert"; rel: string; tuple: Tuple }
  | { op: "retract"; rel: string; args: (Value | null)[] };

/** Carry out a change. `changed` is told the key of each row that went or came. */
export function apply(set: TupleSet, c: Change, keys?: number[], changed?: (rowKey: string) => void) {
  const remove = (k: string) => { if (set.deleteKey(k)) changed?.(k); };
  if (c.op === "insert") {
    const k = tupleKey(c.tuple);
    // the new row replaces the row that has its key
    if (keys) for (const old of set.lookup(keys, keys.map((i) => c.tuple[i]))) { const o = tupleKey(old); if (o !== k) remove(o); }
    if (set.add(c.tuple)) changed?.(k);
  } else if (c.args.every((a) => a !== null)) remove(tupleKey(c.args as Value[]));
  else for (const [k, row] of [...set.rows]) if (c.args.every((a, i) => a === null || key(a) === key(row[i]))) remove(k);
}

/** One actor in one tick. */
export class Draft {
  /** what the messages so far did to its tables, and before them the author, in an `at` block */
  private readonly past: Change[] = [];
  /** what this one did */
  private now: readonly Change[] = [];
  private working = new Map<string, Value>();
  /** copies of its tables, with the first `done` changes carried out */
  private readonly tables = new Map<string, { set?: TupleSet; done: number }>();

  constructor(
    self: Ref, public fields: ReadonlyMap<string, Value>,
    private readonly began: (rel: string) => TupleSet | undefined, private readonly rels: ReadonlyMap<string, RelInfo>, setUp: readonly Change[],
  ) {
    for (const c of setUp) {
      if (!rels.get(c.rel)?.owner) continue;
      const [owner, ...rest] = c.op === "insert" ? c.tuple : c.args;
      if (owner !== null && key(owner) !== key(self)) continue;
      this.past.push(c.op === "insert" ? c : { ...c, args: [self, ...rest] });
    }
  }

  /** Start a message, which adds to `changes` and to the copy of the fields that this gives. */
  begin(changes: readonly Change[]): Map<string, Value> {
    this.now = changes;
    return this.working = new Map(this.fields);
  }

  /** End it: keep what it did, or go on as if it never came. */
  end(kept: boolean) {
    if (kept) { this.past.push(...this.now); this.fields = this.working; }
    else for (const [rel, t] of this.tables) if (t.done > this.past.length) this.tables.delete(rel);
    this.now = [];
  }

  /** A table, with the actor's rows as they are now. */
  readonly table = (rel: string): TupleSet | undefined => {
    const all = this.past.length + this.now.length, began = this.began(rel);
    let t = this.tables.get(rel);
    if (!t) this.tables.set(rel, t = { done: 0 });
    for (; t.done < all; t.done++) {
      const c = t.done < this.past.length ? this.past[t.done] : this.now[t.done - this.past.length];
      if (c.rel === rel) apply(t.set ??= began!.clone(), c, this.rels.get(rel)?.keys);
    }
    return t.set ?? began;
  };
}
