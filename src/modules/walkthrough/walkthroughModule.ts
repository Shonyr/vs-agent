import * as vscode from 'vscode';
import { z } from 'zod';
import { DiffService } from '../../core/diffService.js';
import { HighlightManager } from '../../core/highlightManager.js';
import {
  errorResult,
  okResult,
  type ToolRegistrar,
  type VsAgentModule,
} from '../../core/module.js';
import {
  getDocumentFlatSymbols,
  getFileLines,
  resolveWorkspacePath,
  toWorkspaceRelativePath,
  type DocumentFlatSymbol,
} from '../../core/workspaceUtils.js';
import {
  stepBadgeSchema,
  stepCalloutSchema,
  stepDiffSchema,
  variableTraceSchema,
  walkthroughPaneSchema,
  walkthroughStageSchema,
  walkthroughStepSchema,
  type StepCallout,
  type StepCalloutInput,
  type Walkthrough,
  type WalkthroughPane,
  type WalkthroughStage,
  type WalkthroughStep,
  type WalkthroughStepInput,
} from './types.js';
import {
  findSymbolRange,
  sanitizeStepForState,
  summarizeStep,
  validateStepLocation,
  type StepLocationInfo,
} from './walkthroughHelpers.js';
import { WALKTHROUGH_READER_PANEL_TYPE } from './walkthroughReaderPanel.js';
import { WALKTHROUGH_READER_VIEW_ID } from './walkthroughReaderView.js';
import { WalkthroughStore } from './walkthroughStore.js';
import {
  HistoryTreeItem,
  WalkthroughHistoryProvider,
  WalkthroughStepsProvider,
  WalkthroughUI,
  WalkthroughVariablesProvider,
} from './walkthroughUI.js';

function extractWalkthroughId(arg: unknown): string | undefined {
  if (typeof arg === 'string') {
    return arg;
  }
  if (arg instanceof HistoryTreeItem) {
    return arg.walkthroughId;
  }
  if (arg && typeof arg === 'object' && 'walkthroughId' in arg && typeof arg.walkthroughId === 'string') {
    return arg.walkthroughId;
  }
  return undefined;
}

