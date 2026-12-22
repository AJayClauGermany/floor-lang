// unstable_random: chance without breaking the rule that a program and its messages
// decide its whole history.
//
// Every function takes a seed, last, and is pure: the same seed gives the same answer, on
// any machine, in any order. A seed is any value, so a program makes a different draw by
// naming it differently: `roll(6, [now, self, "attack"])`. This is counter-based ("keyed")
// random number generation, as in Salmon et al. (2011), and why these can be used in rules,
// checked by tests and replayed. Unpredictable chance has to come from the host, as a seed.
//
// `draw(value)` is the one part not written in Floor: a number in [0, 1) made from the
// value (semantics/builtins.ts, %random). Each function puts its name in, so two of them
// given the same seed don't move together.

export const RANDOM = `---
syntax: 2
---
// A number from 0 up to, but not including, 1.
pub fn uniform(seed) = draw(["uniform", seed])

// True with probability p.
pub fn chance(p: Number, seed) = draw(["chance", seed]) < p

// A whole number from lo to hi, both included.
pub fn between(lo: Number, hi: Number, seed) = ceil(lo) + floor(draw(["between", seed]) * (floor(hi) - ceil(lo) + 1))

// One roll of a die: from 1 to sides.
pub fn roll(sides: Number, seed) = between(1, sides, ["roll", seed])

// Some(x) for one element of a list, None if it is empty.
pub fn pick(xs: [Any], seed) = xs.nth(floor(draw(["pick", seed]) * len(xs)))

// The list in a random order.
pub fn shuffle(xs: [Any], seed) = range(0, len(xs)).sortBy(i => draw(["shuffle", seed, i])).map(i => xs.drop(i).take(1)).flatten()
`;
