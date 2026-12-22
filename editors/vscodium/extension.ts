// The VSCodium (and VS Code) extension: it starts the Floor language server and connects
// it to the editor. Everything it knows about Floor is in the server (src/lsp/), so an
// editor of another kind needs only its own version of this file.

import { commands, workspace, type ExtensionContext } from "vscode";
import { LanguageClient, TransportKind, type ServerOptions } from "vscode-languageclient/node";

let client: LanguageClient | undefined;

function start(context: ExtensionContext): Promise<void> {
  const settings = workspace.getConfiguration("floor");
  const own = settings.get<string>("serverPath")?.trim();
  const server: ServerOptions = own
    ? { command: "node", args: [...(own.endsWith(".ts") ? ["--experimental-transform-types", "--no-warnings"] : []), own], transport: TransportKind.stdio }
    : { module: context.asAbsolutePath("server.mjs"), transport: TransportKind.ipc };
  client = new LanguageClient("floor", "Floor", server, {
    documentSelector: [{ language: "floor" }, { language: "markdown" }],
    initializationOptions: { checkSeconds: settings.get<number>("checkSeconds") },
  });
  return client.start();
}

export async function activate(context: ExtensionContext) {
  const restart = async () => { await client?.stop().catch(() => {}); await start(context); };
  context.subscriptions.push(
    commands.registerCommand("floor.restart", restart),
    workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("floor")) void restart(); }),
  );
  await start(context);
}

export function deactivate() { return client?.stop(); }
