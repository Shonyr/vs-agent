import * as vscode from 'vscode';
import type { ReaderFontScale, ReaderLayoutMode } from './walkthroughReaderHtml.js';
import {
  dispatchReaderMessage,
  renderReaderHtml,
  type WalkthroughReaderCallbacks,
  type WalkthroughReaderState,
} from './walkthroughReaderView.js';

export const WALKTHROUGH_READER_PANEL_TYPE = 'vsAgent.walkthroughReaderEditor';

const PANEL_TITLE = 'Walkthrough Reader';

/**
 * Walkthrough Reader hosted as an editor tab (`WebviewPanel`).
 * Unlike the panel/sidebar view, an editor tab can be dragged into a floating window
 * (e.g. a secondary monitor) via VS Code's "Move into New Window".
 */
export class WalkthroughReaderEditorPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private panelSubs: vscode.Disposable[] = [];
  private closingProgrammatically = false;
  private state: WalkthroughReaderState = { stepIndex: 0, isStale: false };

  constructor(
    private readonly callbacks: WalkthroughReaderCallbacks,
    /** Called when the user closes the tab (not when the extension closes it). */
    private readonly onUserClosed: () => void
  ) {}

  public get isOpen(): boolean {
    return this.panel !== undefined;
  }

  /** Editor column of the tab, or undefined when it is not open. */
  public get viewColumn(): vscode.ViewColumn | undefined {
    return this.panel?.viewColumn;
  }

  /**
   * Opens the tab (or brings it to front in its own group when hidden).
   * New tabs open in a fresh group to the right of all existing groups so they never
   * cover code; from there the user can move them to another window.
   */
  public open(preserveFocus = true): void {
    if (this.panel) {
      if (!this.panel.visible) {
        this.panel.reveal(this.panel.viewColumn, preserveFocus);
      }
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      WALKTHROUGH_READER_PANEL_TYPE,
      PANEL_TITLE,
      { viewColumn: nextFreeColumn(), preserveFocus },
      { enableScripts: true, localResourceRoots: [] }
    );
    this.attach(panel);
  }

  /** Adopts a tab restored by VS Code after a window reload. */
  public restore(panel: vscode.WebviewPanel): void {
    if (this.panel && this.panel !== panel) {
      // Keep a single Reader tab: drop the restored duplicate.
      panel.dispose();
      return;
    }
    panel.webview.options = { enableScripts: true, localResourceRoots: [] };
    this.attach(panel);
  }

  public update(state: WalkthroughReaderState): void {
    this.state = state;
    this.render();
  }

  /** Persists a new fontScale in cached state without rebuilding the DOM (webview already updated live). */
  public syncFontScale(fontScale: ReaderFontScale): void {
    this.state = { ...this.state, fontScale };
  }

  /** Persists a new layoutMode in cached state without rebuilding the DOM (webview already updated live). */
  public syncLayoutMode(layoutMode: ReaderLayoutMode): void {
    this.state = { ...this.state, layoutMode };
  }

  public close(): void {
    if (!this.panel) {
      return;
    }
    this.closingProgrammatically = true;
    try {
      this.panel.dispose();
    } finally {
      this.closingProgrammatically = false;
    }
  }

  private attach(panel: vscode.WebviewPanel): void {
    this.panel = panel;
    panel.title = PANEL_TITLE;
    this.panelSubs = [
      panel.webview.onDidReceiveMessage((raw: unknown) => {
        void dispatchReaderMessage(raw, this.callbacks);
      }),
      panel.onDidDispose(() => {
        if (this.panel !== panel) {
          return;
        }
        this.panel = undefined;
        this.panelSubs.forEach((d) => d.dispose());
        this.panelSubs = [];
        if (!this.closingProgrammatically) {
          this.onUserClosed();
        }
      }),
    ];
    this.render();
  }

  private render(): void {
    if (!this.panel) {
      return;
    }
    this.panel.webview.html = renderReaderHtml(this.state, 'editor');
  }

  public dispose(): void {
    // Leave the tab to VS Code on shutdown so it can be restored (serializer) next session.
    this.panelSubs.forEach((d) => d.dispose());
    this.panelSubs = [];
    this.panel = undefined;
  }
}

function nextFreeColumn(): vscode.ViewColumn {
  let max = 0;
  for (const group of vscode.window.tabGroups.all) {
    max = Math.max(max, group.viewColumn);
  }
  // ViewColumn only names columns 1–9; past that, fall back to "beside the active group".
  return max < 9 ? ((max + 1) as vscode.ViewColumn) : vscode.ViewColumn.Beside;
}
