import type { Decl } from "../core/model.ts";
import type { RelInfo } from "./checker.ts";

/** A graph has one output and a key consisting of all its inputs. Unlike a
 * table it has no finite extension to allocate or iterate at tick zero. */
export interface ComputedRelation {
  kind: "computed";
  name: string;
  arity: number;
  cols: string[];
  keys: number[];
  loc: Extract<Decl, { k: "fn" }>["loc"];
}

export type Relation = RelInfo | ComputedRelation;

export class RelationCatalog {
  readonly tables = new Map<string, RelInfo>();
  private readonly graphs = new Map<string, ComputedRelation>();

  define(d: Extract<Decl, { k: "fn" }>) {
    let result = "result";
    while (d.params.includes(result)) result = "_" + result;
    this.graphs.set(d.name, {
      kind: "computed", name: d.name, arity: d.params.length + 1, loc: d.loc,
      cols: [...d.params, result], keys: d.params.map((_, i) => i),
    });
  }

  get(name: string): Relation | undefined {
    return this.tables.get(name) ?? this.graphs.get(name);
  }

  *values(): IterableIterator<Relation> {
    yield* this.tables.values();
    yield* this.graphs.values();
  }
}
