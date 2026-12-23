// unstable_relations: Floor's library of relations, written in Floor.
//
// Every definition here takes relations as parameters (semantics/generics.ts), so it
// costs nothing until a program uses it: `closure(trusts, a, b)` adds closure's rules for
// trusts, and nothing else. A program that defines a name itself uses its own definition.
// The library is in the Recommended syntax, pinned by its front matter, so it reads the
// same whatever syntax a program is written in.
//
// Binary relations: `r(x, y)`. Domains and sets are unary relations, `d(x)`, or tests.
// Integer spans are binary relations of inclusive ends, `s(lo, hi)`.
// Properties come in pairs: a *gap* relation lists the counterexamples, and the property
// holds when there are none. A query can show the gaps, a watch track them, and `never`
// forbid them; the property alone only says yes or no.

import type { Program } from "../core/model.ts";
import { readSource } from "../syntax/index.ts";

export const RELATIONS_LIBRARY = `---
syntax: 2
---
// Transformations: each is a new relation; the relations it is given are untouched.
pub relation inverse(r: Relation, x, y) if r(y, x)
pub relation compose(r: Relation, s: Relation, x, z) if r(x, y), s(y, z)
pub relation union(r: Relation, s: Relation, x, y) if r(x, y)
pub relation union(r, s, x, y) if s(x, y)
pub relation intersection(r: Relation, s: Relation, x, y) if r(x, y), s(x, y)
pub relation difference(r: Relation, s: Relation, x, y) if r(x, y), not s(x, y)
pub relation symmetric_closure(r: Relation, x, y) if r(x, y)
pub relation symmetric_closure(r, x, y) if r(y, x)
pub relation closure(r: Relation, x, y) if r(x, y)
pub relation closure(r, x, z) if closure(r, x, y), r(y, z)

// Properties, each with its counterexamples.
pub relation transitivity_gap(r: Relation, x, y, z) if r(x, y), r(y, z), not r(x, z)
pub relation transitive(r: Relation) if not transitivity_gap(r, _, _, _)
pub relation symmetry_gap(r: Relation, x, y) if r(x, y), not r(y, x)
pub relation symmetric(r: Relation) if not symmetry_gap(r, _, _)
pub relation antisymmetry_gap(r: Relation, x, y) if r(x, y), r(y, x), x != y
pub relation antisymmetric(r: Relation) if not antisymmetry_gap(r, _, _)
pub relation functional_gap(r: Relation, x, y, z) if r(x, y), r(x, z), y != z
pub relation functional(r: Relation) if not functional_gap(r, _, _, _)
pub relation subset_gap(r: Relation, s: Relation, x, y) if r(x, y), not s(x, y)
pub relation subset(r: Relation, s: Relation) if not subset_gap(r, s, _, _)
pub relation equal(r: Relation, s: Relation) if subset(r, s), subset(s, r)

// Relative to a domain d: what is reflexive, comparable or a complement depends on which
// individuals there are, not only on the pairs.
pub rule identity(d, x, x) if d(x)
pub relation restrict(r: Relation, d: Relation, x, y) if r(x, y), d(x), d(y)
pub relation domain_gap(r: Relation, d: Relation, x, y) if r(x, y), not d(x)
pub relation domain_gap(r, d, x, y) if r(x, y), not d(y)
pub relation reflexivity_gap(r: Relation, d: Relation, x) if d(x), not r(x, x)
pub relation reflexive(r: Relation, d: Relation) if not reflexivity_gap(r, d, _)
pub relation irreflexivity_gap(r: Relation, d: Relation, x) if d(x), r(x, x)
pub relation irreflexive(r: Relation, d: Relation) if not irreflexivity_gap(r, d, _)
pub relation comparable_gap(r: Relation, d: Relation, x, y) if d(x), d(y), not r(x, y), not r(y, x)
// comparable: every two individuals are related, one way round or the other. Not "total", which
// programs want for a sum.
pub relation comparable(r: Relation, d: Relation) if not comparable_gap(r, d, _, _)
pub relation complement(r: Relation, d: Relation, x, y) if d(x), d(y), not r(x, y)
pub relation reflexive_closure(r: Relation, d: Relation, x, y) if r(x, y)
pub rule reflexive_closure(r, d, x, x) if d(x)
pub relation preorder(r: Relation, d: Relation) if reflexive(r, d), transitive(r)
pub relation partial_order(r: Relation, d: Relation) if preorder(r, d), antisymmetric(r)
pub relation equivalence(r: Relation, d: Relation) if preorder(r, d), symmetric(r)

// Sets: one-column relations, such as domains. A set given as a test (a function that
// returns true or false) can be intersected with or taken away from a set that lists
// its members, but not listed itself: set_union of two tests has no rows to list.
pub relation set_union(a: Relation, b: Relation, x) if a(x)
pub relation set_union(a, b, x) if b(x)
pub relation set_intersection(a: Relation, b: Relation, x) if a(x), b(x)
pub relation set_difference(a: Relation, b: Relation, x) if a(x), not b(x)
pub relation set_complement(a: Relation, d: Relation, x) if d(x), not a(x)
pub relation set_product(a: Relation, b: Relation, x, y) if a(x), b(y)
pub relation set_image(r: Relation, a: Relation, y) if a(x), r(x, y)
pub relation set_subset_gap(a: Relation, b: Relation, x) if a(x), not b(x)
pub relation set_subset(a: Relation, b: Relation) if not set_subset_gap(a, b, _)
pub relation set_equal(a: Relation, b: Relation) if set_subset(a, b), set_subset(b, a)
pub relation set_disjoint(a: Relation, b: Relation) if not set_intersection(a, b, _)

// Integer spans: s(lo, hi) holds every integer from lo to hi, both ends included. Rows may
// overlap or touch. Spans are tested and combined from their ends alone, so a span of a
// million integers costs what a span of one does. Only span_values lists the integers.
pub relation span_values(s: Relation, x) if s(lo, hi), x in range(lo, hi + 1)
pub relation span_restrict(s: Relation, c: Relation, x) if c(x), s(lo, hi), x >= lo, x <= hi
pub relation span_gap(s: Relation, c: Relation, x) if c(x), not span_restrict(s, c, x)
// A combination of two sets of spans can only start or stop next to one of their ends.
pub relation span_near(a: Relation, b: Relation, p) if a(lo, hi), q in [lo, hi], d in [-1, 0, 1], p = q + d
pub relation span_near(a, b, p) if b(lo, hi), q in [lo, hi], d in [-1, 0, 1], p = q + d
// The longest runs of those points that a set of them, inside, holds.
pub relation span_runs(inside: Relation, near: Relation, lo, hi) if inside(lo), near(lo - 1), not inside(lo - 1),
  hi = min([e for inside(e), near(e + 1), not inside(e + 1), e >= lo])
pub relation span_union(a: Relation, b: Relation, lo, hi) if
  span_runs(set_union(span_restrict(a, span_near(a, b)), span_restrict(b, span_near(a, b))), span_near(a, b), lo, hi)
pub relation span_intersection(a: Relation, b: Relation, lo, hi) if
  span_runs(span_restrict(b, span_restrict(a, span_near(a, b))), span_near(a, b), lo, hi)
pub relation span_difference(a: Relation, b: Relation, lo, hi) if
  span_runs(span_gap(b, span_restrict(a, span_near(a, b))), span_near(a, b), lo, hi)
pub relation span_normal(s: Relation, lo, hi) if span_union(s, s, lo, hi)
pub relation span_size(s: Relation, n) if n = sum([hi - lo + 1 for span_normal(s, lo, hi)])

// Worlds: valid(w) lists the worlds that satisfy a model, holds(w, a) what is so in each.
// A claim is necessary only if some world exists: with none, nothing is claimed.
pub relation possibly(valid: Relation, holds: Relation, a) if valid(w), holds(w, a)
pub relation necessarily(valid: Relation, holds: Relation, a) if possibly(valid, holds, a), forall valid(v) { holds(v, a) }
pub relation satisfiable(valid: Relation) if valid(_)

// Evidence and weights. Each names the column that tells rows apart (the source, the
// hypothesis), so equal values from different rows are counted, not merged.
// cause(source, p): the chance that at least one of independent causes happens.
pub relation noisy_or(cause: Relation, p) if p = 1 - [1 - q for cause(source, q)].fold(1, (acc, v) => acc * v)
// weight(h, w): one row per hypothesis h, of mutually exclusive ones. Normalized when some
// weight is positive; a zero weight stays a hypothesis, with probability 0.
pub relation weight_gap(weight: Relation, h, w) if weight(h, w), w < 0
pub relation weight_gap(weight, h, w) if functional_gap(weight, h, w, _)
pub relation normalize(weight: Relation, h, p) if weight(h, w), z = sum([v for weight(g, v)]), z > 0, p = w / z
pub relation no_support(weight: Relation) if not normalize(weight, _, _)
// weight(group, h, w): the same, once per group, such as an observer.
pub relation normalize_by(weight: Relation, group, h, p) if weight(group, h, w), z = sum([v for weight(group, g, v)]), z > 0, p = w / z
pub relation no_support_by(weight: Relation, group) if weight(group, _, _), not normalize_by(weight, group, _, _)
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
