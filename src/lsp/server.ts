// The Floor language server: the Language Server Protocol over tools/ and document.ts.
//
//   node --experimental-transform-types --no-warnings src/lsp/server.ts --stdio
//
// Any editor that speaks the protocol can start it. It takes `floor` files, and `markdown`
// files for the Floor blocks in them.
//
// Questions about names are answered here, from the text. Checking a program computes its
// facts and runs its tests, which can take long or never end, so a worker does that: if it
// takes too long it is stopped, and the editor is told instead of left waiting.

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMainThread, parentPort, Worker } from "node:worker_threads";
import {
  CodeLensRefreshRequest, CompletionItemKind, createConnection, DiagnosticSeverity, DocumentSymbol, LSPErrorCodes, ProposedFeatures, ResponseError, SemanticTokensBuilder,
  SymbolKind as Lsp, TextDocuments, TextDocumentSyncKind, type Diagnostic, type Range,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { Loc } from "../lang/index.ts";
import { checkFile, type FileReport } from "../tools/check.ts";
import { isMarkdown } from "../tools/literate.ts";
import type { OutlineItem, SymbolKind } from "../tools/symbols.ts";
import { FloorDocument, type Coloured, type Suggestion } from "./document.ts";
import { CannotRename, Project } from "./project.ts";

interface Job { id: number; text: string; path: string | undefined; markdown: boolean; /** Open files as they are in the editor, by path. */ open: Record<string, string> }
type Answer = { id: number; report: FileReport } | { id: number; crash: string };

const onDisk = (path: string): string | null => { try { return readFileSync(path, "utf8"); } catch { return null; } };

/** Enough for any project; a folder with more is probably not one. */
const MAX_FILES = 5000;

/** The Floor files and Markdown pages in some folders, leaving out what tools put there. */
function filesIn(folders: string[]): string[] {
  const out: string[] = [], left = [...folders];
  while (left.length && out.length < MAX_FILES) {
    const dir = left.pop()!;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      const path = `${dir.replace(/\/$/, "")}/${e.name}`;
      if (e.isDirectory()) left.push(path);
      else if (e.isFile() && (e.name.endsWith(".floor") || isMarkdown(e.name))) out.push(path);
    }
  }
  return out;
}

/** Checks one file at a time, and only the latest text of each. */
class Checker {
  private worker: Worker | null = null;
  private running: { uri: string; id: number; timer: NodeJS.Timeout } | null = null;
  private waiting = new Map<string, () => Omit<Job, "id"> | null>();
  private id = 0;

  constructor(private limit: () => number, private done: (uri: string, answer: Answer | "timeout") => void) {}

  /** `job` is asked for the text when its turn comes. */
  check(uri: string, job: () => Omit<Job, "id"> | null) { this.waiting.set(uri, job); this.next(); }
  forget(uri: string) { this.waiting.delete(uri); }

  private next() {
    if (this.running) return;
    const [first] = this.waiting;
    if (!first) return;
    const [uri, make] = first;
    this.waiting.delete(uri);
    const job = make();
    if (!job) { this.next(); return; }
    const id = ++this.id;
    this.running = { uri, id, timer: setTimeout(() => this.stop("timeout"), this.limit()) };
    this.start().postMessage({ id, ...job } satisfies Job);
  }

  private start(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(fileURLToPath(import.meta.url));
    this.worker = worker;
    worker.on("message", (a: Answer) => { if (this.running?.id === a.id) this.finish(a); });
    worker.on("error", (e) => { if (this.worker === worker) this.stop({ id: this.running?.id ?? 0, crash: e instanceof Error ? e.message : String(e) }); });
    return worker;
  }

  /** The worker is stuck or broken: the next file gets a new one. */
  private stop(answer: Answer | "timeout") {
    void this.worker?.terminate();
    this.worker = null;
    this.finish(answer);
  }

  private finish(answer: Answer | "timeout") {
    if (!this.running) return;
    const { uri, timer } = this.running;
    clearTimeout(timer);
    this.running = null;
    this.done(uri, answer);
    this.next();
  }
}

