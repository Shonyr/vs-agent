import * as vscode from 'vscode';

export const VIRTUAL_SCHEME = 'vs-agent-virtual';

export class VirtualContentProvider implements vscode.TextDocumentContentProvider {
  private readonly contents = new Map<string, string>();
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();

  public readonly onDidChange = this.emitter.event;

  public register(context: vscode.ExtensionContext): void {
    context.subscriptions.push(
      vscode.workspace.registerTextDocumentContentProvider(VIRTUAL_SCHEME, this),
      this.emitter
    );
  }

  public setContent(key: string, content: string): vscode.Uri {
    const cleanKey = key.replace(/^\/+/, '');
    const uri = vscode.Uri.parse(`${VIRTUAL_SCHEME}:/${encodeURI(cleanKey)}`);
    this.contents.set(uri.toString(), content);
    this.emitter.fire(uri);
    return uri;
  }

  public provideTextDocumentContent(uri: vscode.Uri): string {
    return this.contents.get(uri.toString()) ?? '';
  }
}
