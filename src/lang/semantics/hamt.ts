// A persistent hash map from strings to values: a hash array mapped trie (HAMT, Bagwell 2001).
//
// Versions share structure, so copying a map is O(1) and a change costs O(log n).
// Edits are made in place on nodes that belong to the editing owner (Clojure's
// "transients"), so building a map one entry at a time doesn't copy anything. A
// node is shared as soon as a second owner can reach it; from then on, edits copy
// the path from the root down to the change and leave the shared nodes alone.

export type Owner = object;

const BITS = 5;
const WIDTH = 1 << BITS;
const MASK = WIDTH - 1;

// Every node starts with a numeric tag `t`, which is much faster to test than a property's presence.
interface Leaf<V> { readonly t: 0; readonly k: string; v: V; readonly h: number }
interface Branch<V> { readonly t: 1; bitmap: number; slots: Slot<V>[]; owner: Owner }
interface Bucket<V> { readonly t: 2; readonly h: number; leaves: Leaf<V>[]; owner: Owner } // same hash, different keys
type Slot<V> = Leaf<V> | Branch<V> | Bucket<V>;
export type Root<V> = Branch<V> | null;

const isBranch = <V>(s: Slot<V>): s is Branch<V> => s.t === 1;
const isBucket = <V>(s: Slot<V>): s is Bucket<V> => s.t === 2;
const branch = <V>(bitmap: number, slots: Slot<V>[], owner: Owner): Branch<V> => ({ t: 1, bitmap, slots, owner });
const bucket = <V>(h: number, leaves: Leaf<V>[], owner: Owner): Bucket<V> => ({ t: 2, h, leaves, owner });

/** Insert into an array at i, in place (faster than splice for small arrays). */
function insertAt<T>(a: T[], i: number, x: T) {
  for (let j = a.length; j > i; j--) a[j] = a[j - 1];
  a[i] = x;
}

export function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function popcount(x: number): number {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24);
}

const frag = (h: number, shift: number) => (h >>> shift) & MASK;

export function get<V>(root: Root<V>, k: string, h = hash(k)): V | undefined {
  let node: Slot<V> | null = root;
  let shift = 0;
  while (node) {
    if (isBranch(node)) {
      const bit = 1 << frag(h, shift);
      if (!(node.bitmap & bit)) return undefined;
      node = node.slots[popcount(node.bitmap & (bit - 1))];
      shift += BITS;
    } else if (isBucket(node)) {
      return node.h === h ? node.leaves.find((l) => l.k === k)?.v : undefined;
    } else {
      return node.k === k ? node.v : undefined;
    }
  }
  return undefined;
}

// Whether the last set() added a key, or the last remove() removed one. A module-level
// flag rather than a result object, because these run once per fact per index.
let changed = false;
export const lastChanged = () => changed;

/** Set k to v, returning the new root. lastChanged() tells whether k was new. */
export function set<V>(root: Root<V>, k: string, v: V, owner: Owner, h = hash(k)): Branch<V> {
  changed = false;
  return setIn(root ?? branch<V>(0, [], owner), 0, { t: 0, k, v, h }, owner) as Branch<V>;
}

function setIn<V>(node: Slot<V>, shift: number, leaf: Leaf<V>, owner: Owner): Slot<V> {
  if (isBranch(node)) {
    const bit = 1 << frag(leaf.h, shift);
    const i = popcount(node.bitmap & (bit - 1));
    if (!(node.bitmap & bit)) {
      changed = true;
      const b = editable(node, owner);
      insertAt(b.slots, i, leaf);
      b.bitmap |= bit;
      return b;
    }
    const child = node.slots[i];
    const next = setIn(child, shift + BITS, leaf, owner);
    if (next === child) return node;
    const b = editable(node, owner);
    b.slots[i] = next;
    return b;
  }
  if (isBucket(node)) {
    if (node.h === leaf.h) {
      const j = node.leaves.findIndex((l) => l.k === leaf.k);
      if (j >= 0 && node.leaves[j].v === leaf.v) return node;
      const b = node.owner === owner ? node : bucket(node.h, [...node.leaves], owner);
      if (j >= 0) b.leaves[j] = leaf; else { b.leaves.push(leaf); changed = true; }
      return b;
    }
    return split(node, node.h, leaf, shift, owner);
  }
  if (node.k === leaf.k) return node.v === leaf.v ? node : leaf;
  return split(node, node.h, leaf, shift, owner);
}

/** Two entries collide at this level: push them down into a new branch. */
function split<V>(old: Slot<V>, oldHash: number, leaf: Leaf<V>, shift: number, owner: Owner): Slot<V> {
  changed = true;
  if (oldHash === leaf.h) {
    // a full 32-bit hash collision: keep both in a bucket (different hashes always part by shift 30)
    const leaves = isBucket(old) ? [...old.leaves, leaf] : [old as Leaf<V>, leaf];
    return bucket(leaf.h, leaves, owner);
  }
  const b: Branch<V> = branch(1 << frag(oldHash, shift), [old], owner);
  return setIn(b, shift, leaf, owner);
}

function editable<V>(node: Branch<V>, owner: Owner): Branch<V> {
  return node.owner === owner ? node : branch(node.bitmap, node.slots.slice(), owner);
}

