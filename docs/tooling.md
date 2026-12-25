# Tooling

Floor's tools find mistakes before a program runs. There is one checker behind all of them, so the command line, an editor and the test suite never disagree about whether a file is right.

It works on what a program means rather than on how it is written. Every [look](learn.md#other-looks) becomes the same model before anything looks at it, so a change of notation needs no change here, and a page in Python syntax gets the same help as one in Lisp's.

## On the command line

```sh
npm run check                      # README.md, docs and examples
npm run check -- my/world.floor docs
npm run check -- --hints           # hints too, not only how many
```

A file is right if everything in it compiles and every `test` passes. Errors are printed as `file:line:column: message`, and the command exits with 1 if there are any. After a syntax error it goes on with the next declaration, so one run reports them all.

Checking doesn't start the program or let any of its effects reach a host. It does work out the facts and run the tests, so a program that computes for ever is checked for ever. Editors have a [time limit](#in-an-editor).

`npm run conform` is about runtimes rather than programs: it tests one against [the specification](../spec/README.md), this one or [any other](../spec/conformance/README.md#a-runtime).

## Programs in Markdown

A block fenced as `floor` in a Markdown page is a program, and is checked like a file. Words after `floor` change that:

| Fence | What it means |
|---|---|
| ```` ```floor ```` | A program: it has to compile and its tests have to pass |
| ```` ```floor more ```` | More of the program above it, so that a page can build one up in steps |
| ```` ```floor error ```` | Must *not* compile. If it does, that is the error: the page claims something that is no longer so |
| ```` ```floor more error ```` | Must not compile when added to the program above. Blocks after it carry on without it |
| ```` ```floor sketch ```` | Not checked: a fragment, or a proposal that isn't in the language |

So a page can explain a program piece by piece, and be the program. This is one, in two blocks:

```floor
relation parent(who: String, child: String)
fact parent("Ada", "Ben")
fact parent("Ben", "Cy")
```

```floor more
rule ancestor(a, d) if parent(a, d)
rule ancestor(a, d) if parent(a, c), ancestor(c, d)

test "a grandparent is an ancestor" {
  expect ancestor("Ada", "Cy")
}
```

A block inside an HTML comment is checked too, but readers don't see it. Use that for what an example needs and a reader doesn't, such as the relations it is about, or a test that the page's claim holds:

````md
<!-- setup for the next block
```floor
relation edge(from: String, to: String)
```
-->

```floor more
rule linked(a, b) if edge(a, b)
rule linked(a, b) if edge(b, a)
```
````

Prefer `more` or a hidden block to `sketch`. A sketch can go wrong without anyone noticing.

A program in a page can start with [front matter](learn.md#front-matter) to choose its syntax. A page can't be imported, and a block can import only from files. A block in a list can be indented with it.

## In an editor

The language server gives an editor:

- errors, warnings, hints and failed tests as you type, and how each test went above it
- on hover, the definition, its comment, and the types and effects the checker worked out
- go to definition, also into imported files
- everywhere a name is used, in this file and the project's others, pages included
- rename, which changes a name in every file, and says why if it can't: the new name already means something there, say
- an outline, completion, and colours by what a name means

All of this works in `.floor` files and in the Floor blocks of Markdown pages.

Checking happens apart from the rest, so the editor stays quick during a slow check. A check that takes more than 5 seconds is stopped, and the file says so.

### VSCodium

```sh
npm install
npm run extension
codium --install-extension dist-vscodium/floor.vsix
```

You can also choose **Install from VSIX…** in the Extensions view. The extension works in VS Code as well, and has two settings:

- `floor.checkSeconds`: the time limit of a check.
- `floor.serverPath`: a server to use instead of the one in the extension. If you work on Floor itself, set it to `src/lsp/server.ts` in your checkout, as an absolute path. Then a change to the language needs only **Floor: Restart Language Server** from the command palette, not a new build. This needs Node 22.7 or newer.

### Other editors

Any editor with a language server client can use it. Have it run this for the languages `floor` and `markdown`, with the path to your checkout:

```sh
node --experimental-transform-types --no-warnings /path/to/floor-lang/src/lsp/server.ts --stdio
```

`{ "checkSeconds": 10 }` as initialization options changes the time limit. Colours come as semantic tokens, which the editor has to support: there is no separate grammar for each syntax.

## How it fits together

| Part | What it does |
|---|---|
| `src/tools/literate.ts` | Finds the programs in a file. Each keeps the line numbers of the file it is in, so nothing after this knows about Markdown |
| `src/tools/parse.ts` | Parses past errors. It relies on one thing about notation: a declaration starts at the left margin |
| `src/tools/symbols.ts` | Lists what a program defines and where each name is used, from the model |
| `src/tools/check.ts` | Compiles a program, runs its tests, and reports the problems with their places |
| `src/check.ts` | The command line |
| `src/lsp/document.ts`, `project.ts`, `server.ts` | An editor's questions about one file, those about all of them, and the protocol for both |
| `editors/vscodium/` | Starts the server. Nothing in it is about the language |

A new check belongs in the compiler (`src/lang/semantics/`), and every tool then reports it. A new syntax option needs nothing here unless it changes what counts as a word, which is in `src/lang/syntax/tokens.ts`.

## Not there yet

- A field read with a dot, `c.mood`, isn't counted as a use of the field, because which one it is depends on what `c` is. So a field that is read like that can't be renamed. Neither can a field of a record type.
- There is no formatter in the editor. `npm run floor -- file.floor --convert <syntax>` prints a program afresh.
- Every change checks the whole file again. That is fine at the size of the examples.
- The playground doesn't use any of this yet.
