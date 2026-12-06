import * as vscode from 'vscode';
import { z } from 'zod';
import {
  errorResult,
  okResult,
  type ToolRegistrar,
  type VsAgentModule,
} from '../../core/module.js';
import { VirtualContentProvider } from '../../core/virtualContent.js';
import { HighlightManager } from '../editor/highlightManager.js';
import {
  stepDiffSchema,
  variableTraceSchema,
  walkthroughStepSchema,
  type Walkthrough,
} from './types.js';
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

export class WalkthroughModule implements VsAgentModule {
  public readonly id = 'walkthrough';
  public readonly name = 'Guided Walkthroughs & Live Example Traces';

  private readonly store = new WalkthroughStore();
  private ui: WalkthroughUI | undefined;

  constructor(
    private readonly highlights: HighlightManager,
    private readonly virtualContent: VirtualContentProvider
  ) {}

  public register(context: vscode.ExtensionContext, registry: ToolRegistrar): void {
    this.store.loadFromStorage(context.workspaceState);

    this.ui = new WalkthroughUI(this.store, this.highlights, this.virtualContent);
    const historyProvider = new WalkthroughHistoryProvider(this.store);
    const stepsProvider = new WalkthroughStepsProvider(this.store);
    const varsProvider = new WalkthroughVariablesProvider(this.store);

    const openWithStaleWarning = (id: string, stepIndex?: number) => {
      const opened = this.store.openFromHistory(id, stepIndex);
      if (!opened) {
        return undefined;
      }
      if (opened.staleFiles.length > 0) {
        const n = opened.staleFiles.length;
        const word = n === 1 ? 'archivo' : 'archivos';
        void vscode.window.showWarningMessage(
          `El código cambió desde que se creó este walkthrough (${n} ${word}). Las líneas pueden no coincidir.`
        );
      }
      return opened;
    };

    context.subscriptions.push(
      this.store,
      this.ui,
      vscode.window.registerTreeDataProvider('vsAgent.walkthroughHistory', historyProvider),
      vscode.window.registerTreeDataProvider('vsAgent.walkthroughSteps', stepsProvider),
      vscode.window.registerTreeDataProvider('vsAgent.walkthroughVariables', varsProvider),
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
      vscode.commands.registerCommand('vsAgent.walkthrough.showDiff', async () => {
        await this.ui?.openCurrentStepDiff();
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.toggleInlineValues', () => {
        this.store.toggleInlineValues();
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.close', () => {
        this.store.closeActive();
      }),
      vscode.commands.registerCommand('vsAgent.walkthrough.openFromHistory', (arg: unknown) => {
        const id = extractWalkthroughId(arg);
        if (!id) {
          return;
        }
        openWithStaleWarning(id);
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
          `¿Eliminar todo el historial de walkthroughs de este proyecto (${items.length})?`,
          { modal: true },
          'Limpiar'
        );
        if (confirm === 'Limpiar') {
          this.store.clearHistory();
        }
      })
    );

    registry.registerTool({
      name: 'walkthrough_create',
      description:
        'Create and open an interactive step-by-step code walkthrough in VS Code following the execution or implementation flow. Supports inline annotation cards, focused diffs, and live example variable traces (shown on hover, inline, and sidebar). Reusing an existing id replaces that saved walkthrough.',
      inputSchema: {
        id: z.string().optional().describe('Optional stable walkthrough id.'),
        title: z.string().describe('Title of the walkthrough (e.g. "Zero-load request flow").'),
        description: z.string().optional().describe('High-level summary of the flow.'),
        scenario: z
          .string()
          .optional()
          .describe('Optional concrete example scenario (e.g. "Zero-load initial payload").'),
        steps: z
          .array(walkthroughStepSchema)
          .min(1)
          .describe('Ordered list of steps following the logical flow.'),
        startAtStep: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('1-based step index to open immediately (default: 1).'),
      },
      handler: ({ id, title, description, scenario, steps, startAtStep }) => {
        const wt: Walkthrough = {
          id: id ?? `wt-${Date.now()}`,
          title,
          description,
          scenario,
          steps,
          createdAt: Date.now(),
        };
        const snap = this.store.setWalkthrough(wt, (startAtStep ?? 1) - 1);
        return okResult({
          id: wt.id,
          title: wt.title,
          scenario: wt.scenario ?? null,
          totalSteps: wt.steps.length,
          currentStep: snap.currentStepIndex + 1,
          currentStepTitle: snap.currentStep?.title ?? null,
        });
      },
    });