function serve() {
  const connection = createConnection(ProposedFeatures.all);
  const documents = new TextDocuments(TextDocument);
  const parsed = new Map<string, { version: number; doc: FloorDocument }>();
  /** The last report on each open file, and the version of the text it is about. */
  const reports = new Map<string, { version: number; report: FileReport }>();
  const pending = new Map<string, NodeJS.Timeout>();
  let limit = 5000, lensRefresh = false;
  let folders: string[] = [];

  const pathOf = (uri: string) => (uri.startsWith("file:") ? fileURLToPath(uri).replaceAll("\\", "/") : undefined);
  const markdown = (d: TextDocument) => d.languageId === "markdown" || isMarkdown(d.uri);
  const openTexts = () => Object.fromEntries(documents.all().flatMap((d) => { const p = pathOf(d.uri); return p === undefined ? [] : [[p, d.getText()]]; }));
  const read = (path: string) => { const open = openTexts(); return Object.hasOwn(open, path) ? open[path] : onDisk(path); };

  // The list of files is read again for each question, their texts from the editor or the disk.
  const project = new Project(() => new Set([...Object.keys(openTexts()), ...filesIn(folders)]), read);
  const uriOf = (path: string) => documents.all().find((d) => pathOf(d.uri) === path)?.uri ?? pathToFileURL(path).href;

  const documentOf = (uri: string): { text: TextDocument; doc: FloorDocument } | null => {
    const text = documents.get(uri);
    if (!text) return null;
    let got = parsed.get(uri);
    if (got?.version !== text.version) parsed.set(uri, (got = { version: text.version, doc: new FloorDocument(text.getText(), pathOf(uri), markdown(text)) }));
    return { text, doc: got.doc };
  };
  const factsOf = (uri: string) => reports.get(uri)?.report.sources.map((s) => s.facts) ?? [];
  const range = (text: TextDocument, loc: Loc): Range => ({ start: text.positionAt(loc.offset), end: text.positionAt(Math.max(loc.end, loc.offset)) });
  /** A range in a file that may not be open. */
  const rangeIn = (path: string, loc: Loc): Range => range(TextDocument.create("", "floor", 0, read(path) ?? ""), loc);

  // ---- checking ----
  const checker = new Checker(() => limit, (uri, answer) => {
    const text = documents.get(uri);
    if (!text) return;
    const start = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
    if (answer === "timeout" || "crash" in answer) {
      const message = answer === "timeout"
        ? `Checking this file took longer than ${limit / 1000} seconds, so it was stopped. Does it compute something for ever, or something very large?`
        : `Floor failed while checking this file, which is a bug in Floor: ${answer.crash}`;
      reports.delete(uri);
      void connection.sendDiagnostics({ uri, version: text.version, diagnostics: [{ severity: DiagnosticSeverity.Error, source: "floor", message, range: start }] });
      return;
    }
    const checked = checkedVersions.get(uri) ?? text.version;
    if (checked !== text.version) return; // typed in since: another check is on its way
    reports.set(uri, { version: checked, report: answer.report });
    void connection.sendDiagnostics({ uri, version: checked, diagnostics: answer.report.problems.map((p): Diagnostic => ({
      severity: p.severity === "error" ? DiagnosticSeverity.Error : p.severity === "warning" ? DiagnosticSeverity.Warning : p.severity === "hint" ? DiagnosticSeverity.Information : DiagnosticSeverity.Hint,
      source: "floor",
      message: p.message,
      range: range(text, p.loc),
      ...(p.elsewhere && read(p.elsewhere.path) !== null ? { relatedInformation: [{ message: "The problem is here", location: { uri: pathToFileURL(p.elsewhere.path).href, range: rangeIn(p.elsewhere.path, p.elsewhere.loc) } }] } : {}),
    })) });
    if (lensRefresh) void connection.sendRequest(CodeLensRefreshRequest.type).catch(() => {});
  });
  const checkedVersions = new Map<string, number>();
  const check = (uri: string, wait: number) => {
    clearTimeout(pending.get(uri));
    pending.set(uri, setTimeout(() => {
      pending.delete(uri);
      checker.check(uri, () => {
        const text = documents.get(uri);
        if (!text) return null;
        checkedVersions.set(uri, text.version);
        return { text: text.getText(), path: pathOf(uri), markdown: markdown(text), open: openTexts() };
      });
    }, wait));
  };

  documents.onDidChangeContent(({ document }) => {
    check(document.uri, reports.has(document.uri) ? 250 : 0);
    // what imports from it may be right or wrong now
    if (!markdown(document)) for (const d of documents.all()) if (d.uri !== document.uri && documentOf(d.uri)?.doc.imports) check(d.uri, 500);
  });
  documents.onDidClose(({ document: { uri } }) => {
    clearTimeout(pending.get(uri));
    for (const m of [pending, parsed, reports, checkedVersions]) m.delete(uri);
    checker.forget(uri);
    void connection.sendDiagnostics({ uri, diagnostics: [] });
  });

  // ---- the protocol ----
  connection.onInitialize(({ capabilities, initializationOptions, workspaceFolders, rootUri }) => {
    folders = (workspaceFolders?.map((f) => f.uri) ?? (rootUri ? [rootUri] : [])).flatMap((u) => pathOf(u) ?? []);
    const seconds = (initializationOptions as { checkSeconds?: unknown } | undefined)?.checkSeconds;
    if (typeof seconds === "number" && seconds > 0) limit = seconds * 1000;
    lensRefresh = !!capabilities.workspace?.codeLens?.refreshSupport;
    return {
      serverInfo: { name: "floor" },
      capabilities: {
        textDocumentSync: TextDocumentSyncKind.Incremental,
        hoverProvider: true,
        definitionProvider: true,
        referencesProvider: true,
        renameProvider: { prepareProvider: true },
        documentHighlightProvider: true,
        documentSymbolProvider: true,
        completionProvider: { triggerCharacters: ["@", "."] },
        codeLensProvider: {},
        semanticTokensProvider: { legend: { tokenTypes: TOKEN_TYPES, tokenModifiers: ["declaration", "defaultLibrary"] }, full: true },
      },
    };
  });

  connection.onHover(({ textDocument: { uri }, position }) => {
    const d = documentOf(uri);
    const h = d?.doc.hover(d.text.offsetAt(position), read, factsOf(uri));
    if (!d || !h) return null;
    return { contents: { kind: "markdown", value: [...(h.code ? ["```floor\n" + h.code + "\n```"] : []), ...h.text].join("\n\n") }, range: range(d.text, h.loc) };
  });

  connection.onDefinition(({ textDocument: { uri }, position }) => {
    const d = documentOf(uri);
    return d?.doc.definition(d.text.offsetAt(position), read).map(({ path, place }) =>
      path === undefined ? { uri, range: range(d.text, place.loc) } : { uri: pathToFileURL(path).href, range: rangeIn(path, place.loc) }) ?? null;
  });

  connection.onReferences(({ textDocument: { uri }, position, context }) => {
    const d = documentOf(uri);
    return d && project.references(d.doc, d.text.offsetAt(position), context.includeDeclaration)
      .map(({ path, loc }) => (path === undefined ? { uri, range: range(d.text, loc) } : { uri: uriOf(path), range: rangeIn(path, loc) }));
  });

  /** The reason a name can't be renamed goes to the reader, as the answer. */
  const renaming = <T>(f: () => T): T | ResponseError => {
    try { return f(); } catch (e) { if (e instanceof CannotRename) return new ResponseError(LSPErrorCodes.RequestFailed, e.message); throw e; }
  };
  connection.onPrepareRename(({ textDocument: { uri }, position }) => {
    const d = documentOf(uri);
    return d && renaming(() => range(d.text, project.renames(d.doc, d.text.offsetAt(position))));
  });
  connection.onRenameRequest(({ textDocument: { uri }, position, newName }) => {
    const d = documentOf(uri);
    return d && renaming(() => {
      const edits = project.rename(d.doc, d.text.offsetAt(position), newName);
      const word = newName.replace(/^@/, "");
      return { changes: Object.fromEntries(edits.map(({ path, places }) => {
        const text = path === undefined ? d.text : TextDocument.create("", "floor", 0, read(path) ?? "");
        return [path === undefined ? uri : uriOf(path), places.map((l) => ({ range: range(text, l), newText: word }))];
      })) };
    });
  });

  connection.onDocumentHighlight(({ textDocument: { uri }, position }) => {
    const d = documentOf(uri);
    return d?.doc.references(d.text.offsetAt(position)).map((l) => ({ range: range(d.text, l) })) ?? null;
  });

  connection.onDocumentSymbol(({ textDocument: { uri } }) => {
    const d = documentOf(uri);
    if (!d) return null;
    const item = (o: OutlineItem): DocumentSymbol => ({
      name: o.name || "(unnamed)", kind: OUTLINE[o.kind] ?? Lsp.Variable, range: range(d.text, o.whole), selectionRange: range(d.text, o.loc), children: o.children.map(item),
    });
    // a page's own outline is its headings
    return markdown(d.text) ? [] : d.doc.outline().map(item);
  });

  connection.onCompletion(({ textDocument: { uri }, position }) => {
    const d = documentOf(uri);
    return d?.doc.complete(d.text.offsetAt(position), factsOf(uri)).map((s) => ({ label: s.name, kind: COMPLETION[s.kind] ?? CompletionItemKind.Text, detail: s.detail, documentation: s.doc })) ?? null;
  });

  // how each test went, above it
  connection.onCodeLens(({ textDocument: { uri } }) => {
    const text = documents.get(uri), got = reports.get(uri);
    if (!text || got?.version !== text.version) return [];
    return got.report.tests.map((t) => ({ range: range(text, { ...t.loc, end: t.loc.offset }), command: { title: t.passed ? "✓ passed" : `✗ ${t.failed} of ${t.expects} failed`, command: "" } }));
  });

  connection.languages.semanticTokens.on(({ textDocument: { uri } }) => {
    const d = documentOf(uri);
    const out = new SemanticTokensBuilder();
    for (const c of d?.doc.colours() ?? []) {
      const type = TOKEN_TYPES.indexOf(COLOURS[c.kind] ?? "");
      if (type < 0) continue;
      // a token has to be on one line
      let offset = c.loc.offset;
      for (const line of d!.text.getText().slice(c.loc.offset, c.loc.end).split("\n")) {
        const at = d!.text.positionAt(offset), length = line.replace(/\r$/, "").length;
        if (length) out.push(at.line, at.character, length, type, (c.defines ? 1 : 0) | (c.library ? 2 : 0));
        offset += line.length + 1;
      }
    }
    return out.build();
  });

  documents.listen(connection);
  connection.listen();
}

