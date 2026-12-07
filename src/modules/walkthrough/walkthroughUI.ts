import * as vscode from 'vscode';
import * as path from 'path';
import {
  readFileAtGitRef,
  resolveWorkspacePath,
  toLineRange,
  toWorkspaceRelativePath,
} from '../../core/workspaceUtils.js';
import { VirtualContentProvider } from '../../core/virtualContent.js';
import { HighlightManager } from '../editor/highlightManager.js';
import type { VariableTrace, WalkthroughStep } from './types.js';
import {
  WalkthroughStore,
  type WalkthroughHistorySummary,
  type WalkthroughStateSnapshot,
} from './walkthroughStore.js';

const WALKTHROUGH_HIGHLIGHT_ID = 'walkthrough:active-step';

function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) {
    return 'just now';
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m ago`;
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) {
    return 'yesterday';
  }
  return `${diffDays}d ago`;
}

export class HistoryTreeItem extends vscode.TreeItem {
  public readonly walkthroughId: string;

  constructor(summary: WalkthroughHistorySummary) {
    const { entry, active, staleFiles } = summary;
    const wt = entry.walkthrough;
    super(wt.title, vscode.TreeItemCollapsibleState.None);
    this.walkthroughId = wt.id;
    this.contextValue = 'walkthroughHistoryItem';

    const stepWord = wt.steps.length === 1 ? 'step' : 'steps';
    const staleTag = staleFiles.length > 0 ? ' · stale' : '';
    this.description = `${wt.steps.length} ${stepWord} · ${formatRelativeTime(entry.lastOpenedAt)}${staleTag}`;

    if (staleFiles.length > 0) {
      this.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.yellow'));
    } else if (active) {
      this.iconPath = new vscode.ThemeIcon('debug-stackframe', new vscode.ThemeColor('charts.blue'));
    } else {
      this.iconPath = new vscode.ThemeIcon('history');
    }

    const md = new vscode.MarkdownString();
    md.supportThemeIcons = true;
    md.appendMarkdown(`**${wt.title}**${active ? ' *(active)*' : ''}\n\n`);
    if (wt.scenario) {
      md.appendMarkdown(`**Scenario:** ${wt.scenario}\n\n`);
    }
    if (wt.description) {
      md.appendMarkdown(`${wt.description}\n\n`);
    }
    if (staleFiles.length > 0) {
      md.appendMarkdown(
        `$(warning) **Stale:** ${staleFiles.length} file(s) modified since creation:\n`
      );
      for (const f of staleFiles) {
        md.appendMarkdown(`- \`${f}\`\n`);
      }
    }
    this.tooltip = md;

    this.command = {
      command: 'vsAgent.walkthrough.openFromHistory',
      title: 'Open Walkthrough',
      arguments: [wt.id],
    };
  }
}

export class WalkthroughHistoryProvider implements vscode.TreeDataProvider<HistoryTreeItem> {
  private readonly emitter = new vscode.EventEmitter<void>();
  public readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly store: WalkthroughStore) {
    store.onDidChange(() => this.emitter.fire());
  }

  public refresh(): void {
    this.emitter.fire();
  }

  public getTreeItem(element: HistoryTreeItem): vscode.TreeItem {
    return element;
  }

  public getChildren(): HistoryTreeItem[] {
    return this.store.listHistory().map((summary) => new HistoryTreeItem(summary));
  }
}

class StepTreeItem extends vscode.TreeItem {
  constructor(
    public readonly step: WalkthroughStep,
    public readonly index: number,
    public readonly isCurrent: boolean,
    public readonly isStale: boolean
  ) {
    super(`${index + 1}. ${step.title}`, vscode.TreeItemCollapsibleState.None);
    this.description = `${path.basename(step.filePath)}:${step.startLine}`;
    const staleNotice = isStale
      ? '\n\n$(warning) *File modified since walkthrough creation*'
      : '';
    const md = new vscode.MarkdownString(
      `**${step.title}**\n\n\`${step.filePath}:${step.startLine}\`${staleNotice}\n\n${step.explanation}`
    );
    md.supportThemeIcons = true;
    this.tooltip = md;

    if (isStale) {
      this.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.yellow'));
    } else {
      this.iconPath = new vscode.ThemeIcon(
        isCurrent ? 'debug-stackframe' : 'circle-outline',
        isCurrent ? new vscode.ThemeColor('charts.blue') : undefined
      );
    }
    this.command = {
      command: 'vsAgent.walkthrough.goToStep',
      title: 'Go to Step',
      arguments: [index],
    };
  }
}