    registry.registerTool({
      name: 'walkthrough_list',
      description:
        'List saved walkthroughs in this workspace history, including whether each is active and any files that changed since it was created (staleFiles).',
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
        'Reopen a saved walkthrough from workspace history by id (resuming at its last step or a specific 1-based step). Returns active state plus any staleFiles that changed since creation.',
      inputSchema: {
        id: z.string().describe('Walkthrough id from walkthrough_list.'),
        step: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('Optional 1-based step number to jump to. Defaults to last visited step.'),
      },
      handler: ({ id, step }) => {
        const opened = openWithStaleWarning(id, step !== undefined ? step - 1 : undefined);
        if (!opened || !opened.snapshot.walkthrough) {
          return errorResult(`Walkthrough "${id}" not found in workspace history.`);
        }
        const snap = opened.snapshot;
        return okResult({
          active: true,
          id: snap.walkthrough!.id,
          title: snap.walkthrough!.title,
          scenario: snap.walkthrough!.scenario ?? null,
          currentStepNumber: snap.currentStepIndex + 1,
          totalSteps: snap.walkthrough!.steps.length,
          currentStep: snap.currentStep,
          staleFiles: opened.staleFiles,
        });
      },
    });

    registry.registerTool({
      name: 'walkthrough_navigate',
      description:
        'Navigate the active walkthrough in VS Code: move to next step, previous step, or jump to a 1-based step number.',
      inputSchema: {
        action: z.enum(['next', 'previous', 'goto']).describe('Navigation action.'),
        stepNumber: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('Required when action is "goto" (1-based).'),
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
          step: snap.currentStep,
        });
      },
    });

    registry.registerTool({
      name: 'walkthrough_update_step',
      description:
        'Update a step in the active walkthrough (e.g. attach or refine live example variables, explanation, calls, or diff) and refresh VS Code immediately.',
      inputSchema: {
        stepNumber: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('1-based step number to update. Defaults to the currently active step.'),
        scenario: z
          .string()
          .optional()
          .describe('Optional updated scenario label for the walkthrough.'),
        title: z.string().optional(),
        explanation: z.string().optional(),
        calls: z.array(z.string()).optional(),
        variables: z.array(variableTraceSchema).optional(),
        diff: stepDiffSchema.optional(),
      },
      handler: ({ stepNumber, scenario, title, explanation, calls, variables, diff }) => {
        const current = this.store.getSnapshot();
        if (!current.walkthrough) {
          return errorResult('No active walkthrough.');
        }
        const idx = stepNumber !== undefined ? stepNumber - 1 : current.currentStepIndex;
        const patch: Record<string, unknown> = {};
        if (title !== undefined) patch.title = title;
        if (explanation !== undefined) patch.explanation = explanation;
        if (calls !== undefined) patch.calls = calls;
        if (variables !== undefined) patch.variables = variables;
        if (diff !== undefined) patch.diff = diff;

        const snap = this.store.updateStep(idx, patch, scenario);
        if (!snap) {
          return errorResult(`Invalid stepNumber ${idx + 1}.`);
        }

        return okResult({
          updatedStep: idx + 1,
          scenario: snap.walkthrough?.scenario ?? null,
          step: snap.walkthrough?.steps[idx],
          staleFiles: snap.staleFiles,
        });
      },
    });

    registry.registerTool({
      name: 'walkthrough_get_state',
      description:
        'Get the currently active walkthrough and step the user is viewing in VS Code (useful when the user asks questions about the current step).',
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
          scenario: snap.walkthrough.scenario ?? null,
          currentStepNumber: snap.currentStepIndex + 1,
          totalSteps: snap.walkthrough.steps.length,
          currentStep: snap.currentStep,
          staleFiles: snap.staleFiles,
        });
      },
    });

    registry.registerTool({
      name: 'walkthrough_close',
      description:
        'Close the active walkthrough and clear its inline annotations and highlights. The walkthrough remains saved in workspace history.',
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
