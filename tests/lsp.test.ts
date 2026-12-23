import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CodeLensRequest, CompletionRequest, createMessageConnection, DefinitionRequest, DidChangeTextDocumentNotification, DidCloseTextDocumentNotification, DidOpenTextDocumentNotification,
  DocumentSymbolRequest, ExitNotification, HoverRequest, InitializedNotification, InitializeRequest, PrepareRenameRequest, PublishDiagnosticsNotification, ReferencesRequest, RenameRequest, SemanticTokensRequest, ShutdownRequest,
  StreamMessageReader, StreamMessageWriter,
  type CompletionItem, type Diagnostic, type Hover, type Location, type MessageConnection, type PublishDiagnosticsParams,
} from "vscode-languageserver/node";

// The language server as an editor uses it: a process, spoken to over its standard input
// and output. What the answers should say is in tools.test.ts; this is about the protocol.

const root = new URL("..", import.meta.url);
const uri = (path: string) => new URL(path, root).href;

let server: ChildProcess;
let connection: MessageConnection;
const published: PublishDiagnosticsParams[] = [];
let arrived = () => {};

/** The next report on a file for which `ok` holds, counting those that have come already. */
async function diagnostics(of: string, ok: (d: Diagnostic[]) => boolean = () => true): Promise<Diagnostic[]> {
  for (;;) {
    const i = published.findIndex((p) => p.uri === of && ok(p.diagnostics));
    if (i >= 0) return published.splice(0, i + 1).pop()!.diagnostics;
    await new Promise<void>((r) => { arrived = r; });
  }
}
let version = 1;
const open = (of: string, text: string, languageId = "floor") => connection.sendNotification(DidOpenTextDocumentNotification.type, { textDocument: { uri: of, languageId, version: 1, text } });
const change = (of: string, text: string) => connection.sendNotification(DidChangeTextDocumentNotification.type, { textDocument: { uri: of, version: ++version }, contentChanges: [{ text }] });
/** The position of `what` in a text, `into` characters in. */
const at = (text: string, what: string, into = 0) => {
  const before = text.slice(0, text.indexOf(what) + into).split("\n");
  return { line: before.length - 1, character: before[before.length - 1].length };
};

beforeAll(async () => {
  server = spawn(process.execPath, ["--experimental-transform-types", "--no-warnings", fileURLToPath(new URL("src/lsp/server.ts", root)), "--stdio"], { stdio: ["pipe", "pipe", "inherit"] });
  connection = createMessageConnection(new StreamMessageReader(server.stdout!), new StreamMessageWriter(server.stdin!));
  connection.onNotification(PublishDiagnosticsNotification.type, (p) => { published.push(p); arrived(); });
  connection.listen();
  const { capabilities } = await connection.sendRequest(InitializeRequest.type, { processId: process.pid, rootUri: new URL("examples/14-imports", root).href, capabilities: {}, initializationOptions: { checkSeconds: 1.5 } });
  expect(capabilities.hoverProvider).toBe(true);
  await connection.sendNotification(InitializedNotification.type, {});
});
afterAll(async () => {
  await connection.sendRequest(ShutdownRequest.type);
  await connection.sendNotification(ExitNotification.type);
  connection.dispose();
});

