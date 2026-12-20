// Floor's library of relations, written in Floor.
//
// Every definition here takes relations as parameters (semantics/generics.ts), so it
// costs nothing until a program uses it: `closure(trusts, a, b)` adds closure's rules for
// trusts, and nothing else. A program that defines a name itself uses its own definition.
// The library is in the Recommended syntax, pinned by its front matter, so it reads the
// same whatever syntax a program is written in.
//
// Binary relations throughout: `r(x, y)`. Domains are unary relations: `d(x)`.
// Properties come in pairs: a *gap* relation lists the counterexamples, and the property
// holds when there are none. A query can show the gaps, a watch track them, and `never`
// forbid them; the property alone only says yes or no.

import type { Program } from "./core/model.ts";
import { readSource } from "./syntax/index.ts";

export const RELATIONS_LIBRARY = `---
syntax: 2
---
// Transformations: each is a new relation; the relations it is given are untouched.
relation inverse(r, x, y) if r(y, x)
relation compose(r, s, x, z) if r(x, y), s(y, z)
relation union(r, s, x, y) if r(x, y)
relation union(r, s, x, y) if s(x, y)
relation intersection(r, s, x, y) if r(x, y), s(x, y)
relation difference(r, s, x, y) if r(x, y), not s(x, y)
relation symmetric_closure(r, x, y) if r(x, y)
relation symmetric_closure(r, x, y) if r(y, x)
relation closure(r, x, y) if r(x, y)
relation closure(r, x, z) if closure(r, x, y), r(y, z)

// Properties, each with its counterexamples.
relation transitivity_gap(r, x, y, z) if r(x, y), r(y, z), not r(x, z)
relation transitive(r) if not transitivity_gap(r, _, _, _)
relation symmetry_gap(r, x, y) if r(x, y), not r(y, x)
relation symmetric(r) if not symmetry_gap(r, _, _)
relation antisymmetry_gap(r, x, y) if r(x, y), r(y, x), x != y
relation antisymmetric(r) if not antisymmetry_gap(r, _, _)
relation functional_gap(r, x, y, z) if r(x, y), r(x, z), y != z
relation functional(r) if not functional_gap(r, _, _, _)
relation subset_gap(r, s, x, y) if r(x, y), not s(x, y)
relation subset(r, s) if not subset_gap(r, s, _, _)
relation equal(r, s) if subset(r, s), subset(s, r)

// Relative to a domain d: what is reflexive, total or a complement depends on which
// individuals there are, not only on the pairs.
rule identity(d, x, x) if d(x)
relation restrict(r, d, x, y) if r(x, y), d(x), d(y)
relation domain_gap(r, d, x, y) if r(x, y), not d(x)
relation domain_gap(r, d, x, y) if r(x, y), not d(y)
relation reflexivity_gap(r, d, x) if d(x), not r(x, x)
relation reflexive(r, d) if not reflexivity_gap(r, d, _)
relation irreflexivity_gap(r, d, x) if d(x), r(x, x)
relation irreflexive(r, d) if not irreflexivity_gap(r, d, _)
relation totality_gap(r, d, x, y) if d(x), d(y), not r(x, y), not r(y, x)
relation total(r, d) if not totality_gap(r, d, _, _)
relation complement(r, d, x, y) if d(x), d(y), not r(x, y)
relation reflexive_closure(r, d, x, y) if r(x, y)
rule reflexive_closure(r, d, x, x) if d(x)
relation preorder(r, d) if reflexive(r, d), transitive(r)
relation partial_order(r, d) if preorder(r, d), antisymmetric(r)
relation equivalence(r, d) if preorder(r, d), symmetric(r)
`;

let parsed: Program | undefined;

/** The library as a program: definitions only, which a program's uses expand. */
export function relationsLibrary(): Program {
  if (!parsed) {
    const read = readSource(RELATIONS_LIBRARY);
    parsed = read.syntax.parse(read.body);
  }
  return parsed;
}
