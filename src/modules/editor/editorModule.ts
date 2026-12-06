import * as vscode from 'vscode';
import * as path from 'path';
import { z } from 'zod';
import {
  errorResult,
  okResult,
  type ToolRegistrar,
  type VsAgentModule,
} from '../../core/module.js';
import {
  readFileAtGitRef,
  resolveWorkspacePath,
  toLineRange,
  toWorkspaceRelativePath,
} from '../../core/workspaceUtils.js';
import { VirtualContentProvider } from '../../core/virtualContent.js';
import { HighlightManager, type HighlightStyle } from './highlightManager.js';

export class EditorModule implements VsAgentModule {
  public readonly id = 'editor';
  public readonly name = 'Editor Control';

  constructor(
    private readonly highlights: HighlightManager,
    private readonly virtualContent: VirtualContentProvider
  ) {}

  public register(context: vscode.ExtensionContext, registry: ToolRegistrar): void {
    context.subscriptions.push(
      vscode.commands.registerCommand('vsAgent.editor.clearHighlights', () => {
        const count = this.highlights.clearAll();
        void vscode.window.showInformationMessage(`VS Agent: Cleared ${count} highlight(s).`);
      })
    );

    registry.registerTool({
      name: 'editor_open_file',
      description:
        'Open a file in VS Code and optionally focus/reveal a specific 1-based line range.',
      inputSchema: {
        filePath: z.string().describe('Absolute path or path relative to the workspace root.'),
        startLine: z.number().int().min(1).optional().describe('1-based start line to reveal.'),
        endLine: z.number().int().min(1).optional().describe('1-based end line to reveal.'),
        select: z
          .boolean()
          .optional()
          .describe('If true, selects the specified line range in the editor.'),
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
            if (select) {
              editor.selection = new vscode.Selection(range.start, range.end);
            } else {
              editor.selection = new vscode.Selection(range.start, range.start);
            }
          }

          return okResult({
            opened: toWorkspaceRelativePath(uri),
            startLine: startLine ?? null,
            endLine: endLine ?? startLine ?? null,
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    });

    registry.registerTool({
      name: 'editor_highlight_range',
      description:
        'Highlight a range of lines in a file with a visual accent, optional inline label, and hover tooltip without modifying the file.',
      inputSchema: {
        id: z
          .string()
          .optional()
          .describe('Optional identifier for updating/clearing this highlight later.'),
        filePath: z.string().describe('Absolute path or workspace-relative file path.'),
        startLine: z.number().int().min(1).describe('1-based start line.'),
        endLine: z.number().int().min(1).optional().describe('1-based end line.'),
        style: z
          .enum(['focus', 'info', 'added', 'warning'])
          .optional()
          .describe('Visual style of the highlight (default: focus).'),
        label: z
          .string()
          .optional()
          .describe('Short ghost label shown inline next to the highlighted code.'),
        hoverMessage: z
          .string()
          .optional()
          .describe('Markdown tooltip shown when hovering the highlighted lines.'),
        reveal: z
          .boolean()
          .optional()
          .describe('If true (default), opens the file and scrolls to the highlight.'),
      },
      handler: async ({
        id,
        filePath,
        startLine,
        endLine,
        style,
        label,
        hoverMessage,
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
      description: 'Clear a specific highlight by id, or clear all active highlights.',
      inputSchema: {
        id: z
          .string()
          .optional()
          .describe('Specific highlight id to clear. Omit to clear all highlights.'),
      },
      handler: ({ id }) => {
        if (id) {
          const removed = this.highlights.removeHighlight(id);
          return okResult({ cleared: removed ? 1 : 0, id });
        }
        const count = this.highlights.clearAll();
        return okResult({ cleared: count });
      },
    });

    registry.registerTool({
      name: 'editor_show_diff',
      description:
        'Open a side-by-side diff in VS Code comparing a file against a git ref (e.g. HEAD) or explicit beforeContent, optionally focusing a line.',
      inputSchema: {
        filePath: z.string().describe('Absolute path or workspace-relative path of the current file.'),
        gitRef: z
          .string()
          .optional()
          .describe('Git ref to compare against (e.g. "HEAD", "HEAD~1", "main"). Default is "HEAD" when beforeContent is omitted.'),
        beforeContent: z
          .string()
          .optional()
          .describe('Only when the file is not in a git repository (small files only). Never send in a git repo.'),
        title: z.string().optional().describe('Custom title for the diff editor tab.'),
        focusLine: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('1-based line number to center in the diff view.'),
      },
      handler: async ({ filePath, gitRef, beforeContent, title, focusLine }) => {
        try {
          const rightUri = resolveWorkspacePath(filePath);
          const relPath = toWorkspaceRelativePath(rightUri);

          let leftText: string;
          let refLabel: string;
          if (beforeContent !== undefined) {
            leftText = beforeContent;
            refLabel = 'before';
          } else {
            const requestedRef = gitRef ?? 'HEAD';
            const gitResult = await readFileAtGitRef(rightUri, requestedRef);
            if (gitResult.kind === 'error') {
              return errorResult(gitResult.message);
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
            `diff/${refLabel}/${relPath}${ext ? '' : '.txt'}`,
            leftText
          );

          const diffTitle = title ?? `${path.basename(rightUri.fsPath)} (${refLabel} ↔ current)`;
          await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, diffTitle);

          if (focusLine !== undefined && vscode.window.activeTextEditor) {
            const doc = vscode.window.activeTextEditor.document;
            const range = toLineRange(doc, focusLine, focusLine);
            vscode.window.activeTextEditor.revealRange(
              range,
              vscode.TextEditorRevealType.InCenter
            );
          }

          return okResult({
            diffOpened: true,
            filePath: relPath,
            comparedAgainst: refLabel,
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    });

    registry.registerTool({
      name: 'editor_get_active_context',
      description:
        'Inspect what the user is currently viewing in VS Code: active file, cursor/selection range, selected text, and open tabs.',
      inputSchema: {},
      handler: () => {
        const editor = vscode.window.activeTextEditor;
        const openTabs = vscode.window.tabGroups.all
          .flatMap((group) => group.tabs)
          .map((tab) => {
            const input = tab.input;
            if (input && typeof input === 'object' && 'uri' in input && input.uri instanceof vscode.Uri) {
              return toWorkspaceRelativePath(input.uri);
            }
            return tab.label;
          });

        if (!editor) {
          return okResult({
            activeFile: null,
            openTabs,
          });
        }

        const selection = editor.selection;
        const selectedText = editor.document.getText(selection);

        return okResult({
          activeFile: toWorkspaceRelativePath(editor.document.uri),
          languageId: editor.document.languageId,
          cursorLine: selection.active.line + 1,
          selection: {
            startLine: selection.start.line + 1,
            endLine: selection.end.line + 1,
            text: selectedText.length > 2000 ? `${selectedText.slice(0, 2000)}...` : selectedText,
          },
          openTabs,
        });
      },
    });
  }
}
