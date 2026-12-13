import * as vscode from 'vscode';
import { z } from 'zod';
import { DiffService } from '../../core/diffService.js';
import {
  HighlightManager,
  type HighlightEntry,
  type HighlightStyle,
} from '../../core/highlightManager.js';
import {
  errorResult,
  okResult,
  type ToolRegistrar,
  type VsAgentModule,
} from '../../core/module.js';
import {
  resolveWorkspacePath,
  toLineRange,
  toWorkspaceRelativePath,
} from '../../core/workspaceUtils.js';

const MAX_OPEN_TABS = 15;
const MAX_SELECTED_CHARS = 2000;

export function collectCappedTabs(
  tabLabels: string[],
  maxTabs = MAX_OPEN_TABS
): { openTabs: string[]; totalOpenTabs?: number } {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const label of tabLabels) {
    if (!seen.has(label)) {
      seen.add(label);
      unique.push(label);
    }
  }
  if (unique.length <= maxTabs) {
    return { openTabs: unique };
  }
  return {
    openTabs: unique.slice(0, maxTabs),
    totalOpenTabs: unique.length,
  };
}

const STYLE_ICON_SPEC: Partial<Record<HighlightStyle, { icon: string; color: string }>> = {
  focus: { icon: 'symbol-color', color: 'charts.blue' },
  info: { icon: 'info', color: 'charts.purple' },
  added: { icon: 'diff-added', color: 'charts.green' },
  warning: { icon: 'warning', color: 'charts.yellow' },
};

class HighlightTreeItem extends vscode.TreeItem {
  public readonly highlightId: string;

  constructor(entry: HighlightEntry) {
    const startLine = entry.range.start.line + 1;
    const endLine = entry.range.end.line + 1;
    const linePart = endLine > startLine ? `${startLine}-${endLine}` : `${startLine}`;
    const relPath = toWorkspaceRelativePath(entry.uri);

    super(entry.label ?? entry.id, vscode.TreeItemCollapsibleState.None);
    this.highlightId = entry.id;
    this.contextValue = 'editorHighlightItem';
    this.description = `${relPath}:${linePart}`;
    this.checkboxState = entry.hidden
      ? vscode.TreeItemCheckboxState.Unchecked
      : vscode.TreeItemCheckboxState.Checked;

    const spec = STYLE_ICON_SPEC[entry.style] ?? { icon: 'symbol-color', color: 'charts.blue' };
    this.iconPath = entry.hidden
      ? new vscode.ThemeIcon('eye-closed')
      : new vscode.ThemeIcon(spec.icon, new vscode.ThemeColor(spec.color));

    const md = new vscode.MarkdownString();
    md.appendMarkdown(`**${entry.label ?? entry.id}**\n\n`);
    md.appendMarkdown(`\`${relPath}:${linePart}\` · *${entry.style}*${entry.hidden ? ' *(hidden)*' : ''}\n`);
    if (entry.hoverMessage) {
      md.appendMarkdown(`\n${entry.hoverMessage}`);
    }
    this.tooltip = md;

    this.command = {
      command: 'vsAgent.editor.revealHighlight',
      title: 'Go to Highlight',
      arguments: [entry.id],
    };
  }
}

class EditorHighlightsProvider implements vscode.TreeDataProvider<HighlightTreeItem> {
  private readonly emitter = new vscode.EventEmitter<void>();
  public readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly highlights: HighlightManager) {
    highlights.onDidChange(() => this.emitter.fire());
  }

  public getTreeItem(element: HighlightTreeItem): vscode.TreeItem {
    return element;
  }

  public getChildren(): HighlightTreeItem[] {
    return this.highlights.list('editor').map((entry) => new HighlightTreeItem(entry));
  }

  public dispose(): void {
    this.emitter.dispose();
  }
}

