import * as vscode from 'vscode';

export type HighlightStyle = 'focus' | 'info' | 'added' | 'warning';

export interface HighlightEntry {
  id: string;
  uri: vscode.Uri;
  range: vscode.Range;
  style: HighlightStyle;
  label?: string;
  hoverMessage?: string;
}

export class HighlightManager implements vscode.Disposable {
  private readonly entries = new Map<string, HighlightEntry>();
  private readonly decorationTypes: Record<HighlightStyle, vscode.TextEditorDecorationType>;
  private readonly disposables: vscode.Disposable[] = [];

  constructor() {
    this.decorationTypes = {
      focus: vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(88, 166, 255, 0.16)',
        borderWidth: '0 0 0 3px',
        borderStyle: 'solid',
        borderColor: 'rgba(88, 166, 255, 0.9)',
        overviewRulerColor: 'rgba(88, 166, 255, 0.9)',
        overviewRulerLane: vscode.OverviewRulerLane.Center,
      }),
      info: vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(163, 113, 247, 0.14)',
        borderWidth: '0 0 0 3px',
        borderStyle: 'solid',
        borderColor: 'rgba(163, 113, 247, 0.85)',
        overviewRulerColor: 'rgba(163, 113, 247, 0.85)',
        overviewRulerLane: vscode.OverviewRulerLane.Center,
      }),
      added: vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(46, 160, 67, 0.16)',
        borderWidth: '0 0 0 3px',
        borderStyle: 'solid',
        borderColor: 'rgba(46, 160, 67, 0.9)',
        overviewRulerColor: 'rgba(46, 160, 67, 0.9)',
        overviewRulerLane: vscode.OverviewRulerLane.Center,
      }),
      warning: vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(210, 153, 34, 0.16)',
        borderWidth: '0 0 0 3px',
        borderStyle: 'solid',
        borderColor: 'rgba(210, 153, 34, 0.9)',
        overviewRulerColor: 'rgba(210, 153, 34, 0.9)',
        overviewRulerLane: vscode.OverviewRulerLane.Center,
      }),
    };

    this.disposables.push(
      vscode.window.onDidChangeVisibleTextEditors(() => this.refreshAllEditors()),
      vscode.window.onDidChangeActiveTextEditor(() => this.refreshAllEditors())
    );
  }

  public setHighlight(entry: HighlightEntry): void {
    this.entries.set(entry.id, entry);
    this.refreshAllEditors();
  }

  public removeHighlight(id: string): boolean {
    const deleted = this.entries.delete(id);
    if (deleted) {
      this.refreshAllEditors();
    }
    return deleted;
  }

  public clearByPrefix(prefix: string): number {
    let count = 0;
    for (const id of Array.from(this.entries.keys())) {
      if (id.startsWith(prefix)) {
        this.entries.delete(id);
        count++;
      }
    }
    if (count > 0) {
      this.refreshAllEditors();
    }
    return count;
  }

  public clearAll(): number {
    const count = this.entries.size;
    this.entries.clear();
    this.refreshAllEditors();
    return count;
  }

  public refreshAllEditors(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      this.applyToEditor(editor);
    }
  }

  private applyToEditor(editor: vscode.TextEditor): void {
    const targetUri = editor.document.uri.toString();
    const byStyle: Record<HighlightStyle, vscode.DecorationOptions[]> = {
      focus: [],
      info: [],
      added: [],
      warning: [],
    };

    for (const entry of this.entries.values()) {
      if (entry.uri.toString() !== targetUri) {
        continue;
      }

      const option: vscode.DecorationOptions = {
        range: entry.range,
      };

      if (entry.hoverMessage) {
        const md = new vscode.MarkdownString(entry.hoverMessage);
        md.isTrusted = true;
        option.hoverMessage = md;
      }

      if (entry.label) {
        option.renderOptions = {
          after: {
            contentText: `   ◀ ${entry.label}`,
            color: new vscode.ThemeColor('editorCodeLens.foreground'),
            fontStyle: 'italic',
          },
        };
      }

      byStyle[entry.style].push(option);
    }

    (Object.keys(this.decorationTypes) as HighlightStyle[]).forEach((style) => {
      editor.setDecorations(this.decorationTypes[style], byStyle[style]);
    });
  }

  public dispose(): void {
    this.clearAll();
    Object.values(this.decorationTypes).forEach((d) => d.dispose());
    this.disposables.forEach((d) => d.dispose());
  }
}