function inspectWorkspaceFile(filePath: string): StepLocationInfo {
  try {
    const uri = resolveWorkspacePath(filePath);
    const relPath = toWorkspaceRelativePath(uri);
    const lines = getFileLines(uri);
    if (lines === undefined) {
      return { ok: false, relPath, error: `file not found (${relPath})` };
    }
    return { ok: true, relPath, lineCount: lines.length, lines };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function resolveSymbolForFile(
  filePath: string,
  symbolQuery: string,
  symbolCache: Map<string, DocumentFlatSymbol[]>
): Promise<{ match?: DocumentFlatSymbol; pathOk: boolean }> {
  let uri: vscode.Uri;
  try {
    uri = resolveWorkspacePath(filePath);
  } catch {
    return { pathOk: false };
  }

  const key = uri.toString();
  let symbols = symbolCache.get(key);
  if (!symbols) {
    symbols = await getDocumentFlatSymbols(uri);
    symbolCache.set(key, symbols);
  }
  return { match: findSymbolRange(symbols, symbolQuery), pathOk: true };
}

async function resolveCalloutInputs(
  callouts: StepCalloutInput[] | undefined,
  filePath: string,
  stepStartLine: number,
  stepNumber: number,
  symbolCache: Map<string, DocumentFlatSymbol[]>,
  warnings: string[]
): Promise<StepCallout[] | undefined> {
  if (!callouts || callouts.length === 0) {
    return undefined;
  }
  const resolved: StepCallout[] = [];
  for (const input of callouts) {
    let startLine = input.startLine;
    let endLine = input.endLine;

    if (input.symbol) {
      const { match, pathOk } = await resolveSymbolForFile(filePath, input.symbol, symbolCache);
      if (match) {
        startLine = match.startLine;
        endLine = match.endLine;
      } else if (pathOk) {
        if (startLine !== undefined) {
          warnings.push(
            `Step ${stepNumber}: callout "${input.label}" symbol "${input.symbol}" not found; using fallback lines.`
          );
        } else {
          startLine = stepStartLine;
          warnings.push(
            `Step ${stepNumber}: callout "${input.label}" symbol "${input.symbol}" not found; defaulting to step startLine (${stepStartLine}).`
          );
        }
      }
    }

    if (startLine === undefined) {
      startLine = stepStartLine;
      if (!input.symbol) {
        warnings.push(
          `Step ${stepNumber}: callout "${input.label}" missing startLine/symbol; defaulting to step startLine (${stepStartLine}).`
        );
      }
    }

    resolved.push({
      ...input,
      startLine,
      ...(endLine !== undefined ? { endLine } : {}),
    });
  }
  return resolved;
}

async function resolveAndValidateSteps(
  inputs: WalkthroughStepInput[],
  stages?: WalkthroughStage[],
  panes?: WalkthroughPane[]
): Promise<{ steps: WalkthroughStep[]; warnings: string[] }> {
  const fileCache = new Map<string, StepLocationInfo>();
  const symbolCache = new Map<string, DocumentFlatSymbol[]>();

  const inspectCached = (filePath: string): StepLocationInfo => {
    let info = fileCache.get(filePath);
    if (!info) {
      info = inspectWorkspaceFile(filePath);
      fileCache.set(filePath, info);
    }
    return info;
  };

  const steps: WalkthroughStep[] = [];
  const warnings: string[] = [];

  const stageIds = new Set<string>();
  for (const s of stages ?? []) {
    if (stageIds.has(s.id)) {
      warnings.push(`Duplicate stage id "${s.id}".`);
    }
    stageIds.add(s.id);
  }

  const paneIds = new Set<string>();
  for (const p of panes ?? []) {
    if (paneIds.has(p.id)) {
      warnings.push(`Duplicate pane id "${p.id}".`);
    }
    paneIds.add(p.id);
  }

  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i];
    const stepNumber = i + 1;
    let startLine = input.startLine;
    let endLine = input.endLine;

    if (input.symbol) {
      const { match, pathOk } = await resolveSymbolForFile(
        input.filePath,
        input.symbol,
        symbolCache
      );
      if (match) {
        startLine = match.startLine;
        endLine = match.endLine;
      } else if (pathOk) {
        if (startLine !== undefined) {
          warnings.push(
            `Step ${stepNumber}: symbol "${input.symbol}" not found; using fallback lines.`
          );
        } else {
          startLine = 1;
          warnings.push(
            `Step ${stepNumber}: symbol "${input.symbol}" not found and no startLine provided; defaulting to line 1.`
          );
        }
      }
    }

    if (startLine === undefined) {
      startLine = 1;
      if (!input.symbol) {
        warnings.push(
          `Step ${stepNumber}: neither startLine nor symbol provided; defaulting to line 1.`
        );
      }
    }

    const resolvedCallouts = await resolveCalloutInputs(
      input.callouts,
      input.filePath,
      startLine,
      stepNumber,
      symbolCache,
      warnings
    );

    const { callouts: _rawCallouts, ...stepBase } = input;
    const resolved: WalkthroughStep = {
      ...stepBase,
      startLine,
      ...(endLine !== undefined ? { endLine } : {}),
      ...(resolvedCallouts ? { callouts: resolvedCallouts } : {}),
    };
    steps.push(resolved);
    if (resolved.stageId && stages && stages.length > 0 && !stageIds.has(resolved.stageId)) {
      warnings.push(`Step ${stepNumber}: stageId "${resolved.stageId}" not found in stages[].`);
    }
    if (resolved.pane && panes && panes.length > 0 && !paneIds.has(resolved.pane)) {
      warnings.push(`Step ${stepNumber}: pane "${resolved.pane}" not found in panes[].`);
    }
    warnings.push(...validateStepLocation(resolved, stepNumber, inspectCached));
  }

  return { steps, warnings };
}

export class WalkthroughModule implements VsAgentModule {
  public readonly id = 'walkthrough';
  public readonly name = 'Guided Walkthroughs & Live Example Traces';

  private readonly store = new WalkthroughStore();
  private ui: WalkthroughUI | undefined;

  constructor(
    private readonly highlights: HighlightManager,
    private readonly diffService: DiffService
  ) {}