class VariableTreeItem extends vscode.TreeItem {
  constructor(variable: VariableTrace) {
    const valuePreview = variable.previousValue
      ? `${variable.previousValue} → ${variable.value}`
      : variable.value;
    super(`${variable.name} = ${valuePreview}`, vscode.TreeItemCollapsibleState.None);
    this.description = variable.line ? `L${variable.line}` : undefined;
    this.iconPath = new vscode.ThemeIcon('symbol-variable');
    const md = new vscode.MarkdownString();
    md.appendMarkdown(`**\`${variable.name}\`**\n\n`);
    if (variable.previousValue) {
      md.appendMarkdown(`- **Before:** \`${variable.previousValue}\`\n`);
      md.appendMarkdown(`- **After:** \`${variable.value}\`\n`);
    } else {
      md.appendMarkdown(`- **Value:** \`${variable.value}\`\n`);
    }
    if (variable.note) {
      md.appendMarkdown(`\n${variable.note}`);
    }
    this.tooltip = md;
  }
}

export class WalkthroughStepsProvider implements vscode.TreeDataProvider<StepTreeItem> {
  private readonly emitter = new vscode.EventEmitter<void>();
  public readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly store: WalkthroughStore) {
    store.onDidChange(() => this.emitter.fire());
  }

  public getTreeItem(element: StepTreeItem): vscode.TreeItem {
    return element;
  }

  public getChildren(): StepTreeItem[] {
    const snap = this.store.getSnapshot();
    if (!snap.walkthrough) {
      return [];
    }
    return snap.walkthrough.steps.map(
      (step, idx) =>
        new StepTreeItem(
          step,
          idx,
          idx === snap.currentStepIndex,
          this.store.isStepFileStale(step)
        )
    );
  }
}

export class WalkthroughVariablesProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly emitter = new vscode.EventEmitter<void>();
  public readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly store: WalkthroughStore) {
    store.onDidChange(() => this.emitter.fire());
  }

  public getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  public getChildren(): vscode.TreeItem[] {
    const snap = this.store.getSnapshot();
    if (!snap.walkthrough || !snap.currentStep) {
      return [];
    }
    const items: vscode.TreeItem[] = [];
    if (snap.walkthrough.scenario) {
      const header = new vscode.TreeItem(
        `Scenario: ${snap.walkthrough.scenario}`,
        vscode.TreeItemCollapsibleState.None
      );
      header.iconPath = new vscode.ThemeIcon('beaker');
      items.push(header);
    }
    for (const v of snap.currentStep.variables ?? []) {
      items.push(new VariableTreeItem(v));
    }
    return items;
  }
}

export class WalkthroughUI implements vscode.Disposable {
  private readonly commentController: vscode.CommentController;
  private activeThread: vscode.CommentThread | undefined;
  private readonly inlineVarDecoration: vscode.TextEditorDecorationType;
  private readonly statusBarItem: vscode.StatusBarItem;
  private readonly disposables: vscode.Disposable[] = [];
  private activeStepUri: vscode.Uri | undefined;
  private renderSeq = 0;

  constructor(
    private readonly store: WalkthroughStore,
    private readonly highlights: HighlightManager,
    private readonly virtualContent: VirtualContentProvider
  ) {
    this.commentController = vscode.comments.createCommentController(
      'vs-agent-walkthrough',
      'VS Agent Walkthrough'
    );

    this.inlineVarDecoration = vscode.window.createTextEditorDecorationType({
      after: {
        color: new vscode.ThemeColor('editorInlayHint.foreground'),
        backgroundColor: new vscode.ThemeColor('editorInlayHint.background'),
        margin: '0 0 0 1.5em',
        fontStyle: 'italic',
      },
    });

    this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90);
    this.statusBarItem.command = 'vsAgent.walkthrough.next';

    const hoverProvider = vscode.languages.registerHoverProvider({ scheme: 'file' }, {
      provideHover: (document, position) => this.provideVariableHover(document, position),
    });