function extractHighlightId(arg: unknown): string | undefined {
  if (typeof arg === 'string') {
    return arg;
  }
  if (arg instanceof HighlightTreeItem) {
    return arg.highlightId;
  }
  if (arg && typeof arg === 'object' && 'highlightId' in arg && typeof arg.highlightId === 'string') {
    return arg.highlightId;
  }
  return undefined;
}

export class EditorModule implements VsAgentModule {
  public readonly id = 'editor';
  public readonly name = 'Editor Control';

  constructor(
    private readonly highlights: HighlightManager,
    private readonly diffService: DiffService
  ) {}

  public register(context: vscode.ExtensionContext, registry: ToolRegistrar): void {
    const highlightsProvider = new EditorHighlightsProvider(this.highlights);
    const highlightsView = vscode.window.createTreeView('vsAgent.editorHighlights', {
      treeDataProvider: highlightsProvider,
      manageCheckboxStateManually: true,
    });

    const highlightStatusItem = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Left,
      85
    );
    highlightStatusItem.command = 'vsAgent.editorHighlights.focus';

    const updateHighlightUI = (): void => {
      const total = this.highlights.getCount('editor');
      const visible = this.highlights.getVisibleCount('editor');
      void vscode.commands.executeCommand('setContext', 'vsAgent.hasEditorHighlights', total > 0);
      void vscode.commands.executeCommand(
        'setContext',
        'vsAgent.editorHighlightsAnyVisible',
        visible > 0
      );

      if (total === 0) {
        highlightStatusItem.hide();
        return;
      }

      const word = total === 1 ? 'highlight' : 'highlights';
      if (visible === 0) {
        highlightStatusItem.text = `$(eye-closed) ${total} ${word} (hidden)`;
        highlightStatusItem.tooltip = `VS Agent: ${total} editor ${word} currently hidden. Click to open Highlights view.`;
      } else if (visible < total) {
        highlightStatusItem.text = `$(paintcan) ${visible}/${total} ${word}`;
        highlightStatusItem.tooltip = `VS Agent: ${visible} of ${total} editor ${word} visible. Click to open Highlights view.`;
      } else {
        highlightStatusItem.text = `$(paintcan) ${total} ${word}`;
        highlightStatusItem.tooltip = `VS Agent: ${total} active editor ${word}. Click to open Highlights view.`;
      }
      highlightStatusItem.show();
    };

    updateHighlightUI();