/** Remove k, returning the new root. lastChanged() tells whether k was present. */
export function remove<V>(root: Root<V>, k: string, owner: Owner, h = hash(k)): Root<V> {
  changed = false;
  if (!root) return root;
  const next = removeIn(root, 0, k, h, owner);
  if (!changed) return root;
  if (next === null || isBranch(next)) return next;
  return branch(1 << frag(h, 0), [next], owner); // keep a branch at the root
}

function removeIn<V>(node: Slot<V>, shift: number, k: string, h: number, owner: Owner): Slot<V> | null {
  if (isBranch(node)) {
    const bit = 1 << frag(h, shift);
    if (!(node.bitmap & bit)) return node;
    const i = popcount(node.bitmap & (bit - 1));
    const child = node.slots[i];
    const next = removeIn(child, shift + BITS, k, h, owner);
    if (next === child) return node;
    if (next === null) {
      if (node.bitmap === bit) return null;
      const b = editable(node, owner);
      b.slots.splice(i, 1);
      b.bitmap &= ~bit;
      // a branch left holding a single leaf can be replaced by that leaf
      if (shift > 0 && b.slots.length === 1 && !isBranch(b.slots[0])) return b.slots[0];
      return b;
    }
    const b = editable(node, owner);
    b.slots[i] = next;
    if (shift > 0 && b.slots.length === 1 && !isBranch(next)) return next;
    return b;
  }
  if (isBucket(node)) {
    if (node.h !== h) return node;
    const j = node.leaves.findIndex((l) => l.k === k);
    if (j < 0) return node;
    changed = true;
    if (node.leaves.length === 2) return node.leaves[1 - j];
    const b = node.owner === owner ? node : bucket(node.h, [...node.leaves], owner);
    b.leaves.splice(j, 1);
    return b;
  }
  if (node.k !== k) return node;
  changed = true;
  return null;
}

export function* entries<V>(root: Root<V>): Generator<[string, V]> {
  if (root) yield* walk(root);
}

function* walk<V>(node: Slot<V>): Generator<[string, V]> {
  if (isBranch(node)) { for (const s of node.slots) yield* walk(s); }
  else if (isBucket(node)) { for (const l of node.leaves) yield [l.k, l.v]; }
  else yield [node.k, node.v];
}

/** Call f with every entry and its hash. */
export function forEach<V>(root: Root<V>, f: (k: string, v: V, h: number) => void) {
  if (root) eachIn(root, f);
}

function eachIn<V>(node: Slot<V>, f: (k: string, v: V, h: number) => void) {
  if (isBranch(node)) { for (const s of node.slots) eachIn(s, f); }
  else if (isBucket(node)) { for (const l of node.leaves) f(l.k, l.v, l.h); }
  else f(node.k, node.v, node.h);
}

/** Push every value into `out` (faster than iterating a generator). */
export function collect<V>(root: Root<V>, out: V[]): V[] {
  if (root) collectIn(root, out);
  return out;
}

function collectIn<V>(node: Slot<V>, out: V[]) {
  if (isBranch(node)) { for (const s of node.slots) collectIn(s, out); }
  else if (isBucket(node)) { for (const l of node.leaves) out.push(l.v); }
  else out.push(node.v);
}

/**
 * Entries of `a` missing from `b` and entries of `b` missing from `a`, by key.
 * Subtrees the two versions share are skipped, so comparing two versions of a
 * large map costs time proportional to what changed, not to its size.
 */
export function difference<V>(a: Root<V>, b: Root<V>, onlyA: (k: string, v: V) => void, onlyB: (k: string, v: V) => void) {
  if (a === b) return;
  if (!a) { for (const [k, v] of entries(b)) onlyB(k, v); return; }
  if (!b) { for (const [k, v] of entries(a)) onlyA(k, v); return; }
  diffIn(a, b, onlyA, onlyB);
}

function diffIn<V>(a: Slot<V>, b: Slot<V>, onlyA: (k: string, v: V) => void, onlyB: (k: string, v: V) => void) {
  if (a === b) return;
  if (isBranch(a) && isBranch(b)) {
    for (let f = 0; f < WIDTH; f++) {
      const bit = 1 << f;
      const ha = a.bitmap & bit, hb = b.bitmap & bit;
      if (!ha && !hb) continue;
      const sa = ha ? a.slots[popcount(a.bitmap & (bit - 1))] : null;
      const sb = hb ? b.slots[popcount(b.bitmap & (bit - 1))] : null;
      if (sa && sb) diffIn(sa, sb, onlyA, onlyB);
      else if (sa) for (const [k, v] of walk(sa)) onlyA(k, v);
      else if (sb) for (const [k, v] of walk(sb)) onlyB(k, v);
    }
    return;
  }
  if (!isBranch(a) && !isBucket(a) && !isBranch(b) && !isBucket(b)) {
    // two single entries: the common case at the bottom of two tries built separately
    if (a.k !== b.k) { onlyA(a.k, a.v); onlyB(b.k, b.v); }
    return;
  }
  // different shapes (an entry against a branch, or collision buckets): compare by key
  const ma = new Map(walk(a)), mb = new Map(walk(b));
  for (const [k, v] of ma) if (!mb.has(k)) onlyA(k, v);
  for (const [k, v] of mb) if (!ma.has(k)) onlyB(k, v);
}