describe("the language server", () => {
  it("reports errors as a file is typed, and takes them back", async () => {
    const file = "untitled:one.floor";
    await open(file, 'fact likes("Ana", "tea")\nrule happy(p) if likes(p)\n');
    const [e] = await diagnostics(file);
    expect(e.message).toContain("'likes'");
    expect(e.range.start.line).toBe(1);
    await change(file, 'fact likes("Ana", "tea")\nrule happy(p) if likes(p, _)\n');
    expect(await diagnostics(file)).toEqual([]);
  });

  it("runs the tests in a file and says above each how it went", async () => {
    const file = "untitled:tests.floor";
    await open(file, 'fact n(1)\ntest "good" { expect n(1) }\ntest "bad" { expect n(1); expect n(2) }\n');
    const [e] = await diagnostics(file);
    expect(e.message).toMatch(/^Test failed: expect n\(2\)/);
    expect(e.range.start).toEqual({ line: 2, character: 26 });
    const lenses = await connection.sendRequest(CodeLensRequest.type, { textDocument: { uri: file } });
    expect(lenses?.map((l) => [l.range.start.line, l.command?.title])).toEqual([[1, "✓ passed"], [2, "✗ 1 of 2 failed"]]);
  });

  it("stops a program that computes for ever, and goes on to check others", async () => {
    const slow = "untitled:slow.floor", fine = "untitled:fine.floor";
    await open(slow, "fn f(n) is if n < 2 then n else f(n - 1) + f(n - 2)\nfact big(f(60))\n");
    await open(fine, "fact a(1)\nrule b(x) if c(x)\n");
    expect((await diagnostics(slow))[0].message).toContain("took longer than 1.5 seconds");
    expect((await diagnostics(fine))[0].message).toContain("Unknown relation 'c'");
    // names still work in it
    const hover = await connection.sendRequest(HoverRequest.type, { textDocument: { uri: slow }, position: { line: 1, character: 10 } }) as Hover;
    expect(JSON.stringify(hover.contents)).toContain("fn f(n) is");
  });

  it("follows a name to the file it is imported from, and sees that file as it is in the editor", async () => {
    const main = uri("examples/14-imports/main.floor"), dice = uri("examples/14-imports/dice.floor");
    const text = readFileSync(new URL(main), "utf8"), diceText = readFileSync(new URL(dice), "utf8");
    await open(main, text);
    expect((await diagnostics(main)).filter((d) => d.severity === 1)).toEqual([]);
    const item = /from "dice\.floor" use (\w+)/.exec(text)!;
    const [target] = await connection.sendRequest(DefinitionRequest.type, { textDocument: { uri: main }, position: at(text, item[0], item[0].length - 1) }) as Location[];
    expect(target.uri).toBe(dice);
    expect(diceText.split("\n")[target.range.start.line]).toContain(item[1]);
    // break the other file without saving it: the error is on the import, and says where it comes from
    await open(dice, `${diceText}\nfn broken( is\n`);
    const [e] = await diagnostics(main, (d) => d.some((x) => x.severity === 1));
    expect(e.range.start.line).toBe(at(text, item[0]).line);
    expect(e.relatedInformation?.[0].location.uri).toBe(dice);
    await connection.sendNotification(DidCloseTextDocumentNotification.type, { textDocument: { uri: dice } });
  });

  it("finds and renames a name in files that aren't open", async () => {
    const dice = uri("examples/14-imports/dice.floor"), diceText = readFileSync(new URL(dice), "utf8");
    await open(dice, diceText);
    const on = { textDocument: { uri: dice }, position: at(diceText, "points(", 1) };
    const refs = await connection.sendRequest(ReferencesRequest.type, { ...on, context: { includeDeclaration: false } });
    expect([...new Set(refs?.map((r) => r.uri.split("/").pop()))].sort()).toEqual(["main.floor", "players.floor"]);
    expect(await connection.sendRequest(PrepareRenameRequest.type, on)).toMatchObject({ start: at(diceText, "points("), end: at(diceText, "points(", 6) });
    const edit = await connection.sendRequest(RenameRequest.type, { ...on, newName: "value_of" });
    expect(Object.entries(edit!.changes!).map(([u, e]) => [u.split("/").pop(), e.length, e[0].newText]).sort()).toEqual([["dice.floor", 1, "value_of"], ["main.floor", 1, "value_of"], ["players.floor", 3, "value_of"]]);
    await expect(connection.sendRequest(RenameRequest.type, { ...on, newName: "throw" })).rejects.toThrow("'throw' already means something");
    await connection.sendNotification(DidCloseTextDocumentNotification.type, { textDocument: { uri: dice } });
  });

  it("answers about names, and colours them, in a Markdown page and in another syntax", async () => {
    const page = "untitled:page.md";
    const text = "# Tea\n\n```floor\n---\nsyntax: python\n---\n# Who drinks it.\nfact likes(\"Ana\", \"tea\")\n```\n\nThen:\n\n```floor more\nrule happy(p) if likes(p, _)\n```\n";
    await open(page, text, "markdown");
    expect(await diagnostics(page)).toEqual([]);
    const doc = { textDocument: { uri: page } }, position = at(text, "likes(p", 2);
    const hover = await connection.sendRequest(HoverRequest.type, { ...doc, position }) as Hover;
    expect(hover.contents).toEqual({ kind: "markdown", value: '```floor\nfact likes("Ana", "tea")\n```\n\nWho drinks it.\n\n`likes(c1: String, c2: String)`' });
    const refs = await connection.sendRequest(ReferencesRequest.type, { ...doc, position, context: { includeDeclaration: true } });
    expect(refs?.map((r) => r.range.start.line)).toEqual([7, 13]);
    const items = await connection.sendRequest(CompletionRequest.type, { ...doc, position }) as CompletionItem[];
    expect(items.map((i) => i.label)).toEqual(expect.arrayContaining(["likes", "happy", "p", "len", "closure"]));
    const colours = await connection.sendRequest(SemanticTokensRequest.type, doc);
    expect(colours!.data.length).toBeGreaterThan(5 * 10);
    expect(await connection.sendRequest(DocumentSymbolRequest.type, doc)).toEqual([]);
  });
});
