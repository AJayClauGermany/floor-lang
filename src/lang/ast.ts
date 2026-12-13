// Abstract syntax tree for Floor.
//
// A Floor program is a list of top-level declarations. Each declaration belongs to
// one paradigm, which the playground colours accordingly:
//   functional: type, fn, show
//   logic:      rel, fact, rule, never, warn, watch
//   objects:    interface, actor, spawn
//   reactive:   when, at   (plus the tick-by-tick evaluation of everything above)

import type { Loc } from "./lexer.ts";

// ---------- expressions ----------

export type Expr =
  | { k: "num"; v: number; loc: Loc }
  | { k: "str"; parts: (string | Expr)[]; loc: Loc }
  | { k: "bool"; v: boolean; loc: Loc }
  | { k: "ref"; name: string; loc: Loc } // @ana
  | { k: "self"; loc: Loc }
  | { k: "now"; loc: Loc }
  | { k: "wild"; loc: Loc } // _ (only meaningful in patterns)
  | { k: "var"; name: string; loc: Loc }
  | { k: "ctor"; name: string; args: Expr[]; loc: Loc } // Angry(@ben), Calm
  | { k: "list"; items: Expr[]; rest?: Expr; loc: Loc } // [a, b] or [h, ...t]
  | { k: "record"; spread?: Expr; fields: { name: string; value: Expr }[]; loc: Loc }
  | { k: "field"; obj: Expr; name: string; loc: Loc }
  | { k: "call"; fn: Expr; args: Expr[]; loc: Loc }
  | { k: "qcall"; cls: string; name: string; args: Expr[]; loc: Loc } // Character.mood(c, m) in queries
  | { k: "unary"; op: "-" | "not"; e: Expr; loc: Loc }
  | { k: "binary"; op: string; l: Expr; r: Expr; loc: Loc }
  | { k: "if"; c: Expr; t: Expr; e: Expr; loc: Loc }
  | { k: "let"; pat: Expr; value: Expr; body: Expr; loc: Loc }
  | { k: "match"; e: Expr; arms: { pat: Expr; guard?: Expr; body: Expr }[]; loc: Loc }
  | { k: "lambda"; params: string[]; body: Expr; loc: Loc }
  | { k: "comp"; head: Expr; body: BodyItem[]; loc: Loc }; // [expr | query]

// ---------- queries (rule bodies, comprehensions, for, when, never, watch) ----------

export interface Atom {
  rel: string; // relation name, e.g. "knows" or "Character.mood"
  args: Expr[];
  loc: Loc;
}

export type BodyItem =
  | { k: "atom"; atom: Atom; loc: Loc }
  | { k: "not"; atom: Atom; loc: Loc }
  | { k: "bind"; pat: Expr; e: Expr; loc: Loc } // pat = e
  | { k: "in"; pat: Expr; e: Expr; loc: Loc } // pat in list
  | { k: "guard"; e: Expr; loc: Loc };

// ---------- statements (inside actor handlers, `at` blocks and `when` blocks) ----------

export type Stmt =
  | { k: "assign"; name: string; e: Expr; loc: Loc } // field := e
  | { k: "let"; pat: Expr; e: Expr; loc: Loc }
  | { k: "spawn"; name: string; cls: string; args: Expr[]; loc: Loc } // let x = spawn Cls(args)
  | { k: "insert"; atom: Atom; loc: Loc }
  | { k: "retract"; atom: Atom; loc: Loc }
  | { k: "send"; target: Expr; msg: string; args: Expr[]; loc: Loc } // target <- msg(args)
  | { k: "emit"; name: string; args: Expr[]; loc: Loc }
  | { k: "if"; c: Expr; then: Stmt[]; else?: Stmt[]; loc: Loc }
  | { k: "for"; body: BodyItem[]; block: Stmt[]; loc: Loc }
  | { k: "match"; e: Expr; arms: { pat: Expr; guard?: Expr; body: Stmt[] }[]; loc: Loc };

// ---------- declarations ----------

export interface Handler {
  name: string;
  params: string[];
  body: Stmt[];
  loc: Loc;
}

export type Decl =
  | { k: "type"; name: string; ctors: { name: string; fields: string[] }[]; loc: Loc }
  | { k: "fn"; name: string; params: string[]; body: Expr; loc: Loc }
  | { k: "rel"; name: string; cols: string[]; loc: Loc }
  | { k: "fact"; atoms: Atom[]; loc: Loc }
  | { k: "rule"; head: Atom; body: BodyItem[]; loc: Loc }
  | { k: "check"; level: "never" | "warn"; message: string; body: BodyItem[]; loc: Loc }
  | { k: "when"; body: BodyItem[]; block: Stmt[]; loc: Loc }
  | { k: "interface"; name: string; msgs: { name: string; params: string[] }[]; loc: Loc }
  | {
      k: "actor";
      name: string;
      params: string[];
      implements: string[];
      state: { name: string; init: Expr; priv: boolean; loc: Loc }[];
      handlers: Handler[];
      loc: Loc;
    }
  | { k: "spawn"; name: string; cls: string; args: Expr[]; loc: Loc }
  | { k: "at"; tick: number; label?: string; block: Stmt[]; loc: Loc }
  | { k: "show"; e: Expr; loc: Loc }
  | { k: "watch"; body: BodyItem[]; src: string; loc: Loc };

export interface Program {
  decls: Decl[];
  src: string;
}