// Floor's kinds of name as the protocol's standard ones, which every colour theme knows.
const COLOURS: Record<Coloured["kind"], string | null> = {
  keyword: "keyword", string: "string", number: "number", comment: "comment", operator: "operator", name: "property", type: "type", ref: "enumMember",
  function: "function", relation: "struct", constructor: "enumMember", interface: "interface", class: "class", actor: "enumMember",
  field: "property", message: "method", effect: "event", parameter: "parameter", variable: "variable", library: "namespace", file: null, scene: null, test: null,
};
const TOKEN_TYPES = [...new Set(Object.values(COLOURS).filter((x) => x !== null))];

const OUTLINE: Partial<Record<SymbolKind, Lsp>> = {
  function: Lsp.Function, relation: Lsp.Struct, type: Lsp.Enum, constructor: Lsp.EnumMember, interface: Lsp.Interface, class: Lsp.Class,
  actor: Lsp.Object, field: Lsp.Field, message: Lsp.Method, scene: Lsp.Event, test: Lsp.Boolean,
};
const COMPLETION: Partial<Record<Suggestion["kind"], CompletionItemKind>> = {
  function: CompletionItemKind.Function, relation: CompletionItemKind.Struct, type: CompletionItemKind.Enum, constructor: CompletionItemKind.EnumMember,
  interface: CompletionItemKind.Interface, class: CompletionItemKind.Class, actor: CompletionItemKind.Value, field: CompletionItemKind.Field,
  message: CompletionItemKind.Method, effect: CompletionItemKind.Event, variable: CompletionItemKind.Variable, parameter: CompletionItemKind.Variable, keyword: CompletionItemKind.Keyword,
};

// ---- this file is the server, and the worker it starts ----
if (isMainThread) serve();
else {
  parentPort!.on("message", ({ id, text, path, markdown, open }: Job) => {
    let answer: Answer;
    try { answer = { id, report: checkFile(text, path, { markdown, ...(path === undefined ? {} : { read: (p) => (Object.hasOwn(open, p) ? open[p] : onDisk(p)) }) }) }; }
    catch (e) { answer = { id, crash: e instanceof Error ? e.message : String(e) }; }
    parentPort!.postMessage(answer);
  });
}