  public register(context: vscode.ExtensionContext, registry: ToolRegistrar): void {
    this.store.loadFromStorage(context.workspaceState);

    this.ui = new WalkthroughUI(this.store, this.highlights, this.diffService, context.globalState);
    const historyProvider = new WalkthroughHistoryProvider(this.store);
    const stepsProvider = new WalkthroughStepsProvider(this.store);
    const varsProvider = new WalkthroughVariablesProvider(this.store);

    context.subscriptions.push(
      this.store,
      this.ui,
      vscode.window.registerTreeDataProvider('vsAgent.walkthroughHistory', historyProvider),
      vscode.window.registerTreeDataProvider('vsAgent.walkthroughSteps', stepsProvider),
      vscode.window.registerTreeDataProvider('vsAgent.walkthroughVariables', varsProvider),
      vscode.window.registerWebviewViewProvider(
        WALKTHROUGH_READER_VIEW_ID,
        this.ui.getReaderViewProvider()
      ),
      vscode.window.registerWebviewPanelSerializer(WALKTHROUGH_READER_PANEL_TYPE, {
        deserializeWebviewPanel: async (panel) => {
          if (this.ui) {
            this.ui.restoreReaderPanel(panel);
          } else {
            panel.dispose();
          }
        },
      }),
      vscode.workspace.onDidSaveTextDocument(() => {
        historyProvider.refresh();
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.next', () => {
        this.store.nextStep();
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.previous', () => {
        this.store.previousStep();
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.goToStep', (index: number) => {
        if (typeof index === 'number') {
          this.store.goToStep(index);
        }
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.focusCallout', async (index: number) => {
        if (typeof index === 'number') {
          await this.ui?.focusCallout(index);
        }
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.focusStepCard', async () => {
        await this.ui?.focusStepCard();
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.dismissCalloutCard', () => {
        this.ui?.dismissCalloutCard();
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.navigateCall', async (target: string) => {
        if (typeof target === 'string') {
          await this.ui?.navigateToCall(target);
        }
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.inspectVariable', async (index: number) => {
        if (typeof index === 'number') {
          await this.ui?.inspectVariable(index);
        }
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.copyVariable', async (index: number) => {
        if (typeof index === 'number') {
          await this.ui?.copyVariable(index);
        }
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.showDiff', async () => {
        await this.ui?.openCurrentStepDiff();
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.toggleInlineValues', () => {
        this.store.toggleInlineValues();
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.switchToPanel', async () => {
        await this.ui?.setCardDisplay('panel');
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.switchToInline', async () => {
        await this.ui?.setCardDisplay('inline');
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.switchToEditor', async () => {
        await this.ui?.setCardDisplay('editor');
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.close', () => {
        this.store.closeActive();
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.openFromHistory', (arg: unknown) => {
        const id = extractWalkthroughId(arg);
        if (!id) {
          return;
        }
        this.store.openFromHistory(id);
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.deleteFromHistory', (arg: unknown) => {
        const id = extractWalkthroughId(arg);
        if (!id) {
          return;
        }
        this.store.deleteFromHistory(id);
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.clearHistory', async () => {
        const items = this.store.listHistory();
        if (items.length === 0) {
          return;
        }
        const confirm = await vscode.window.showWarningMessage(
          `Clear all walkthrough history for this workspace (${items.length})?`,
          { modal: true },
          'Clear'
        );
        if (confirm === 'Clear') {
          this.store.clearHistory();
        }
      })
    );

    registry.registerTool({
      name: 'walkthrough_create',
      description:
        'Create and open a step-by-step code walkthrough with inline cards, optional diffs, and live example variables. Reusing an id replaces it.',
      inputSchema: {
        id: z.string().optional().describe('Optional stable walkthrough id.'),
        title: z.string().describe('Walkthrough title.'),
        description: z.string().optional().describe('High-level summary of the flow.'),
        scenario: z
          .string()
          .optional()
          .describe('Concrete example scenario (e.g. "Zero-load payload").'),
        stages: z
          .array(walkthroughStageSchema)
          .optional()
          .describe('Optional logical stages grouping steps.'),
        panes: z
          .array(walkthroughPaneSchema)
          .min(2)
          .max(6)
          .optional()
          .describe(
            'Optional parallel project/layer panes (typically 2–3, e.g. VB6 vs Java or Auth/Core/Scheduler). Omit for single-pane tours.'
          ),
        steps: z
          .array(walkthroughStepSchema)
          .min(1)
          .describe(
            'Ordered, focused steps (~5-30 lines each; split long functions) in execution/implementation order.'
          ),
        startAtStep: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('1-based step to open first (default: 1).'),
      },
      handler: async ({
        id,
        title,
        description,
        scenario,
        stages,
        panes,
        steps: stepInputs,
        startAtStep,
      }) => {
        const { steps, warnings } = await resolveAndValidateSteps(stepInputs, stages, panes);
        const wt: Walkthrough = {
          id: id ?? `wt-${Date.now()}`,
          title,
          description,
          scenario,
          ...(stages && stages.length > 0 ? { stages } : {}),
          ...(panes && panes.length >= 2 ? { panes } : {}),
          steps,
          createdAt: Date.now(),
        };
        const snap = this.store.setWalkthrough(wt, (startAtStep ?? 1) - 1);
        return okResult({
          id: wt.id,
          title: wt.title,
          ...(wt.scenario ? { scenario: wt.scenario } : {}),
          ...(wt.stages ? { stageCount: wt.stages.length } : {}),
          ...(wt.panes ? { panes: wt.panes.map((p) => p.id) } : {}),
          totalSteps: wt.steps.length,
          currentStep: snap.currentStepIndex + 1,
          currentStepTitle: snap.currentStep?.title ?? null,
          ...(warnings.length > 0 ? { warnings } : {}),
        });
      },
    });

    registry.registerTool({
      name: 'walkthrough_list',
      description:
        'List saved walkthroughs in workspace history with active status and staleFiles.',
      inputSchema: {},
      handler: () => {
        const items = this.store.listHistory().map(({ entry, active, staleFiles }) => ({
          id: entry.walkthrough.id,
          title: entry.walkthrough.title,
          createdAt: entry.createdAt,
          lastOpenedAt: entry.lastOpenedAt,
          stepCount: entry.walkthrough.steps.length,
          active,
          staleFiles,
        }));
        return okResult(items);
      },
    });

    registry.registerTool({
      name: 'walkthrough_open',
      description:
        'Reopen a saved walkthrough by id at its last visited step or a given 1-based step.',
      inputSchema: {
        id: z.string().describe('Walkthrough id from walkthrough_list.'),
        step: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('1-based step to jump to (default: last visited).'),
      },
      handler: ({ id, step }) => {
        const opened = this.store.openFromHistory(id, step !== undefined ? step - 1 : undefined);
        if (!opened || !opened.snapshot.walkthrough) {
          return errorResult(`Walkthrough "${id}" not found in workspace history.`);
        }
        const snap = opened.snapshot;
        return okResult({
          active: true,
          id: snap.walkthrough!.id,
          title: snap.walkthrough!.title,
          ...(snap.walkthrough!.scenario ? { scenario: snap.walkthrough!.scenario } : {}),
          currentStepNumber: snap.currentStepIndex + 1,
          totalSteps: snap.walkthrough!.steps.length,
          currentStep: snap.currentStep ? summarizeStep(snap.currentStep) : null,
          staleFiles: opened.staleFiles,
        });
      },
    });

    registry.registerTool({
      name: 'walkthrough_navigate',
      description: 'Navigate the active walkthrough: next, previous, or goto a 1-based step.',
      inputSchema: {
        action: z.enum(['next', 'previous', 'goto']).describe('Navigation action.'),
        stepNumber: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('1-based step number (required for "goto").'),
      },
      handler: ({ action, stepNumber }) => {
        let snap;
        if (action === 'next') {
          snap = this.store.nextStep();
        } else if (action === 'previous') {
          snap = this.store.previousStep();
        } else {
          if (stepNumber === undefined) {
            return errorResult('stepNumber is required when action is "goto".');
          }
          snap = this.store.goToStep(stepNumber - 1);
        }

        if (!snap || !snap.walkthrough) {
          return errorResult('No active walkthrough.');
        }

        return okResult({
          walkthroughId: snap.walkthrough.id,
          currentStep: snap.currentStepIndex + 1,
          totalSteps: snap.walkthrough.steps.length,
          step: snap.currentStep ? summarizeStep(snap.currentStep) : null,
        });
      },
    });

    registry.registerTool({
      name: 'walkthrough_update_step',
      description:
        'Update a step in the active walkthrough (symbol, location, explanation, variables, calls, or diff) and refresh VS Code.',
      inputSchema: {
        stepNumber: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('1-based step to update (default: active step).'),
        scenario: z.string().optional().describe('Updated walkthrough scenario label.'),
        title: z.string().optional(),
        badge: stepBadgeSchema.optional(),
        stageId: z.string().optional().describe('Updated stage id matching stages[].'),
        pane: z.string().optional().describe('Updated pane id matching panes[].'),
        filePath: z
          .string()
          .optional()
          .describe('Updated absolute or workspace-relative file path.'),
        symbol: z
          .string()
          .optional()
          .describe('Symbol name (e.g. "Class.method") to resolve exact lines via LSP.'),
        startLine: z.number().int().min(1).optional().describe('Updated 1-based start line.'),
        endLine: z.number().int().min(1).optional().describe('Updated 1-based end line.'),
        explanation: z.string().optional(),
        callouts: z.array(stepCalloutSchema).optional(),
        calls: z.array(z.string()).optional(),
        variables: z.array(variableTraceSchema).optional(),
        diff: stepDiffSchema.optional(),
      },
      handler: async ({
        stepNumber,
        scenario,
        title,
        badge,
        stageId,
        pane,
        filePath,
        symbol,
        startLine,
        endLine,
        explanation,
        callouts,
        calls,
        variables,
        diff,
      }) => {
        const current = this.store.getSnapshot();
        if (!current.walkthrough) {
          return errorResult('No active walkthrough.');
        }
        const idx = stepNumber !== undefined ? stepNumber - 1 : current.currentStepIndex;
        const existing = current.walkthrough.steps[idx];
        if (!existing) {
          return errorResult(`Invalid stepNumber ${idx + 1}.`);
        }

        const patch: Partial<WalkthroughStep> = {};
        if (title !== undefined) patch.title = title;
        if (badge !== undefined) patch.badge = badge;
        if (stageId !== undefined) patch.stageId = stageId;
        if (pane !== undefined) patch.pane = pane;
        if (filePath !== undefined) patch.filePath = filePath;
        if (startLine !== undefined) patch.startLine = startLine;
        if (endLine !== undefined) patch.endLine = endLine;
        if (explanation !== undefined) patch.explanation = explanation;
        if (calls !== undefined) patch.calls = calls;
        if (variables !== undefined) patch.variables = variables;
        if (diff !== undefined) patch.diff = diff;

        const warnings: string[] = [];
        const symbolCache = new Map<string, DocumentFlatSymbol[]>();
        const targetFilePath = filePath ?? existing.filePath;

        if (symbol !== undefined) {
          patch.symbol = symbol;
          const { match, pathOk } = await resolveSymbolForFile(
            targetFilePath,
            symbol,
            symbolCache
          );
          if (match) {
            patch.startLine = match.startLine;
            patch.endLine = match.endLine;
          } else if (pathOk) {
            warnings.push(
              `Step ${idx + 1}: symbol "${symbol}" not found; keeping existing or provided lines.`
            );
          }
        }

        if (callouts !== undefined) {
          const baseStart = patch.startLine ?? existing.startLine;
          patch.callouts =
            (await resolveCalloutInputs(
              callouts,
              targetFilePath,
              baseStart,
              idx + 1,
              symbolCache,
              warnings
            )) ?? [];
        }

        const snap = this.store.updateStep(idx, patch, scenario);
        if (!snap || !snap.walkthrough) {
          return errorResult(`Invalid stepNumber ${idx + 1}.`);
        }

        const updatedStep = snap.walkthrough.steps[idx];
        warnings.push(...validateStepLocation(updatedStep, idx + 1, inspectWorkspaceFile));

        return okResult({
          updatedStep: idx + 1,
          ...(snap.walkthrough.scenario ? { scenario: snap.walkthrough.scenario } : {}),
          step: summarizeStep(updatedStep),
          staleFiles: snap.staleFiles,
          ...(warnings.length > 0 ? { warnings } : {}),
        });
      },
    });

    registry.registerTool({
      name: 'walkthrough_get_state',
      description: 'Get the active walkthrough and full current step being viewed in VS Code.',
      inputSchema: {},
      handler: () => {
        const snap = this.store.getSnapshot();
        if (!snap.walkthrough) {
          return okResult({ active: false });
        }
        return okResult({
          active: true,
          id: snap.walkthrough.id,
          title: snap.walkthrough.title,
          ...(snap.walkthrough.scenario ? { scenario: snap.walkthrough.scenario } : {}),
          currentStepNumber: snap.currentStepIndex + 1,
          totalSteps: snap.walkthrough.steps.length,
          currentStep: snap.currentStep ? sanitizeStepForState(snap.currentStep) : null,
          staleFiles: snap.staleFiles,
        });
      },
    });

    registry.registerTool({
      name: 'walkthrough_close',
      description: 'Close the active walkthrough and clear its visuals (remains in history).',
      inputSchema: {},
      handler: () => {
        this.store.closeActive();
        return okResult({ closed: true });
      },
    });
  }

  public dispose(): void {
    this.ui?.dispose();
    this.store.dispose();
  }
}
