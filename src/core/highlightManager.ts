import * as vscode from 'vscode';
import { sanitizeCommentThreadLabel } from './textUtils.js';

export type HighlightStyle =
  | 'focus'
  | 'info'
  | 'added'
  | 'warning'
  | 'pane-0'
  | 'pane-1'
  | 'pane-2'
  | 'pane-3'
  | 'pane-0-passive'
  | 'pane-1-passive'
  | 'pane-2-passive'
  | 'pane-3-passive'
  | 'callout-focus'
  | 'callout-info'
  | 'callout-added'
  | 'callout-warning'
  | 'callout-contrast';
export type HighlightSource = 'editor' | 'walkthrough';

export interface HighlightEntry {
  id: string;
  uri: vscode.Uri;
  range: vscode.Range;
  style: HighlightStyle;
  source?: HighlightSource;
  hidden?: boolean;
  showCard?: boolean;
  label?: string;
  hoverMessage?: string;
}

export class HighlightManager implements vscode.Disposable {
  private readonly entries = new Map<string, HighlightEntry>();
  private readonly cardThreads = new Map<string, vscode.CommentThread>();
  private readonly commentController: vscode.CommentController;
  private readonly decorationTypes: Record<HighlightStyle, vscode.TextEditorDecorationType>;
  private readonly emitter = new vscode.EventEmitter<void>();
  private readonly disposables: vscode.Disposable[] = [];

  public readonly onDidChange = this.emitter.event;

