// unstable_probability: what probability models need besides unstable_relations.
//
// A model needs no type of its own. A factor is a relation from an assignment to a weight,
// and joining factors and adding their products up is an ordinary query, which the engine
// works out one variable at a time when it is large (semantics/eliminate.ts). So this has
// only what a program can't write itself, or would get wrong: logarithms, for products of so
// many small weights that they would round to 0 and look impossible, and a check that a
// table is a distribution.
//
// `ln` and `e_to` are the parts not written in Floor (semantics/builtins.ts, %log and %exp).

export const PROBABILITY = `---
syntax: 2
---
// The natural logarithm. What has probability 0 has none: leave its row out.
pub fn log(x: Number) = ln(x)
pub fn exp(x: Number) = e_to(x)

// weight(h, l): one row per hypothesis h, with the logarithm of its weight. The same as
// normalize over the weights, but however small they are. A hypothesis that can't be has no row.
pub relation normalize_log(weight: Relation, h, p) if weight(h, l), m = max([k for weight(_, k)]),
  z = sum([exp(k - m) for weight(g, k)]), p = exp(l - m) / z
// weight(group, h, l): the same, once per group.
pub relation normalize_log_by(weight: Relation, group, h, p) if weight(group, h, l), m = max([k for weight(group, _, k)]),
  z = sum([exp(k - m) for weight(group, g, k)]), p = exp(l - m) / z

// weight(group, h, w): the groups whose weights don't add up to 1, and what they add up to. The
// rows of a conditional distribution should, once for each condition; those of another factor needn't.
pub relation distribution_gap(weight: Relation, group, z) if weight(group, _, _), z = sum([w for weight(group, h, w)]), abs(z - 1) > 0.000000001
`;
