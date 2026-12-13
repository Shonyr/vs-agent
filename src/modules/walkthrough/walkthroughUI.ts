import * as vscode from 'vscode';
import * as path from 'path';
import { DiffService } from '../../core/diffService.js';
import { HighlightManager, type HighlightStyle } from '../../core/highlightManager.js';
import { sanitizeCommentThreadLabel } from '../../core/textUtils.js';
import {
  getDocumentFlatSymbols,
  resolveWorkspacePath,
  toLineRange,
} from '../../core/workspaceUtils.js';
import type { VariableTrace, WalkthroughStage, WalkthroughStep } from './types.js';
import {
  buildCalloutCardMarkdown,
  buildStepCardMarkdown,
  detectVirtualExtension,
  TRUSTED_WALKTHROUGH_COMMANDS,
} from './walkthroughCard.js';
import {
  findSymbolRange,
  resolveCalloutHighlightStyle,
  resolveMultiPaneViewState,
  resolveStageContext,
  type MultiPaneViewState,
} from './walkthroughHelpers.js';
import type { WalkthroughCardDisplay } from './walkthroughReaderHtml.js';
import { WalkthroughReaderViewProvider } from './walkthroughReaderView.js';
import {
  WalkthroughStore,
  type WalkthroughHistorySummary,
  type WalkthroughStateSnapshot,
} from './walkthroughStore.js';

const WALKTHROUGH_HIGHLIGHT_ID = 'walkthrough:active-step';
const CALLOUT_HIGHLIGHT_PREFIX = 'walkthrough:callout:';
const PASSIVE_PANE_HIGHLIGHT_PREFIX = 'walkthrough:pane:';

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
    this.contextValue = active ? 'walkthroughHistoryItemActive' : 'walkthroughHistoryItem';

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

class StageTreeItem extends vscode.TreeItem {
  constructor(
    public readonly stage: WalkthroughStage,
    public readonly stageNumber: number,
    public readonly stepIndices: number[],
    public readonly hasCurrentStep: boolean
  ) {
    super(
      `${stageNumber}. ${stage.title}`,
      vscode.TreeItemCollapsibleState.Expanded
    );
    const stepWord = stepIndices.length === 1 ? 'step' : 'steps';
    this.description = `${stepIndices.length} ${stepWord}`;
    this.iconPath = new vscode.ThemeIcon(
      hasCurrentStep ? 'layers-active' : 'layers',
      hasCurrentStep ? new vscode.ThemeColor('charts.blue') : undefined
    );
    const md = new vscode.MarkdownString();
    md.appendMarkdown(`**Stage ${stageNumber}: ${stage.title}**`);
    if (stage.summary) {
      md.appendMarkdown(`\n\n${stage.summary}`);
    }
    this.tooltip = md;
  }
}

