# Notation

How a program is written is what has changed most in Floor, so nothing here is a [candidate](README.md#rules) yet. A second runtime still has to read some notation, and that is this one: the cases are written in it. What a program means doesn't depend on it. If the notation changes, the cases are rewritten and say the same.

## Files

- **[file.text]** A program is Unicode text. Space, tab and the ends of lines separate words and mean nothing else.
- **[file.comment]** `//` starts a comment that goes to the end of the line, and `/*` one that goes to the next `*/`. Neither starts inside a text. A program means the same without its comments. A runtime can look into them for what concerns only itself, as JavaScript does for [`// runtime:`](../docs/language.md#comments-for-the-runtime), and another can pass over that.
- **[file.version]** A file can start with front matter, which is about how to read the rest and nothing else: a line `---`, lines of `key: value`, and another `---`. `syntax: 4` says that the file is in the version described here. Without front matter, a file is in the latest version, which is this one.
- **[file.looks]** Other values of `syntax:` choose an older version or [another look](../docs/learn.md#other-looks). A runtime that has them turns a file into the same program that this notation would give.

## Words

- **[word.name]** A name is letters `A` to `Z` and `a` to `z`, digits and `_`, and doesn't start with a digit. It is a `Name` if it starts with a capital, and a `name` if not. `_` alone isn't a name.
- **[word.reserved]** These are never names: `in if type fn let else match true false relation never warn for actor interface spawn self emit when now then fact rule insert delete not and or`.
- **[word.contextual]** The other words of the grammar, such as `state`, `test`, `at`, `key` and `is`, are names wherever the grammar doesn't ask for them.
- **[word.number]** A `number` is digits, and can have a point with digits after it and then an exponent: `3`, `2.5`, `1.5e-3`. It is the nearest 64-bit float. One too large for that is an error.
- **[word.ref]** A `ref` is `@` and then letters, digits or `_`, without a space.
- **[word.text]** A `text` is between double quotes, on one line. In it, `\n`, `\t`, `\r`, `\"`, `\\`, `\{` and `\}` stand for a new line, a tab, a carriage return, a quote, a backslash and braces. `\u{e9}` is the character with that number in hexadecimal, one to six digits. Any other backslash is an error.
- **[word.text.expression]** `{` in a text starts an expression, which goes to the `}` that closes it. It is a whole `Expr` of the grammar.
- **[word.text.sigils]** *(open)* `\$` and `\#`, which JavaScript reads as `$` and `#`.
- **[word.longest]** Punctuation is `... := <- => ++ == != <= >=` and `( ) [ ] { } , . : ; = < > + - * / % | ! _`. The longest that fits is taken.

## Grammar

- **[grammar.program]** A program is what `Program` below describes, and nothing else is one.

It is a [parsing expression grammar](https://en.wikipedia.org/wiki/Parsing_expression_grammar): `/` takes the first alternative that fits, and `*`, `+` and `?` take as much as they can. There is never a second way to read a program.

| | |
|---|---|
| `"fn"` | This word or punctuation |
| `name Name number text ref` | One word, as described above |
| `X,*` and `X,+` | Any number of `X`, or at least one, with commas between them. `X,*` can also have one after the last |
| `X;*` | Any number of `X`. Between, before and after them can be any number of `;` and `,` |
| `&X` and `!X` | What follows is, or isn't, `X`. It isn't read yet |
| `~X` | `X`, with nothing between it and the word before |
| `# extra` | Only for what a conservative runtime can leave out: libraries, relations given to relations, tests with a setup and so on. No case of a candidate uses these lines |

```peg
Program     <- (Decl ";"*)* End

Decl        <- "pub" !"is" !"=" Definition
             / "pub" Import                                                      # extra
             / Import                                                            # extra
             / Definition
             / ("never" / "warn") text "if" Query
             / "when" !"(" Query Block
             / "spawn" ref Is Name "(" Expr,* ")"
             / "at" number text? Block
             / "at" text Block
             / "show" Query
             / "test" text "{" TestItem;* "}"
Definition  <- "record" Name Params
             / "type" Name Is "|"? Constructor ("|" Constructor)+
             / "type" Name Is "|" Constructor
             / "type" Name ("(" Name,* ")")? Is TypeAtom !"|"
             / "fn" name "(" Parameter,* ")" (":" Type)? Effects? ("if" Or)? Is Expr
             / "let" name (":" Type)? Is Expr
             / "relation" name Is Table !"("
             / "relation" name Is Table "(" Given,* ")"                          # extra
             / "relation" name "(" name,* ")" Is Table "(" name,* ")"
             / "relation" name "(" name,* ")" Is Table "(" Given,* ")"           # extra
             / "relation" name "(" Column,* ")"
             / "fact" Atom,+
             / "rule" Head "if" Query
             / "interface" Name "{" Signature;* "}"
             / "actor" Name ("(" ActorParam,* ")")? (":" Name,+)? "{" Member;* "}"
Is          <- "is" / "="

Import      <- "from" Source "use" Use,+                                         # extra
             / "use" Use,+ "from" Source                                         # extra
Source      <- text / name                                                       # extra
Use         <- (name / Name) ("as" (name / Name))?                               # extra

Constructor <- Name Params?
Params      <- "(" Param,* ")"
Param       <- name (":" Type)?
Parameter   <- name ":" Type / Either
ActorParam  <- "pub" Param / Param
Column      <- name ":" ("min" / "max") "key"?                                   # extra
             / name (":" Type)? "key"?
Table       <- Name "." name / name
Given       <- Name "." name / Name / name                                       # extra
Signature   <- name Params
Effects     <- "!" Effect,+
Effect      <- "reads" / "time" / "state" / "writes" / "spawns" / "sends" / "emits"

Type        <- TypeAtom ("|" TypeAtom)*
TypeAtom    <- "[" Type,+ ","? "]" / "{" TypeField,* "}" / "(" Type ")" / Name ("(" Type,* ")")?
TypeField   <- name ":" Type

Member      <- "pub" (State / Relation / Handler) / State / Relation / Handler
State       <- "state" name (":" Type)? Is Expr
Relation    <- "relation" name "(" Column,* ")"
Handler     <- "on" name ("(" Parameter,* ")")? ("if" Or)? Block
             / "on" name ("(" Parameter,* ")")? Effects ("if" Or)? Block         # extra

Block       <- "{" Stmt;* "}"
Stmt        <- "let" name Is "spawn" Name "(" Expr,* ")"
             / "let" Pattern Is Expr
             / "insert" Atom
             / "delete" Atom
             / "emit" name "(" Expr,* ")"
             / If
             / "for" Query Block
             / "match" Or "{" StmtArm;* "}"
             / name ":=" Expr
             / Postfix "<-" name ("(" Expr,* ")")?
If          <- "if" Expr Block ("else" (If / Block))?
StmtArm     <- Either ("if" Or)? "=>" (Block / Stmt)

Query       <- Item ("," Item)*
Item        <- InExpect Plain "given" "{" (Without / Setup);* "}"                # extra
             / InExpect Plain When "given" "{" (Without / Setup);* "}"           # extra
             / InExpect Plain When                                               # extra
             / Plain
Plain       <- "forall" !"(" Query "{" Query "}"
             / InExpect "forall" !"(" Query "at" (number / text) "{" Query "}"   # extra
             / "not"? ("prev" / "once") &(name / Name / ref / "self") Postfix
             / Expr
When        <- !Setup "at" (text / Join)                                         # extra
Atom        <- (Table / "now") "(" Expr,* ")" / Subject
Subject     <- !Name Primary (Suffix &Suffix)* "." name "(" Expr,* ")"
Head        <- Atom &"if"
             / name "(" (name ":" Type / Expr),* ")"                             # extra

TestItem    <- "expect" ("always" !"(" / "eventually" !"(")? "not"? Query ("at" (number / text) !"{" !(text "{"))? !","
             / Without                                                           # extra
             / Setup                                                             # extra
Without     <- "without" (text / "at" number / Atom,+ !",")                      # extra
Setup       <- "fact" Atom,+ !","                                                # extra
             / "spawn" ref Is Name "(" Expr,* ")"                                # extra
             / "at" number text? Block                                           # extra
             / "at" text Block                                                   # extra

Expr        <- (name / "_") "=>" Expr
             / "(" Pattern,* ")" "=>" Expr
             / "if" Expr "then" Expr "else" Expr
             / "let" Pattern Is ExprBeforeIn "in" Expr
             / "match" Or "{" Arm;* "}"
             / Or
Arm         <- Either ("if" Or)? "=>" Expr
Or          <- And ("or" And)*
And         <- Compare ("and" Compare)*
Compare     <- Join (("<=" / "<") Join)+ !Comparison
             / Join ((">=" / ">") Join)+ !Comparison
             / Join "!=" Join !Comparison
             / Join ("=" / "==" / "in") (&("if" / "let" / "match") Expr / Join) !Comparison
             / Join
Comparison  <- "<=" / "<" / ">=" / ">" / "!=" / "=" / "==" / "in"
Join        <- Sum ("++" Sum)*
Sum         <- Product (("+" / "-") Product)*
Product     <- Unary (("*" / "/" / "%") Unary)*
Unary       <- "-" Unary / "not" Compare / Postfix
Postfix     <- Primary Suffix*
Suffix      <- "(" Expr,* ")" / "." name "(" Expr,* ")" / "." name
Primary     <- number / text / ref / "true" / "false" / "self" / "now" / "_"
             / name ~"[" Expr,* "]"
             / Name "." name ~"[" Expr,* "]"
             / Name "." name "(" Expr,* ")"
             / Name ("(" Expr,* ")")?
             / name
             / "(" Expr ")"
             / "[" Expr "for" Item (("for" / "," / "if") Item)* "]"
             / "[" Expr ("," Expr)* "," "..." Expr "]"
             / "[" Expr,* "]"
             / "{" ("..." Expr ","?)? Field,* "}"
Field       <- name (":" Expr)?

Either      <- Pattern ("|" Pattern)*
Pattern     <- "_" / "-"? number / text / ref / "true" / "false"
             / Name ("(" Either,* ")")?
             / name
             / "[" Either ("," Either)* "," "..." Pattern "]"
             / "[" Either,* "]"
             / "(" Either ")"
```

- **[grammar.in]** `ExprBeforeIn` is `Expr`, except that `in` isn't a comparison there, unless it is inside brackets. So the `in` of `let xs is [1, 2] in …` ends the value.
- **[grammar.asked]** `InExpect` takes no words. It fits inside what an `expect` asks, except in the braces after `given`. So only a test can ask `q at 3`.
- **[grammar.left]** `+ - * / %` and `++` group from the left: `7 - 2 - 1` is `4`.
- **[grammar.chain]** `a < b <= c` is `a < b and b <= c`, with `b` worked out once.
- **[grammar.not-equal]** `a != b` is `not a = b`, `a <= b` is `not a > b`, and `a >= b` is `not a < b`.

What the grammar allows still has to make sense. `_` and `[a, ...rest]` are only for where [patterns](3-functions.md#patterns) are: in the arguments of a relation, and on one side of `=` or before `in` in a query. `|` between patterns is only for the arms of a `match` and the parameters of functions and handlers. What follows `prev` and `once` ends in a call.

- **[grammar.open]** *(open)* Forms that JavaScript reads and that aren't above, such as `if x is Some(n) then …`, and a calculation where a pattern belongs, `fn f(n + 1) is n`, which fails when it is called.
