// unstable_numbers: names from number theory and counting, which most programs don't need.
//
// They have to be imported, so that `product` and the others stay free to be a program's own
// names: a shop has products too. What takes a whole number has a clause for those only, so
// that `gcd(1.5, 2)` is an error and not a wrong answer. Parameters have no types, as code
// without annotations couldn't call them then.

export const NUMBERS = `---
syntax: 4
---
fn whole(n) is floor(n) = n

// All the numbers of a list multiplied together. Of none it is 1, as their sum is 0.
// (fold can give anything, and '1 *' says that this is a number.)
pub fn product(xs): Number is 1 * xs.fold(1, (a, b) => a * b)

// The greatest whole number that divides both. It is never negative, and gcd(0, 0) is 0.
pub fn gcd(a, b): Number if whole(a) and whole(b) is common(abs(a), abs(b))
fn common(a: Number, b: Number): Number is if b = 0 then a else common(b, a % b)

// The least whole number that both divide. If either is 0, so is this.
pub fn lcm(a, b): Number if whole(a) and whole(b) is if a * b = 0 then 0 else abs(a) / gcd(a, b) * abs(b)

// n * (n - 1) * … * 1: how many ways there are to put n things in order.
pub fn factorial(n): Number if whole(n) and n >= 0 is product(range(1, n + 1))

// How many ways there are to choose k of n things.
pub fn binomial(n, k): Number if whole(n) and whole(k) and 0 <= k <= n is choose(n, min(k, n - k))
pub fn binomial(n, k) if whole(n) and whole(k) and n >= 0 is 0
fn choose(n, k): Number is 1 * range(1, k + 1).fold(1, (ways, i) => ways * (n - k + i) / i)
`;