class StepTreeItem extends vscode.TreeItem {
  constructor(
    public readonly step: WalkthroughStep,
    public readonly index: number,
    public readonly isCurrent: boolean,
    public readonly isStale: boolean,
    paneLabel?: string
  ) {
    super(`${index + 1}. ${step.title}`, vscode.TreeItemCollapsibleState.None);
    const loc = `${path.basename(step.filePath)}:${step.startLine}`;
    this.description = paneLabel ? `[${paneLabel}] ${loc}` : loc;
    const staleNotice = isStale
      ? '\n\n$(warning) *File modified since walkthrough creation*'
      : '';
    const paneNotice = paneLabel ? ` · **${paneLabel}**` : '';
    const md = new vscode.MarkdownString(
      `**${step.title}**${paneNotice}\n\n\`${step.filePath}:${step.startLine}\`${staleNotice}\n\n${step.explanation}`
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
  constructor(variable: VariableTrace, index: number) {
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
    this.command = {
      command: 'vsAgent.walkthrough.inspectVariable',
      title: 'Inspect Variable',
      arguments: [index],
    };
  }
}

export class WalkthroughStepsProvider
  implements vscode.TreeDataProvider<StageTreeItem | StepTreeItem>
{
  private readonly emitter = new vscode.EventEmitter<void>();
  public readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly store: WalkthroughStore) {
    store.onDidChange(() => this.emitter.fire());
  }

  public getTreeItem(element: StageTreeItem | StepTreeItem): vscode.TreeItem {
    return element;
  }

  public getChildren(element?: StageTreeItem | StepTreeItem): (StageTreeItem | StepTreeItem)[] {
    const snap = this.store.getSnapshot();
    const wt = snap.walkthrough;
    if (!wt) {
      return [];
    }

    const paneLabelById = new Map<string, string>();
    for (const p of wt.panes ?? []) {
      paneLabelById.set(p.id, p.label);
    }

    const makeStepItem = (idx: number): StepTreeItem => {
      const step = wt.steps[idx];
      const paneLabel = step.pane ? paneLabelById.get(step.pane) : undefined;
      return new StepTreeItem(
        step,
        idx,
        idx === snap.currentStepIndex,
        this.store.isStepStale(idx),
        paneLabel
      );
    };

    if (element instanceof StageTreeItem) {
      return element.stepIndices.map(makeStepItem);
    }
    if (element instanceof StepTreeItem) {
      return [];
    }

    if (!wt.stages || wt.stages.length === 0) {
      return wt.steps.map((_, idx) => makeStepItem(idx));
    }

    const items: (StageTreeItem | StepTreeItem)[] = [];
    const grouped = new Map<string, number[]>();
    for (const s of wt.stages) {
      grouped.set(s.id, []);
    }
    const unstaged: number[] = [];

    wt.steps.forEach((step, idx) => {
      if (step.stageId && grouped.has(step.stageId)) {
        grouped.get(step.stageId)!.push(idx);
      } else {
        unstaged.push(idx);
      }
    });

    wt.stages.forEach((stage, stageIdx) => {
      const indices = grouped.get(stage.id) ?? [];
      if (indices.length > 0) {
        items.push(
          new StageTreeItem(
            stage,
            stageIdx + 1,
            indices,
            indices.includes(snap.currentStepIndex)
          )
        );
      }
    });

    for (const idx of unstaged) {
      items.push(makeStepItem(idx));
    }

    return items;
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
    const vars = snap.currentStep.variables ?? [];
    for (let i = 0; i < vars.length; i++) {
      items.push(new VariableTreeItem(vars[i], i));
    }
    return items;
  }
}

export class WalkthroughUI implements vscode.Disposable {
  private readonly commentController: vscode.CommentController;
  private readonly calloutCommentController: vscode.CommentController;
  private readonly readerView: WalkthroughReaderViewProvider;
  private activeThread: vscode.CommentThread | undefined;
  private activeCalloutThread: vscode.CommentThread | undefined;
  private readonly inlineVarDecoration: vscode.TextEditorDecorationType;
  private readonly statusBarItem: vscode.StatusBarItem;
  private readonly disposables: vscode.Disposable[] = [];
  private activeStepUri: vscode.Uri | undefined;
  private activeStepRange: vscode.Range | undefined;
  private activeStepStyle: HighlightStyle = 'focus';
  private activeViewColumn: vscode.ViewColumn | undefined;
  private activeCalloutIndex: number | undefined;
  private lastStepKey: string | undefined;
  private lastMultiPaneState: MultiPaneViewState | undefined;
  private readonly manualSlotOverrides = new Map<number, string>();
  private cardDisplay: WalkthroughCardDisplay;
  private maxVisiblePanes: number;
  private renderSeq = 0;

  constructor(
    private readonly store: WalkthroughStore,
    private readonly highlights: HighlightManager,
    private readonly diffService: DiffService
  ) {
    this.cardDisplay = this.readCardDisplaySetting();
    this.maxVisiblePanes = this.readMaxVisiblePanesSetting();
    void this.syncCardDisplayContext();

    this.commentController = vscode.comments.createCommentController(
      'vs-agent-walkthrough',
      'VS Agent Walkthrough'
    );
    this.calloutCommentController = vscode.comments.createCommentController(
      'vs-agent-walkthrough-callout',
      'VS Agent Callout'
    );

    this.readerView = new WalkthroughReaderViewProvider({
      onNext: () => {
        this.store.nextStep();
      },
      onPrevious: () => {
        this.store.previousStep();
      },
      onShowDiff: () => this.openCurrentStepDiff(),
      onFocusStep: () => this.focusStepCard(),
      onFocusCallout: (index) => this.focusCallout(index),
      onDismissCallout: () => this.dismissCalloutCard(),
      onNavigateCall: (target) => this.navigateToCall(target),
      onFocusPane: (paneId) => this.focusPane(paneId),
      onInspectVariable: (index) => this.inspectVariable(index),
      onCopyVariable: (index) => this.copyVariable(index),
    });

    this.inlineVarDecoration = vscode.window.createTextEditorDecorationType({
      after: {
        color: new vscode.ThemeColor('editorInlayHint.foreground'),
        backgroundColor: new vscode.ThemeColor('editorInlayHint.background'),
        margin: '0 0 0 1.5em',
        fontStyle: 'italic',
      },
    });

    this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90);
    this.statusBarItem.command = 'vsAgent.walkthroughSteps.focus';

