# Floor for VSCodium

Checks [Floor](https://github.com/ajayclaugermany/floor-lang) programs as you type, in `.floor` files and in the `floor` blocks of Markdown pages, and runs their tests. It works the same in every Floor syntax.

- Errors, warnings and failed tests where they are, and above each `test` how it went.
- Hover, go to definition (across files), references, outline and completion.
- Colours by what a name means: a function, a relation, an actor, a local name.

To work on the language and the extension together, set `floor.serverPath` to `src/lsp/server.ts` in your checkout, and run **Floor: Restart Language Server** after a change.
