import * as crypto from 'crypto';
import * as vscode from 'vscode';
import type { Walkthrough } from './types.js';
import {
  buildWalkthroughReaderHtml,
  type ReaderPanePill,
  type ReaderStageMeta,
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
}

export interface WalkthroughReaderCallbacks {
  onNext: () => void;
  onPrevious: () => void;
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
      void this.handleMessage(raw);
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
    this.view.webview.html = buildWalkthroughReaderHtml({
      nonce: createNonce(),
      walkthrough: this.state.walkthrough,
      stepIndex: this.state.stepIndex,
      isStale: this.state.isStale,
      activeCalloutIndex: this.state.activeCalloutIndex,
      calloutStyles: this.state.calloutStyles,
      stage: this.state.stage,
      panePills: this.state.panePills,
    });
  }

  private async handleMessage(raw: unknown): Promise<void> {
    if (!raw || typeof raw !== 'object' || !('action' in raw)) {
      return;
    }
    const msg = raw as {
      action?: unknown;
      index?: unknown;
      target?: unknown;
    };

    switch (msg.action) {
      case 'next':
        this.callbacks.onNext();
        break;
      case 'prev':
        this.callbacks.onPrevious();
        break;
      case 'showDiff':
        await this.callbacks.onShowDiff();
        break;
      case 'focusStep':
        await this.callbacks.onFocusStep();
        break;
      case 'focusCallout':
        if (typeof msg.index === 'number' && Number.isInteger(msg.index) && msg.index >= 0) {
          await this.callbacks.onFocusCallout(msg.index);
        }
        break;
      case 'dismissCallout':
        this.callbacks.onDismissCallout();
        break;
      case 'navigateCall':
        if (typeof msg.target === 'string' && msg.target.trim().length > 0) {
          await this.callbacks.onNavigateCall(msg.target);
        }
        break;
      case 'focusPane':
        if (typeof msg.target === 'string' && msg.target.trim().length > 0) {
          await this.callbacks.onFocusPane(msg.target);
        }
        break;
      case 'inspectVariable':
        if (typeof msg.index === 'number' && Number.isInteger(msg.index) && msg.index >= 0) {
          await this.callbacks.onInspectVariable(msg.index);
        }
        break;
      case 'copyVariable':
        if (typeof msg.index === 'number' && Number.isInteger(msg.index) && msg.index >= 0) {
          await this.callbacks.onCopyVariable(msg.index);
        }
        break;
      default:
        break;
    }
  }

  public dispose(): void {
    this.view = undefined;
    this.disposables.forEach((d) => d.dispose());
  }
}
