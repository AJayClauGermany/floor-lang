// EXPERIMENTAL. Not part of Floor: the parser doesn't read this notation.
//
// Approach 2 of docs/parallel-values.md: a scoped notation for alternatives that is only
// a shorter way to write a query. A scope is lowered into one ordinary Floor rule whose
// columns are its bindings, so the engine, explanations, incremental updates and
// historical reads treat it as they treat any rule. `observe` projects that rule.
//
//   let x where square(x, 16)     a choice: the query must bind x
//   let y = abs(x)                a value per choice: y = abs(x)
//   where x > 0                   a constraint on the choices
//   observe y                     relation observe_1(y) if scope(_, y, _)
//
// Each `let` names a binding once, so every use of `x` is the same choice and a second
// `let … where` is a second choice. Nothing here can leave the scope except through
// `observe`, which is a relation: that is the limit approach 3 tries to lift.

export interface Lowered {
  /** The Floor source: the scope's rule and one rule per observation. */
  source: string;
  /** The scope's bindings, its columns in order. */
  bindings: string[];
  /** The relation of each observation, in order. */
  observations: string[];
  /** The bindings each observation projects onto. */
  observed: string[][];
}

export function lowerScope(notation: string, name = "scope"): Lowered {
  const bindings: string[] = [];
  const items: string[] = [];
  const observed: string[][] = [];
  for (const raw of notation.split("\n")) {
    const line = raw.replace(/\/\/.*$/, "").trim();
    if (!line) continue;
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^let\s+([a-z_][\w]*)\s+where\s+(.+)$/))) { fresh(m[1]); items.push(m[2]); }
    else if ((m = line.match(/^let\s+([a-z_][\w]*)\s*=\s*(.+)$/))) { fresh(m[1]); items.push(`${m[1]} = (${m[2]})`); }
    else if ((m = line.match(/^where\s+(.+)$/))) items.push(m[1]);
    else if ((m = line.match(/^observe\s+(.+)$/))) {
      const names = m[1].split(",").map((s) => s.trim());
      for (const n of names) if (!bindings.includes(n)) throw new Error(`'${n}' is not bound in this scope`);
      observed.push(names);
    } else throw new Error(`Not scope notation: ${line}`);
  }
  if (!bindings.length) throw new Error("A scope needs at least one binding");
  const head = `${name}(${bindings.join(", ")})`;
  const observations = observed.map((_, i) => `${name}_observe_${i + 1}`);
  const rules = observed.map((names, i) => `relation ${observations[i]}(${names.join(", ")}) if ${name}(${bindings.map((b) => (names.includes(b) ? b : "_")).join(", ")})`);
  return { source: [`relation ${head} if ${items.join(", ")}`, ...rules].join("\n"), bindings, observations, observed };

  function fresh(n: string) {
    // a second `let x` would make the same name two choices: refuse it rather than guess
    if (bindings.includes(n)) throw new Error(`'${n}' is already bound in this scope: a binding is one choice`);
    bindings.push(n);
  }
}