    const hoverProvider = vscode.languages.registerHoverProvider({ scheme: 'file' }, {
      provideHover: (document, position) => this.provideVariableHover(document, position),
    });

    this.disposables.push(
      this.commentController,
      this.calloutCommentController,
      this.readerView,
      this.inlineVarDecoration,
      this.statusBarItem,
      hoverProvider,
      vscode.window.onDidChangeVisibleTextEditors(() => {
        this.applyInlineVariableDecorations(this.store.getSnapshot());
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('vsAgent.walkthrough.cardDisplay')) {
          const next = this.readCardDisplaySetting();
          if (next !== this.cardDisplay) {
            this.cardDisplay = next;
            void (async () => {
              await this.syncCardDisplayContext();
              const snap = this.store.getSnapshot(next !== 'inline');
              if (snap.walkthrough) {
                await this.renderSnapshot(snap);
              }
            })();
          }
        }
        if (e.affectsConfiguration('vsAgent.walkthrough.maxVisiblePanes')) {
          const nextMax = this.readMaxVisiblePanesSetting();
          if (nextMax !== this.maxVisiblePanes) {
            this.maxVisiblePanes = nextMax;
            this.manualSlotOverrides.clear();
            const snap = this.store.getSnapshot(true);
            if (snap.walkthrough) {
              void this.renderSnapshot(snap);
            }
          }
        }
      }),
      this.store.onDidChange((snap) => {
        void this.renderSnapshot(snap);
      })
    );
  }

  public getReaderViewProvider(): WalkthroughReaderViewProvider {
    return this.readerView;
  }

  public async setCardDisplay(mode: 'inline' | 'panel'): Promise<void> {
    this.cardDisplay = mode;
    await this.syncCardDisplayContext();

    const config = vscode.workspace.getConfiguration('vsAgent');
    const inspected = config.inspect<string>('walkthrough.cardDisplay');
    const target =
      inspected?.workspaceValue !== undefined
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global;
    try {
      await config.update('walkthrough.cardDisplay', mode, target);
    } catch {
      // Ignore configuration write failures; keep runtime mode active
    }

    const snap = this.store.getSnapshot(mode === 'panel');
    if (snap.walkthrough) {
      await this.renderSnapshot(snap);
      if (mode === 'inline') {
        await this.focusStepCard();
      }
    } else {
      this.syncReaderView(snap);
    }
  }

  private readCardDisplaySetting(): WalkthroughCardDisplay {
    const raw = vscode.workspace
      .getConfiguration('vsAgent')
      .get<string>('walkthrough.cardDisplay', 'inline');
    if (raw === 'panel' || raw === 'both' || raw === 'inline') {
      return raw;
    }
    return 'inline';
  }

  private readMaxVisiblePanesSetting(): number {
    const raw = vscode.workspace
      .getConfiguration('vsAgent')
      .get<number>('walkthrough.maxVisiblePanes', 2);
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      return 2;
    }
    return Math.min(6, Math.max(1, Math.floor(raw)));
  }

  private async syncCardDisplayContext(): Promise<void> {
    await vscode.commands.executeCommand(
      'setContext',
      'vsAgent.walkthrough.cardDisplay',
      this.cardDisplay
    );
  }

  private syncReaderView(snap: WalkthroughStateSnapshot): void {
    const stageCtx = resolveStageContext(snap.walkthrough, snap.currentStepIndex);
    const multiPane =
      snap.walkthrough
        ? resolveMultiPaneViewState(
            snap.walkthrough,
            snap.currentStepIndex,
            this.maxVisiblePanes,
            this.manualSlotOverrides
          )
        : undefined;
    const calloutStyles = (snap.currentStep?.callouts ?? []).map((c) =>
      resolveCalloutHighlightStyle(c.style, this.activeStepStyle)
    );
    this.readerView.update({
      walkthrough: snap.walkthrough,
      stepIndex: snap.currentStepIndex,
      isStale: snap.walkthrough ? this.store.isStepStale(snap.currentStepIndex) : false,
      activeCalloutIndex: this.activeCalloutIndex,
      calloutStyles: calloutStyles.length > 0 ? calloutStyles : undefined,
      stage: stageCtx
        ? {
            title: stageCtx.stage.title,
            summary: stageCtx.stage.summary,
            stageNumber: stageCtx.stageNumber,
            totalStages: stageCtx.totalStages,
            isFirstStepOfStage: stageCtx.isFirstStepOfStage,
          }
        : undefined,
      panePills: multiPane?.enabled ? multiPane.panePills : undefined,
    });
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

      const stepKey = `${snap.walkthrough.id}:${snap.currentStepIndex}`;
      if (stepKey !== this.lastStepKey) {
        this.lastStepKey = stepKey;
        this.activeCalloutIndex = undefined;
        this.manualSlotOverrides.clear();
      }

      this.activeStepUri = uri;
      const range = toLineRange(doc, step.startLine, step.endLine);
      this.activeStepRange = range;

      const multiPane = resolveMultiPaneViewState(
        snap.walkthrough,
        snap.currentStepIndex,
        this.maxVisiblePanes,
        this.manualSlotOverrides
      );
      this.lastMultiPaneState = multiPane;

      this.dismissCalloutCardInternal();
      this.highlights.clearByPrefix(CALLOUT_HIGHLIGHT_PREFIX);
      this.highlights.clearByPrefix(PASSIVE_PANE_HIGHLIGHT_PREFIX);

      const revealRangeTop = (editor: vscode.TextEditor, targetRange: vscode.Range): void => {
        const revealEndLine =
          targetRange.end.line - targetRange.start.line > 20
            ? Math.min(targetRange.end.line, targetRange.start.line + 12)
            : targetRange.end.line;
        editor.revealRange(
          new vscode.Range(targetRange.start.line, 0, revealEndLine, 0),
          vscode.TextEditorRevealType.InCenter
        );
      };

      let activeStepStyle: HighlightStyle = 'focus';

      if (multiPane.enabled) {
        this.activeViewColumn = (multiPane.activeSlot + 1) as vscode.ViewColumn;

        // Open slots in ascending slot order (0, 1, 2...) so VS Code creates columns predictably
        for (const slotStep of multiPane.slotSteps) {
          const targetCol = (slotStep.slot + 1) as vscode.ViewColumn;
          if (slotStep.isActive) {
            if (snap.shouldReveal) {
              const editor = await vscode.window.showTextDocument(doc, {
                viewColumn: targetCol,
                preview: false,
                preserveFocus: false,
              });
              if (seq !== this.renderSeq) {
                return;
              }
              revealRangeTop(editor, range);
            }
            activeStepStyle = `pane-${slotStep.colorIndex}` as HighlightStyle;
            this.highlights.setHighlight({
              id: WALKTHROUGH_HIGHLIGHT_ID,
              uri,
              range,
              style: activeStepStyle,
              source: 'walkthrough',
              label: `[${slotStep.label} · ${stepNumber}/${total}] ${step.title}`,
            });
          } else {
            const companionStep = snap.walkthrough.steps[slotStep.stepIndex];
            if (!companionStep) {
              continue;
            }
            try {
              const compUri = resolveWorkspacePath(companionStep.filePath);
              const compDoc = await vscode.workspace.openTextDocument(compUri);
              if (seq !== this.renderSeq) {
                return;
              }
              const compRange = toLineRange(
                compDoc,
                companionStep.startLine,
                companionStep.endLine
              );
              if (snap.shouldReveal) {
                const compEditor = await vscode.window.showTextDocument(compDoc, {
                  viewColumn: targetCol,
                  preview: false,
                  preserveFocus: true,
                });
                if (seq !== this.renderSeq) {
                  return;
                }
                revealRangeTop(compEditor, compRange);
              }
              const passiveStyle = `pane-${slotStep.colorIndex}-passive` as HighlightStyle;
              this.highlights.setHighlight({
                id: `${PASSIVE_PANE_HIGHLIGHT_PREFIX}${slotStep.slot}`,
                uri: compUri,
                range: compRange,
                style: passiveStyle,
                source: 'walkthrough',
                label: `${slotStep.label} · Step ${slotStep.stepIndex + 1}/${total}`,
              });
            } catch {
              // Ignore companion file errors so active step still renders cleanly
            }
          }
        }

        // Ensure keyboard focus ends on the active slot if another slot opened after it
        if (
          snap.shouldReveal &&
          multiPane.slotSteps.length > 0 &&
          !multiPane.slotSteps[multiPane.slotSteps.length - 1].isActive
        ) {
          await vscode.window.showTextDocument(doc, {
            viewColumn: this.activeViewColumn,
            preview: false,
            preserveFocus: false,
          });
          if (seq !== this.renderSeq) {
            return;
          }
        }
      } else {
        this.activeViewColumn = undefined;
        if (snap.shouldReveal) {
          const editor = await vscode.window.showTextDocument(doc, {
            preview: false,
            preserveFocus: false,
          });
          if (seq !== this.renderSeq) {
            return;
          }
          revealRangeTop(editor, range);
        }

        this.highlights.setHighlight({
          id: WALKTHROUGH_HIGHLIGHT_ID,
          uri,
          range,
          style: 'focus',
          source: 'walkthrough',
          label: `[${stepNumber}/${total}] ${step.title}`,
        });
      }

      this.activeStepStyle = activeStepStyle;
      const callouts = step.callouts ?? [];
      for (let i = 0; i < callouts.length; i++) {
        const callout = callouts[i];
        const calloutRange = toLineRange(doc, callout.startLine, callout.endLine);
        this.highlights.setHighlight({
          id: `${CALLOUT_HIGHLIGHT_PREFIX}${i}`,
          uri,
          range: calloutRange,
          style: resolveCalloutHighlightStyle(callout.style, activeStepStyle),
          source: 'walkthrough',
          label: callout.label,
          hoverMessage: callout.note
            ? `**${callout.label}**\n\n${callout.note}`
            : callout.label,
        });
      }

      if (this.cardDisplay === 'inline' || this.cardDisplay === 'both') {
        this.renderCommentThread(uri, range, snap);
      } else if (this.activeThread) {
        this.activeThread.dispose();
        this.activeThread = undefined;
      }

      this.syncReaderView(snap);
      if ((this.cardDisplay === 'panel' || this.cardDisplay === 'both') && snap.shouldReveal) {
        const movedFocus = await this.readerView.reveal(true);
        if (movedFocus && seq === this.renderSeq) {
          await vscode.window.showTextDocument(doc, {
            ...(this.activeViewColumn ? { viewColumn: this.activeViewColumn } : {}),
            preview: false,
            preserveFocus: false,
          });
        }
      }

      this.applyInlineVariableDecorations(snap);

      this.statusBarItem.text = `$(compass) ${snap.walkthrough.title} (${stepNumber}/${total})`;
      this.statusBarItem.tooltip = `${step.title}\nClick to open Walkthrough Steps · Alt+Shift+Right/Left to navigate · Alt+Shift+Escape to close.`;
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

    const stepNumber = snap.currentStepIndex + 1;
    const result = await this.diffService.openDiff({
      filePath: step.filePath,
      gitRef: diffSpec.gitRef,
      beforeContent: diffSpec.beforeContent,
      virtualKeyPrefix: `walkthrough-diff/${snap.walkthrough.id}/step-${stepNumber}`,
      title: (refLabel, fileName) => `[Step ${stepNumber}] ${fileName} (${refLabel} ↔ current)`,
      focusRange: { startLine: step.startLine, endLine: step.endLine },
      onBeforeOpen: () => {
        if (this.activeThread) {
          this.activeThread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
        }
      },
    });

    if (!result.ok) {
      void vscode.window.showErrorMessage(
        `VS Agent: Cannot open diff for ${step.filePath}: ${result.message}`
      );
    }
  }

  public async focusCallout(index: number): Promise<void> {
    const snap = this.store.getSnapshot();
    if (!snap.walkthrough || !snap.currentStep || !this.activeStepUri) {
      return;
    }
    const callout = snap.currentStep.callouts?.[index];
    if (!callout) {
      return;
    }

    try {
      const doc = await vscode.workspace.openTextDocument(this.activeStepUri);
      const editor = await vscode.window.showTextDocument(doc, {
        ...(this.activeViewColumn ? { viewColumn: this.activeViewColumn } : {}),
        preview: false,
        preserveFocus: false,
      });
      const calloutRange = toLineRange(doc, callout.startLine, callout.endLine);
      editor.revealRange(calloutRange, vscode.TextEditorRevealType.InCenter);

      this.activeCalloutIndex = index;
      this.syncReaderView(snap);

      this.dismissCalloutCardInternal();

      if (this.cardDisplay === 'panel') {
        return;
      }

      const resolvedCalloutStyle = resolveCalloutHighlightStyle(callout.style, this.activeStepStyle);
      const md = new vscode.MarkdownString(
        buildCalloutCardMarkdown(callout, snap.currentStep.title, resolvedCalloutStyle)
      );
      md.supportHtml = true;
      md.supportThemeIcons = true;
      md.isTrusted = { enabledCommands: [...TRUSTED_WALKTHROUGH_COMMANDS] };

      const comment: vscode.Comment = {
        author: { name: `VS Agent · Key Spot` },
        body: md,
        mode: vscode.CommentMode.Preview,
      };

      const anchorLine = calloutRange.end.line;
      const anchorRange = new vscode.Range(anchorLine, 0, anchorLine, 0);
      const thread = this.calloutCommentController.createCommentThread(
        this.activeStepUri,
        anchorRange,
        [comment]
      );
      const lineTag =
        callout.endLine && callout.endLine > callout.startLine
          ? `L${callout.startLine}–${callout.endLine}`
          : `L${callout.startLine}`;
      thread.label = sanitizeCommentThreadLabel(`${callout.label} · ${lineTag}`);
      thread.canReply = false;
      thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
      this.activeCalloutThread = thread;
    } catch (err) {
      void vscode.window.showErrorMessage(
        `VS Agent: Could not focus callout "${callout.label}": ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  public async focusStepCard(): Promise<void> {
    this.dismissCalloutCard();
    if (!this.activeStepUri || !this.activeStepRange) {
      return;
    }
    try {
      const doc = await vscode.workspace.openTextDocument(this.activeStepUri);
      const editor = await vscode.window.showTextDocument(doc, {
        ...(this.activeViewColumn ? { viewColumn: this.activeViewColumn } : {}),
        preview: false,
        preserveFocus: false,
      });
      const anchorLine = this.activeStepRange.end.line;
      editor.revealRange(
        new vscode.Range(anchorLine, 0, anchorLine, 0),
        vscode.TextEditorRevealType.InCenter
      );
      if (this.activeThread) {
        this.activeThread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
      }
    } catch {
      // Ignore if document is no longer available
    }
  }

  public dismissCalloutCard(): void {
    this.dismissCalloutCardInternal();
    if (this.activeCalloutIndex !== undefined) {
      this.activeCalloutIndex = undefined;
      this.syncReaderView(this.store.getSnapshot());
    }
  }

  private dismissCalloutCardInternal(): void {
    if (this.activeCalloutThread) {
      this.activeCalloutThread.dispose();
      this.activeCalloutThread = undefined;
    }
  }

  public async inspectVariable(index: number): Promise<void> {
    const snap = this.store.getSnapshot();
    const variable = snap.currentStep?.variables?.[index];
    if (!snap.walkthrough || !variable) {
      return;
    }

    const safeName = variable.name.replace(/[^A-Za-z0-9_.-]/g, '_') || `var-${index + 1}`;
    const ext = detectVirtualExtension(variable.value);
    const prefix = `walkthrough-var/${snap.walkthrough.id}/step-${snap.currentStepIndex + 1}`;

    if (variable.previousValue !== undefined) {
      await this.diffService.openVirtualDiff(
        `${prefix}/${safeName}.before${ext}`,
        variable.previousValue,
        `${prefix}/${safeName}.after${ext}`,
        variable.value,
        `${variable.name} (before ↔ after)`
      );
    } else {
      await this.diffService.openVirtualDocument(`${prefix}/${safeName}${ext}`, variable.value);
    }
  }

  public async copyVariable(index: number): Promise<void> {
    const snap = this.store.getSnapshot();
    const variable = snap.currentStep?.variables?.[index];
    if (!variable) {
      return;
    }
    await vscode.env.clipboard.writeText(variable.value);
    vscode.window.setStatusBarMessage(`$(check) VS Agent: Copied "${variable.name}" to clipboard`, 2500);
  }

  public async navigateToCall(target: string): Promise<void> {
    const query = target.trim().replace(/\(\s*\)$/, '');
    if (!query) {
      return;
    }
    const lower = query.toLowerCase();

    // 1. Jump directly if target matches another step in the active walkthrough
    const snap = this.store.getSnapshot();
    if (snap.walkthrough) {
      const stepIdx = snap.walkthrough.steps.findIndex((s, idx) => {
        if (idx === snap.currentStepIndex) {
          return false;
        }
        if (s.id && s.id.toLowerCase() === lower) {
          return true;
        }
        if (s.symbol) {
          const symLower = s.symbol.toLowerCase();
          if (symLower === lower || symLower.endsWith(`.${lower}`)) {
            return true;
          }
        }
        return s.title.toLowerCase() === lower;
      });
      if (stepIdx >= 0) {
        this.store.goToStep(stepIdx);
        return;
      }
    }

    // 2. Check symbols in the active step's file first
    if (this.activeStepUri) {
      const localSymbols = await getDocumentFlatSymbols(this.activeStepUri);
      const localMatch = findSymbolRange(localSymbols, query);
      if (localMatch) {
        const doc = await vscode.workspace.openTextDocument(this.activeStepUri);
        const editor = await vscode.window.showTextDocument(doc, {
          preview: false,
          preserveFocus: false,
        });
        const range = toLineRange(doc, localMatch.startLine, localMatch.endLine);
        editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
        return;
      }
    }

    // 3. Fall back to VS Code's warm WorkspaceSymbolProvider
    try {
      const baseName = query.includes('.') ? query.slice(query.lastIndexOf('.') + 1) : query;
      const results = await vscode.commands.executeCommand<vscode.SymbolInformation[] | undefined>(
        'vscode.executeWorkspaceSymbolProvider',
        baseName
      );
      if (Array.isArray(results) && results.length > 0) {
        const match =
          results.find((sym) => {
            const qualified = sym.containerName
              ? `${sym.containerName}.${sym.name}`
              : sym.name;
            const qLower = qualified.replace(/\(.*$/, '').toLowerCase();
            return qLower === lower || qLower.endsWith(`.${lower}`);
          }) ??
          results.find((sym) => sym.name.replace(/\(.*$/, '').toLowerCase() === baseName.toLowerCase()) ??
          results[0];

        const doc = await vscode.workspace.openTextDocument(match.location.uri);
        const editor = await vscode.window.showTextDocument(doc, {
          preview: false,
          preserveFocus: false,
        });
        editor.revealRange(match.location.range, vscode.TextEditorRevealType.InCenter);
        return;
      }
    } catch {
      // Ignore workspace symbol provider errors
    }

    vscode.window.setStatusBarMessage(`VS Agent: Could not locate "${target}"`, 3000);
  }

  public async focusPane(paneId: string): Promise<void> {
    const snap = this.store.getSnapshot();
    const mp = this.lastMultiPaneState;
    if (!snap.walkthrough || !mp?.enabled) {
      return;
    }
    const pill = mp.panePills.find((p) => p.paneId === paneId);
    if (!pill) {
      return;
    }

    const targetCol = (pill.slot + 1) as vscode.ViewColumn;

    // Restoring or focusing the active step's own project
    if (pill.status === 'active') {
      if (!pill.isVisible) {
        this.manualSlotOverrides.delete(pill.slot);
        this.highlights.removeHighlight(`${PASSIVE_PANE_HIGHLIGHT_PREFIX}${pill.slot}`);
        this.lastMultiPaneState = resolveMultiPaneViewState(
          snap.walkthrough,
          snap.currentStepIndex,
          this.maxVisiblePanes,
          this.manualSlotOverrides
        );
        this.syncReaderView(snap);
      }
      await this.focusStepCard();
      return;
    }

    const targetStepIdx = pill.lastStepIndex ?? pill.firstStepIndex;
    if (targetStepIdx === undefined) {
      return;
    }
    const targetStep = snap.walkthrough.steps[targetStepIdx];
    if (!targetStep) {
      return;
    }

    try {
      const uri = resolveWorkspacePath(targetStep.filePath);
      const doc = await vscode.workspace.openTextDocument(uri);
      const editor = await vscode.window.showTextDocument(doc, {
        viewColumn: targetCol,
        preview: false,
        preserveFocus: false,
      });
      const targetRange = toLineRange(doc, targetStep.startLine, targetStep.endLine);
      editor.revealRange(targetRange, vscode.TextEditorRevealType.InCenter);

      if (!pill.isVisible) {
        this.manualSlotOverrides.set(pill.slot, pill.paneId);
        const total = snap.walkthrough.steps.length;
        const passiveStyle = `pane-${pill.colorIndex}-passive` as HighlightStyle;
        this.highlights.setHighlight({
          id: `${PASSIVE_PANE_HIGHLIGHT_PREFIX}${pill.slot}`,
          uri,
          range: targetRange,
          style: passiveStyle,
          source: 'walkthrough',
          label: `${pill.label} · Step ${targetStepIdx + 1}/${total}`,
        });
        this.lastMultiPaneState = resolveMultiPaneViewState(
          snap.walkthrough,
          snap.currentStepIndex,
          this.maxVisiblePanes,
          this.manualSlotOverrides
        );
        this.syncReaderView(snap);
      }
    } catch {
      // Ignore if file cannot be opened
    }
  }

  private buildStepComment(snap: WalkthroughStateSnapshot): vscode.Comment {
    const wt = snap.walkthrough!;
    const step = snap.currentStep!;
    const stepNumber = snap.currentStepIndex + 1;
    const total = wt.steps.length;
    const stageCtx = resolveStageContext(wt, snap.currentStepIndex);
    const activePill = this.lastMultiPaneState?.enabled
      ? this.lastMultiPaneState.panePills.find((p) => p.status === 'active')
      : undefined;

    const markdown = buildStepCardMarkdown({
      step,
      scenario: wt.scenario,
      isStale: this.store.isStepStale(snap.currentStepIndex),
      stage: stageCtx
        ? {
            title: stageCtx.stage.title,
            summary: stageCtx.stage.summary,
            stageNumber: stageCtx.stageNumber,
            totalStages: stageCtx.totalStages,
            isFirstStepOfStage: stageCtx.isFirstStepOfStage,
          }
        : undefined,
      activePane: activePill
        ? { label: activePill.label, colorIndex: activePill.colorIndex }
        : undefined,
    });

    const md = new vscode.MarkdownString(markdown);
    md.supportHtml = true;
    md.supportThemeIcons = true;
    md.isTrusted = { enabledCommands: [...TRUSTED_WALKTHROUGH_COMMANDS] };

    return {
      author: { name: `VS Agent · Step ${stepNumber}/${total}` },
      body: md,
      mode: vscode.CommentMode.Preview,
    };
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
    const stepNumber = snap.currentStepIndex + 1;
    const total = wt.steps.length;
    const comment = this.buildStepComment(snap);

    const anchorLine = range.end.line;
    const anchorRange = new vscode.Range(anchorLine, 0, anchorLine, 0);
    const thread = this.commentController.createCommentThread(uri, anchorRange, [comment]);
    thread.label = sanitizeCommentThreadLabel(`${wt.title} · Step ${stepNumber} of ${total}`);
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
    this.dismissCalloutCardInternal();
    this.activeCalloutIndex = undefined;
    this.lastStepKey = undefined;
    this.lastMultiPaneState = undefined;
    this.manualSlotOverrides.clear();
    this.activeStepUri = undefined;
    this.activeStepRange = undefined;
    this.activeStepStyle = 'focus';
    this.activeViewColumn = undefined;
    this.highlights.removeHighlight(WALKTHROUGH_HIGHLIGHT_ID);
    this.highlights.clearByPrefix(CALLOUT_HIGHLIGHT_PREFIX);
    this.highlights.clearByPrefix(PASSIVE_PANE_HIGHLIGHT_PREFIX);
    for (const editor of vscode.window.visibleTextEditors) {
      editor.setDecorations(this.inlineVarDecoration, []);
    }
    this.syncReaderView(this.store.getSnapshot());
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