    context.subscriptions.push(
      highlightsProvider,
      highlightsView,
      highlightStatusItem,
      this.highlights.onDidChange(updateHighlightUI),
      highlightsView.onDidChangeCheckboxState((e) => {
        for (const [item, state] of e.items) {
          this.highlights.setHidden(
            item.highlightId,
            state === vscode.TreeItemCheckboxState.Unchecked
          );
        }
      }),
      vscode.commands.registerCommand('vsAgent.editor.revealHighlight', async (arg: unknown) => {
        const id = extractHighlightId(arg);
        const entry = id ? this.highlights.getById(id) : undefined;
        if (!entry) {
          return;
        }
        try {
          const doc = await vscode.workspace.openTextDocument(entry.uri);
          const editor = await vscode.window.showTextDocument(doc, {
            preview: false,
            preserveFocus: false,
          });
          editor.revealRange(entry.range, vscode.TextEditorRevealType.InCenter);
        } catch (err) {
          void vscode.window.showErrorMessage(
            `VS Agent: Could not open highlight: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }),
      vscode.commands.registerCommand('vsAgent.editor.removeHighlight', (arg: unknown) => {
        const id = extractHighlightId(arg);
        if (id) {
          this.highlights.removeHighlight(id);
        }
      }),
      vscode.commands.registerCommand(
        'vsAgent.editor.hideHighlightCard',
        (thread: vscode.CommentThread) => {
          const id = thread ? this.highlights.findIdByCardThread(thread) : undefined;
          if (id) {
            this.highlights.setHidden(id, true);
          }
        }
      ),
      vscode.commands.registerCommand(
        'vsAgent.editor.removeHighlightCard',
        (thread: vscode.CommentThread) => {
          const id = thread ? this.highlights.findIdByCardThread(thread) : undefined;
          if (id) {
            this.highlights.removeHighlight(id);
          }
        }
      ),
      vscode.commands.registerCommand('vsAgent.editor.hideAllHighlights', () => {
        this.highlights.setAllHidden('editor', true);
      }),
      vscode.commands.registerCommand('vsAgent.editor.showAllHighlights', () => {
        this.highlights.setAllHidden('editor', false);
      }),
      vscode.commands.registerCommand('vsAgent.editor.clearHighlights', () => {
        const editorCount = this.highlights.clearBySource('editor');
        const cleared = editorCount > 0 ? editorCount : this.highlights.clearAll();
        if (cleared > 0) {
          void vscode.window.showInformationMessage(`VS Agent: Cleared ${cleared} highlight(s).`);
        }
      })
    );

    registry.registerTool({
      name: 'editor_open_file',
      description: 'Open a file in VS Code and optionally reveal/select a 1-based line range.',
      inputSchema: {
        filePath: z.string().describe('Absolute or workspace-relative file path.'),
        startLine: z.number().int().min(1).optional().describe('1-based start line.'),
        endLine: z.number().int().min(1).optional().describe('1-based end line.'),
        select: z.boolean().optional().describe('Select the range in the editor.'),
      },
      handler: async ({ filePath, startLine, endLine, select }) => {
        try {
          const uri = resolveWorkspacePath(filePath);
          const doc = await vscode.workspace.openTextDocument(uri);
          const editor = await vscode.window.showTextDocument(doc, {
            preview: false,
            preserveFocus: false,
          });

          if (startLine !== undefined) {
            const range = toLineRange(doc, startLine, endLine);
            editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
            editor.selection = select
              ? new vscode.Selection(range.start, range.end)
              : new vscode.Selection(range.start, range.start);
          }

          return okResult({
            opened: toWorkspaceRelativePath(uri),
            ...(startLine !== undefined
              ? { startLine, endLine: endLine ?? startLine }
              : {}),
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    });

    registry.registerTool({
      name: 'editor_highlight_range',
      description:
        'Highlight a line range with a visual accent, optional inline label, and hover tooltip.',
      inputSchema: {
        id: z.string().optional().describe('Optional id for updating or clearing later.'),
        filePath: z.string().describe('Absolute or workspace-relative file path.'),
        startLine: z.number().int().min(1).describe('1-based start line.'),
        endLine: z.number().int().min(1).optional().describe('1-based end line.'),
        style: z
          .enum(['focus', 'info', 'added', 'warning'])
          .optional()
          .describe('Highlight style (default: focus).'),
        label: z.string().optional().describe('Short ghost label shown inline next to the code.'),
        hoverMessage: z.string().optional().describe('Markdown tooltip on hover (and card body if showCard is true).'),
        showCard: z
          .boolean()
          .optional()
          .describe('If true, also show hoverMessage as an inline annotation card below the range (default: false).'),
        reveal: z.boolean().optional().describe('Open and scroll to the highlight (default: true).'),
      },
      handler: async ({
        id,
        filePath,
        startLine,
        endLine,
        style,
        label,
        hoverMessage,
        showCard,
        reveal,
      }) => {
        try {
          const uri = resolveWorkspacePath(filePath);
          const doc = await vscode.workspace.openTextDocument(uri);
          const range = toLineRange(doc, startLine, endLine);
          const highlightId = id ?? `hl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

          if (reveal !== false) {
            const editor = await vscode.window.showTextDocument(doc, {
              preview: false,
              preserveFocus: false,
            });
            editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
          }

          this.highlights.setHighlight({
            id: highlightId,
            uri,
            range,
            style: (style ?? 'focus') as HighlightStyle,
            source: 'editor',
            showCard,
            label,
            hoverMessage,
          });

          return okResult({
            id: highlightId,
            filePath: toWorkspaceRelativePath(uri),
            startLine,
            endLine: endLine ?? startLine,
            style: style ?? 'focus',
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    });

    registry.registerTool({
      name: 'editor_clear_highlights',
      description: 'Clear a highlight by id, or clear all standalone editor highlights.',
      inputSchema: {
        id: z.string().optional().describe('Highlight id to clear; omit to clear all.'),
      },
      handler: ({ id }) => {
        if (id) {
          const removed = this.highlights.removeHighlight(id);
          return okResult({ cleared: removed ? 1 : 0, id });
        }
        const count = this.highlights.clearBySource('editor');
        return okResult({ cleared: count });
      },
    });

    registry.registerTool({
      name: 'editor_show_diff',
      description:
        'Open a side-by-side diff comparing a file against a git ref (default HEAD) or beforeContent.',
      inputSchema: {
        filePath: z.string().describe('Absolute or workspace-relative file path.'),
        gitRef: z
          .string()
          .optional()
          .describe('Git ref to compare against (default: "HEAD").'),
        beforeContent: z
          .string()
          .optional()
          .describe('Only outside a git repo (small files only). Never send in git.'),
        title: z.string().optional().describe('Custom diff tab title.'),
        focusLine: z.number().int().min(1).optional().describe('1-based line to center.'),
      },
      handler: async ({ filePath, gitRef, beforeContent, title, focusLine }) => {
        const result = await this.diffService.openDiff({
          filePath,
          gitRef,
          beforeContent,
          title,
          focusRange: focusLine !== undefined ? { startLine: focusLine } : undefined,
        });

        if (!result.ok) {
          return errorResult(result.message);
        }

        return okResult({
          diffOpened: true,
          filePath: result.filePath,
          comparedAgainst: result.comparedAgainst,
        });
      },
    });

    registry.registerTool({
      name: 'editor_get_active_context',
      description:
        'Inspect the active file, cursor/selection, and open tabs (capped) currently viewed in VS Code.',
      inputSchema: {},
      handler: () => {
        const editor = vscode.window.activeTextEditor;

        // Prioritize active tab group first so the most relevant tabs stay within the cap
        const groups = [...vscode.window.tabGroups.all].sort((a, b) =>
          a.isActive === b.isActive ? 0 : a.isActive ? -1 : 1
        );
        const rawTabs = groups
          .flatMap((group) => {
            const activeTab = group.activeTab;
            const ordered = activeTab
              ? [activeTab, ...group.tabs.filter((t) => t !== activeTab)]
              : group.tabs;
            return ordered;
          })
          .map((tab) => {
            const input = tab.input;
            if (
              input &&
              typeof input === 'object' &&
              'uri' in input &&
              input.uri instanceof vscode.Uri
            ) {
              return toWorkspaceRelativePath(input.uri);
            }
            return tab.label;
          });

        const { openTabs, totalOpenTabs } = collectCappedTabs(rawTabs, MAX_OPEN_TABS);

        if (!editor) {
          return okResult({
            activeFile: null,
            openTabs,
            ...(totalOpenTabs !== undefined ? { totalOpenTabs } : {}),
          });
        }

        const selection = editor.selection;
        let selectionPayload:
          | { startLine: number; endLine: number; text: string; truncated?: boolean }
          | null = null;
        if (!selection.isEmpty) {
          const selectedText = editor.document.getText(selection);
          const truncated = selectedText.length > MAX_SELECTED_CHARS;
          selectionPayload = {
            startLine: selection.start.line + 1,
            endLine: selection.end.line + 1,
            text: truncated
              ? `${selectedText.slice(0, MAX_SELECTED_CHARS)}...`
              : selectedText,
            ...(truncated ? { truncated: true } : {}),
          };
        }

        return okResult({
          activeFile: toWorkspaceRelativePath(editor.document.uri),
          languageId: editor.document.languageId,
          cursorLine: selection.active.line + 1,
          selection: selectionPayload,
          openTabs,
          ...(totalOpenTabs !== undefined ? { totalOpenTabs } : {}),
        });
      },
    });
  }
}
