import * as crypto from 'crypto';
import * as vscode from 'vscode';
import type { Walkthrough } from './types.js';
import {
  buildWalkthroughReaderHtml,
  normalizeReaderFontScale,
  normalizeReaderLayoutMode,
  type ReaderFontScale,
  type ReaderLayoutMode,
  type ReaderPanePill,
  type ReaderStageMeta,
  type WalkthroughReaderHost,
} from './walkthroughReaderHtml.js';

export const WALKTHROUGH_READER_VIEW_ID = 'vsAgent.walkthroughReader';

export interface WalkthroughReaderState {
  walkthrough?: Walkthrough;
  stepIndex: number;
  isStale: boolean;
  activeCalloutIndex?: number;
  calloutStyles?: string[];
  stage?: ReaderStageMeta;
  panePills?: ReaderPanePill[];
  fontScale?: ReaderFontScale;
  layoutMode?: ReaderLayoutMode;
}

export interface WalkthroughReaderCallbacks {
  onNext: () => void;
  onPrevious: () => void;
  onGoToStep: (index: number) => void;
  onSetFontScale: (scale: ReaderFontScale) => void;
  onSetLayoutMode: (mode: ReaderLayoutMode) => void;
  onShowDiff: () => Promise<void> | void;
  onFocusStep: () => Promise<void> | void;
  onFocusCallout: (index: number) => Promise<void> | void;
  onDismissCallout: () => void;
  onNavigateCall: (target: string) => Promise<void> | void;
  onFocusPane: (paneId: string) => Promise<void> | void;
  onInspectVariable: (index: number) => Promise<void> | void;
  onCopyVariable: (index: number) => Promise<void> | void;
}

function createNonce(): string {
  return crypto.randomBytes(16).toString('base64url');
}

/** Renders the Reader HTML for any webview host (sidebar/panel view or editor tab). */
export function renderReaderHtml(
  state: WalkthroughReaderState,
  host: WalkthroughReaderHost = 'view'
): string {
  return buildWalkthroughReaderHtml({
    nonce: createNonce(),
    host,
    walkthrough: state.walkthrough,
    stepIndex: state.stepIndex,
    isStale: state.isStale,
    activeCalloutIndex: state.activeCalloutIndex,
    calloutStyles: state.calloutStyles,
    stage: state.stage,
    panePills: state.panePills,
    fontScale: state.fontScale,
    layoutMode: state.layoutMode,
  });
}

/** Validates a webview message and routes it to the matching Reader callback. */
export async function dispatchReaderMessage(
  raw: unknown,
  callbacks: WalkthroughReaderCallbacks
): Promise<void> {
  if (!raw || typeof raw !== 'object' || !('action' in raw)) {
    return;
  }
  const msg = raw as {
    action?: unknown;
    index?: unknown;
    target?: unknown;
    scale?: unknown;
    mode?: unknown;
  };

  switch (msg.action) {
    case 'next':
      callbacks.onNext();
      break;
    case 'prev':
      callbacks.onPrevious();
      break;
    case 'goToStep':
      if (typeof msg.index === 'number' && Number.isInteger(msg.index) && msg.index >= 0) {
        callbacks.onGoToStep(msg.index);
      }
      break;
    case 'setFontScale':
      if (typeof msg.scale === 'number') {
        callbacks.onSetFontScale(normalizeReaderFontScale(msg.scale));
      }
      break;
    case 'setLayoutMode':
      if (typeof msg.mode === 'string') {
        callbacks.onSetLayoutMode(normalizeReaderLayoutMode(msg.mode));
      }
      break;
    case 'showDiff':
      await callbacks.onShowDiff();
      break;
    case 'focusStep':
      await callbacks.onFocusStep();
      break;
    case 'focusCallout':
      if (typeof msg.index === 'number' && Number.isInteger(msg.index) && msg.index >= 0) {
        await callbacks.onFocusCallout(msg.index);
      }
      break;
    case 'dismissCallout':
      callbacks.onDismissCallout();
      break;
    case 'navigateCall':
      if (typeof msg.target === 'string' && msg.target.trim().length > 0) {
        await callbacks.onNavigateCall(msg.target);
      }
      break;
    case 'focusPane':
      if (typeof msg.target === 'string' && msg.target.trim().length > 0) {
        await callbacks.onFocusPane(msg.target);
      }
      break;
    case 'inspectVariable':
      if (typeof msg.index === 'number' && Number.isInteger(msg.index) && msg.index >= 0) {
        await callbacks.onInspectVariable(msg.index);
      }
      break;
    case 'copyVariable':
      if (typeof msg.index === 'number' && Number.isInteger(msg.index) && msg.index >= 0) {
        await callbacks.onCopyVariable(msg.index);
      }
      break;
    default:
      break;
  }
}

export class WalkthroughReaderViewProvider
  implements vscode.WebviewViewProvider, vscode.Disposable
{
  private view: vscode.WebviewView | undefined;
  private state: WalkthroughReaderState = {
    stepIndex: 0,
    isStale: false,
  };
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly callbacks: WalkthroughReaderCallbacks) {}

  public get isResolved(): boolean {
    return this.view !== undefined;
  }

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [],
    };

    const msgSub = webviewView.webview.onDidReceiveMessage((raw: unknown) => {
      void dispatchReaderMessage(raw, this.callbacks);
    });
    const disposeSub = webviewView.onDidDispose(() => {
      if (this.view === webviewView) {
        this.view = undefined;
      }
      msgSub.dispose();
      disposeSub.dispose();
    });

    this.render();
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

  /**
   * Brings the Walkthrough Reader view into view.
   * Returns true if VS Code's `.focus` command had to materialize the view (meaning focus moved).
   */
  public async reveal(preserveFocus = true): Promise<boolean> {
    if (this.view) {
      this.view.show(preserveFocus);
      return false;
    }
    try {
      await vscode.commands.executeCommand(`${WALKTHROUGH_READER_VIEW_ID}.focus`);
      return true;
    } catch {
      return false;
    }
  }

  private render(): void {
    if (!this.view) {
      return;
    }
    this.view.webview.html = renderReaderHtml(this.state, 'view');
  }

  public dispose(): void {
    this.view = undefined;
    this.disposables.forEach((d) => d.dispose());
  }
}