    this.disposables.push(
      this.commentController,
      this.inlineVarDecoration,
      this.statusBarItem,
      hoverProvider,
      vscode.window.onDidChangeVisibleTextEditors(() => {
        this.applyInlineVariableDecorations(this.store.getSnapshot());
      }),
      this.store.onDidChange((snap) => {
        void this.renderSnapshot(snap);
      })
    );
  }

  public async renderSnapshot(snap: WalkthroughStateSnapshot): Promise<void> {
    const seq = ++this.renderSeq;

    if (!snap.walkthrough || !snap.currentStep) {
      this.clearVisuals();
      return;
    }

    const step = snap.currentStep;
    const total = snap.walkthrough.steps.length;
    const stepNumber = snap.currentStepIndex + 1;

    try {
      const uri = resolveWorkspacePath(step.filePath);
      const doc = await vscode.workspace.openTextDocument(uri);
      if (seq !== this.renderSeq) {
        return;
      }

      this.activeStepUri = uri;
      const range = toLineRange(doc, step.startLine, step.endLine);

      if (snap.shouldReveal) {
        const editor = await vscode.window.showTextDocument(doc, {
          preview: false,
          preserveFocus: false,
        });
        if (seq !== this.renderSeq) {
          return;
        }
        editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
      }

      this.highlights.setHighlight({
        id: WALKTHROUGH_HIGHLIGHT_ID,
        uri,
        range,
        style: 'focus',
        label: `[${stepNumber}/${total}] ${step.title}`,
      });

      this.renderCommentThread(uri, range, snap);
      this.applyInlineVariableDecorations(snap);

      this.statusBarItem.text = `$(compass) ${snap.walkthrough.title} (${stepNumber}/${total}) →`;
      this.statusBarItem.tooltip = `${step.title}\nClick or press Alt+Shift+Right for next step, Alt+Shift+Left for previous.`;
      this.statusBarItem.show();
    } catch (err) {
      if (seq !== this.renderSeq) {
        return;
      }
      void vscode.window.showErrorMessage(
        `VS Agent: Could not open step "${step.title}" (${step.filePath}): ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  public async openCurrentStepDiff(): Promise<void> {
    const snap = this.store.getSnapshot();
    if (!snap.walkthrough || !snap.currentStep) {
      void vscode.window.showInformationMessage('VS Agent: No active walkthrough step.');
      return;
    }

    const step = snap.currentStep;
    const diffSpec = step.diff;
    if (!diffSpec) {
      void vscode.window.showInformationMessage('VS Agent: This step has no associated changes.');
      return;
    }

    const rightUri = resolveWorkspacePath(step.filePath);
    const relPath = toWorkspaceRelativePath(rightUri);
    let leftText = '';
    let refLabel: string;

    if (diffSpec.beforeContent !== undefined) {
      leftText = diffSpec.beforeContent;
      refLabel = 'before';
    } else {
      const requestedRef = diffSpec.gitRef ?? 'HEAD';
      const gitResult = await readFileAtGitRef(rightUri, requestedRef);
      if (gitResult.kind === 'error') {
        void vscode.window.showErrorMessage(
          `VS Agent: Cannot open diff for ${relPath}: ${gitResult.message}`
        );
        return;
      }
      if (gitResult.kind === 'new-file') {
        leftText = '';
        refLabel = 'new file';
      } else {
        leftText = gitResult.content;
        refLabel = requestedRef;
      }
    }

    const ext = path.extname(rightUri.fsPath);
    const leftUri = this.virtualContent.setContent(
      `walkthrough-diff/${snap.walkthrough.id}/step-${snap.currentStepIndex + 1}/${relPath}${
        ext ? '' : '.txt'
      }`,
      leftText
    );

    if (this.activeThread) {
      this.activeThread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
    }

    const title = `[Step ${snap.currentStepIndex + 1}] ${path.basename(rightUri.fsPath)} (${refLabel} ↔ current)`;
    await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, title);

    if (vscode.window.activeTextEditor) {
      const doc = vscode.window.activeTextEditor.document;
      const range = toLineRange(doc, step.startLine, step.endLine);
      vscode.window.activeTextEditor.revealRange(range, vscode.TextEditorRevealType.InCenter);
    }
  }

  private renderCommentThread(
    uri: vscode.Uri,
    range: vscode.Range,
    snap: WalkthroughStateSnapshot
  ): void {
    if (this.activeThread) {
      this.activeThread.dispose();
      this.activeThread = undefined;
    }

    const wt = snap.walkthrough!;
    const step = snap.currentStep!;
    const stepNumber = snap.currentStepIndex + 1;
    const total = wt.steps.length;

    const md = new vscode.MarkdownString();
    md.supportThemeIcons = true;

    md.appendMarkdown(`### ${step.title}\n\n`);
    md.appendMarkdown(`${step.explanation}\n`);

    if (step.calls && step.calls.length > 0) {
      md.appendMarkdown(`\n**Flow / Calls:** ${step.calls.map((c) => `\`${c}\``).join(' → ')}\n`);
    }

    if (step.variables && step.variables.length > 0) {
      const scenarioTag = wt.scenario ? ` (${wt.scenario})` : '';
      md.appendMarkdown(`\n**Live Example Data${scenarioTag}:**\n`);
      for (const v of step.variables) {
        const val = v.previousValue
          ? `\`${v.previousValue}\` → \`${v.value}\``
          : `\`${v.value}\``;
        const notePart = v.note ? ` — ${v.note}` : '';
        md.appendMarkdown(`- \`${v.name}\`: ${val}${notePart}\n`);
      }
    }

    if (step.diff?.summary) {
      md.appendMarkdown(`\n**Change summary:** ${step.diff.summary}\n`);
    }

    const comment: vscode.Comment = {
      author: { name: `VS Agent · Step ${stepNumber}/${total}` },
      body: md,
      mode: vscode.CommentMode.Preview,
    };

    const anchorLine = range.end.line;
    const anchorRange = new vscode.Range(anchorLine, 0, anchorLine, 0);
    const thread = this.commentController.createCommentThread(uri, anchorRange, [comment]);
    thread.label = `${wt.title} · Step ${stepNumber} of ${total}`;
    thread.canReply = false;
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    this.activeThread = thread;
  }

  private applyInlineVariableDecorations(snap: WalkthroughStateSnapshot): void {
    for (const editor of vscode.window.visibleTextEditors) {
      if (
        !snap.inlineValuesEnabled ||
        !snap.walkthrough ||
        !snap.currentStep ||
        !this.activeStepUri ||
        editor.document.uri.toString() !== this.activeStepUri.toString()
      ) {
        editor.setDecorations(this.inlineVarDecoration, []);
        continue;
      }

      const step = snap.currentStep;
      const vars = step.variables ?? [];
      if (vars.length === 0) {
        editor.setDecorations(this.inlineVarDecoration, []);
        continue;
      }

      const byLine = new Map<number, string[]>();
      const startIdx = Math.max(0, step.startLine - 1);
      const endIdx = Math.min(
        editor.document.lineCount - 1,
        Math.max(startIdx, (step.endLine ?? step.startLine) - 1)
      );

      for (const v of vars) {
        let targetLine: number | undefined;
        if (v.line !== undefined) {
          targetLine = Math.min(Math.max(0, v.line - 1), editor.document.lineCount - 1);
        } else {
          const wordRegex = new RegExp(`\\b${escapeRegExp(v.name)}\\b`);
          for (let lineNum = startIdx; lineNum <= endIdx; lineNum++) {
            if (wordRegex.test(editor.document.lineAt(lineNum).text)) {
              targetLine = lineNum;
              break;
            }
          }
          if (targetLine === undefined) {
            targetLine = startIdx;
          }
        }

        const formatted = v.previousValue
          ? `${v.name}: ${v.previousValue} → ${v.value}`
          : `${v.name} = ${v.value}`;
        const list = byLine.get(targetLine) ?? [];
        list.push(formatted);
        byLine.set(targetLine, list);
      }

      const decorations: vscode.DecorationOptions[] = [];
      for (const [lineNum, texts] of byLine.entries()) {
        const lineEnd = editor.document.lineAt(lineNum).text.length;
        decorations.push({
          range: new vscode.Range(lineNum, lineEnd, lineNum, lineEnd),
          renderOptions: {
            after: {
              contentText: `  ${texts.join('  |  ')}  `,
            },
          },
        });
      }

      editor.setDecorations(this.inlineVarDecoration, decorations);
    }
  }

  private provideVariableHover(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.Hover | undefined {
    const snap = this.store.getSnapshot();
    if (!snap.walkthrough || !snap.currentStep || !this.activeStepUri) {
      return undefined;
    }
    if (document.uri.toString() !== this.activeStepUri.toString()) {
      return undefined;
    }
    const vars = snap.currentStep.variables;
    if (!vars || vars.length === 0) {
      return undefined;
    }

    const wordRange = document.getWordRangeAtPosition(position, /[A-Za-z0-9_$.]+/);
    if (!wordRange) {
      return undefined;
    }
    const hoveredWord = document.getText(wordRange);
    const match = vars.find((v) => v.name === hoveredWord);
    if (!match) {
      return undefined;
    }

    const md = new vscode.MarkdownString();
    md.supportThemeIcons = true;
    const scenarioLabel = snap.walkthrough.scenario
      ? ` · *${snap.walkthrough.scenario}*`
      : '';
    md.appendMarkdown(`$(beaker) **VS Agent Live Example**${scenarioLabel}\n\n`);
    if (match.previousValue) {
      md.appendMarkdown(`\`${match.name}\`: \`${match.previousValue}\` → \`${match.value}\`\n`);
    } else {
      md.appendMarkdown(`\`${match.name}\` = \`${match.value}\`\n`);
    }
    if (match.note) {
      md.appendMarkdown(`\n${match.note}`);
    }

    return new vscode.Hover(md, wordRange);
  }

  private clearVisuals(): void {
    if (this.activeThread) {
      this.activeThread.dispose();
      this.activeThread = undefined;
    }
    this.activeStepUri = undefined;
    this.highlights.removeHighlight(WALKTHROUGH_HIGHLIGHT_ID);
    for (const editor of vscode.window.visibleTextEditors) {
      editor.setDecorations(this.inlineVarDecoration, []);
    }
    this.statusBarItem.hide();
  }

  public dispose(): void {
    this.clearVisuals();
    this.disposables.forEach((d) => d.dispose());
  }
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