  constructor() {
    this.commentController = vscode.comments.createCommentController(
      'vs-agent-highlights',
      'VS Agent Highlights'
    );
    this.decorationTypes = {
      focus: vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(88, 166, 255, 0.11)',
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
      'pane-0': vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(217, 155, 38, 0.10)',
        borderWidth: '0 0 0 3px',
        borderStyle: 'solid',
        borderColor: 'rgba(217, 155, 38, 0.92)',
        overviewRulerColor: 'rgba(217, 155, 38, 0.92)',
        overviewRulerLane: vscode.OverviewRulerLane.Center,
      }),
      'pane-1': vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(88, 166, 255, 0.10)',
        borderWidth: '0 0 0 3px',
        borderStyle: 'solid',
        borderColor: 'rgba(88, 166, 255, 0.92)',
        overviewRulerColor: 'rgba(88, 166, 255, 0.92)',
        overviewRulerLane: vscode.OverviewRulerLane.Center,
      }),
      'pane-2': vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(63, 185, 80, 0.10)',
        borderWidth: '0 0 0 3px',
        borderStyle: 'solid',
        borderColor: 'rgba(63, 185, 80, 0.92)',
        overviewRulerColor: 'rgba(63, 185, 80, 0.92)',
        overviewRulerLane: vscode.OverviewRulerLane.Center,
      }),
      'pane-3': vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(163, 113, 247, 0.10)',
        borderWidth: '0 0 0 3px',
        borderStyle: 'solid',
        borderColor: 'rgba(163, 113, 247, 0.92)',
        overviewRulerColor: 'rgba(163, 113, 247, 0.92)',
        overviewRulerLane: vscode.OverviewRulerLane.Center,
      }),
      'pane-0-passive': vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(217, 155, 38, 0.05)',
        borderWidth: '0 0 0 2px',
        borderStyle: 'dashed',
        borderColor: 'rgba(217, 155, 38, 0.45)',
        overviewRulerColor: 'rgba(217, 155, 38, 0.45)',
        overviewRulerLane: vscode.OverviewRulerLane.Center,
      }),
      'pane-1-passive': vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(88, 166, 255, 0.05)',
        borderWidth: '0 0 0 2px',
        borderStyle: 'dashed',
        borderColor: 'rgba(88, 166, 255, 0.45)',
        overviewRulerColor: 'rgba(88, 166, 255, 0.45)',
        overviewRulerLane: vscode.OverviewRulerLane.Center,
      }),
      'pane-2-passive': vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(63, 185, 80, 0.05)',
        borderWidth: '0 0 0 2px',
        borderStyle: 'dashed',
        borderColor: 'rgba(63, 185, 80, 0.45)',
        overviewRulerColor: 'rgba(63, 185, 80, 0.45)',
        overviewRulerLane: vscode.OverviewRulerLane.Center,
      }),
      'pane-3-passive': vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(163, 113, 247, 0.05)',
        borderWidth: '0 0 0 2px',
        borderStyle: 'dashed',
        borderColor: 'rgba(163, 113, 247, 0.45)',
        overviewRulerColor: 'rgba(163, 113, 247, 0.45)',
        overviewRulerLane: vscode.OverviewRulerLane.Center,
      }),
      'callout-focus': vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(56, 189, 248, 0.22)',
        borderWidth: '0 0 0 4px',
        borderStyle: 'solid',
        borderColor: 'rgba(56, 189, 248, 0.95)',
        overviewRulerColor: 'rgba(56, 189, 248, 0.95)',
        overviewRulerLane: vscode.OverviewRulerLane.Right,
      }),
      'callout-info': vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(168, 85, 247, 0.22)',
        borderWidth: '0 0 0 4px',
        borderStyle: 'solid',
        borderColor: 'rgba(168, 85, 247, 0.95)',
        overviewRulerColor: 'rgba(168, 85, 247, 0.95)',
        overviewRulerLane: vscode.OverviewRulerLane.Right,
      }),
      'callout-added': vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(34, 197, 94, 0.22)',
        borderWidth: '0 0 0 4px',
        borderStyle: 'solid',
        borderColor: 'rgba(34, 197, 94, 0.95)',
        overviewRulerColor: 'rgba(34, 197, 94, 0.95)',
        overviewRulerLane: vscode.OverviewRulerLane.Right,
      }),
      'callout-warning': vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(234, 179, 8, 0.22)',
        borderWidth: '0 0 0 4px',
        borderStyle: 'solid',
        borderColor: 'rgba(234, 179, 8, 0.95)',
        overviewRulerColor: 'rgba(234, 179, 8, 0.95)',
        overviewRulerLane: vscode.OverviewRulerLane.Right,
      }),
      'callout-contrast': vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: 'rgba(244, 63, 94, 0.22)',
        borderWidth: '0 0 0 4px',
        borderStyle: 'solid',
        borderColor: 'rgba(244, 63, 94, 0.95)',
        overviewRulerColor: 'rgba(244, 63, 94, 0.95)',
        overviewRulerLane: vscode.OverviewRulerLane.Right,
      }),
    };

    this.disposables.push(
      this.commentController,
      this.emitter,
      vscode.window.onDidChangeVisibleTextEditors(() => this.refreshAllEditors()),
      vscode.window.onDidChangeActiveTextEditor(() => this.refreshAllEditors())
    );
  }

  public setHighlight(entry: HighlightEntry): void {
    const stored: HighlightEntry = {
      ...entry,
      source: entry.source ?? 'editor',
      hidden: entry.hidden ?? false,
    };
    this.entries.set(entry.id, stored);
    this.disposeCardThread(entry.id);
    this.syncCardForEntry(stored);
    this.refreshAllEditors();
    this.emitter.fire();
  }

  public setHidden(id: string, hidden: boolean): boolean {
    const existing = this.entries.get(id);
    if (!existing) {
      return false;
    }
    if (Boolean(existing.hidden) === hidden) {
      return true;
    }
    const updated: HighlightEntry = { ...existing, hidden };
    this.entries.set(id, updated);
    this.syncCardForEntry(updated);
    this.refreshAllEditors();
    this.emitter.fire();
    return true;
  }

  public setAllHidden(source: HighlightSource, hidden: boolean): number {
    let changed = 0;
    for (const [id, entry] of Array.from(this.entries.entries())) {
      if ((entry.source ?? 'editor') === source && Boolean(entry.hidden) !== hidden) {
        const updated: HighlightEntry = { ...entry, hidden };
        this.entries.set(id, updated);
        this.syncCardForEntry(updated);
        changed++;
      }
    }
    if (changed > 0) {
      this.refreshAllEditors();
      this.emitter.fire();
    }
    return changed;
  }

  public removeHighlight(id: string): boolean {
    const deleted = this.entries.delete(id);
    if (deleted) {
      this.disposeCardThread(id);
      this.refreshAllEditors();
      this.emitter.fire();
    }
    return deleted;
  }

  public findIdByCardThread(thread: vscode.CommentThread): string | undefined {
    for (const [id, candidate] of this.cardThreads.entries()) {
      if (candidate === thread) {
        return id;
      }
    }
    return undefined;
  }

  public clearBySource(source: HighlightSource): number {
    let count = 0;
    for (const [id, entry] of Array.from(this.entries.entries())) {
      if ((entry.source ?? 'editor') === source) {
        this.entries.delete(id);
        this.disposeCardThread(id);
        count++;
      }
    }
    if (count > 0) {
      this.refreshAllEditors();
      this.emitter.fire();
    }
    return count;
  }

  public clearByPrefix(prefix: string): number {
    let count = 0;
    for (const id of Array.from(this.entries.keys())) {
      if (id.startsWith(prefix)) {
        this.entries.delete(id);
        this.disposeCardThread(id);
        count++;
      }
    }
    if (count > 0) {
      this.refreshAllEditors();
      this.emitter.fire();
    }
    return count;
  }

  public clearAll(): number {
    const count = this.entries.size;
    if (count > 0) {
      this.entries.clear();
      this.disposeAllCardThreads();
      this.refreshAllEditors();
      this.emitter.fire();
    }
    return count;
  }

  public getCount(source?: HighlightSource): number {
    if (!source) {
      return this.entries.size;
    }
    let count = 0;
    for (const entry of this.entries.values()) {
      if ((entry.source ?? 'editor') === source) {
        count++;
      }
    }
    return count;
  }

  public getVisibleCount(source?: HighlightSource): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      if ((!source || (entry.source ?? 'editor') === source) && !entry.hidden) {
        count++;
      }
    }
    return count;
  }

  public getById(id: string): HighlightEntry | undefined {
    return this.entries.get(id);
  }

  public list(source?: HighlightSource): HighlightEntry[] {
    if (!source) {
      return Array.from(this.entries.values());
    }
    return Array.from(this.entries.values()).filter(
      (entry) => (entry.source ?? 'editor') === source
    );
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
      'pane-0': [],
      'pane-1': [],
      'pane-2': [],
      'pane-3': [],
      'pane-0-passive': [],
      'pane-1-passive': [],
      'pane-2-passive': [],
      'pane-3-passive': [],
      'callout-focus': [],
      'callout-info': [],
      'callout-added': [],
      'callout-warning': [],
      'callout-contrast': [],
    };

    for (const entry of this.entries.values()) {
      if (entry.hidden || entry.uri.toString() !== targetUri) {
        continue;
      }

      const option: vscode.DecorationOptions = {
        range: entry.range,
      };

      if (entry.hoverMessage) {
        option.hoverMessage = new vscode.MarkdownString(entry.hoverMessage);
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

  private syncCardForEntry(entry: HighlightEntry): void {
    const shouldShow =
      (entry.source ?? 'editor') === 'editor' &&
      Boolean(entry.showCard) &&
      Boolean(entry.hoverMessage) &&
      !entry.hidden;

    if (!shouldShow) {
      this.disposeCardThread(entry.id);
      return;
    }

    if (this.cardThreads.has(entry.id)) {
      return;
    }

    const md = new vscode.MarkdownString(entry.hoverMessage);
    md.supportThemeIcons = true;

    const comment: vscode.Comment = {
      author: { name: `VS Agent · ${entry.style}` },
      body: md,
      mode: vscode.CommentMode.Preview,
    };

    const anchorLine = entry.range.end.line;
    const anchorRange = new vscode.Range(anchorLine, 0, anchorLine, 0);
    const thread = this.commentController.createCommentThread(entry.uri, anchorRange, [comment]);
    thread.label = sanitizeCommentThreadLabel(entry.label ?? entry.id);
    thread.canReply = false;
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    this.cardThreads.set(entry.id, thread);
  }

  private disposeCardThread(id: string): void {
    const existing = this.cardThreads.get(id);
    if (existing) {
      existing.dispose();
      this.cardThreads.delete(id);
    }
  }

  private disposeAllCardThreads(): void {
    for (const thread of this.cardThreads.values()) {
      thread.dispose();
    }
    this.cardThreads.clear();
  }

  public dispose(): void {
    this.entries.clear();
    this.disposeAllCardThreads();
    this.refreshAllEditors();
    Object.values(this.decorationTypes).forEach((d) => d.dispose());
    this.disposables.forEach((d) => d.dispose());
  }
}
