import * as vscode from 'vscode';
import * as path from 'path';
import {
  readFileAtGitRef,
  resolveWorkspacePath,
  toLineRange,
  toWorkspaceRelativePath,
} from './workspaceUtils.js';
import { VirtualContentProvider } from './virtualContent.js';

export interface OpenDiffOptions {
  filePath: string;
  gitRef?: string;
  beforeContent?: string;
  title?: string | ((refLabel: string, fileName: string) => string);
  virtualKeyPrefix?: string;
  focusRange?: { startLine: number; endLine?: number };
  onBeforeOpen?: () => void;
  /** Editor column for the diff; defaults to the active group. */
  viewColumn?: vscode.ViewColumn;
}

export type OpenDiffResult =
  | { ok: true; filePath: string; comparedAgainst: string }
  | { ok: false; message: string };

export class DiffService {
  constructor(private readonly virtualContent: VirtualContentProvider) {}

  public async openDiff(options: OpenDiffOptions): Promise<OpenDiffResult> {
    try {
      const rightUri = resolveWorkspacePath(options.filePath);
      const relPath = toWorkspaceRelativePath(rightUri);

      let leftText: string;
      let refLabel: string;
      if (options.beforeContent !== undefined) {
        leftText = options.beforeContent;
        refLabel = 'before';
      } else {
        const requestedRef = options.gitRef ?? 'HEAD';
        const gitResult = await readFileAtGitRef(rightUri, requestedRef);
        if (gitResult.kind === 'error') {
          return { ok: false, message: gitResult.message };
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
      const keyPrefix = options.virtualKeyPrefix ?? `diff/${refLabel}`;
      const leftUri = this.virtualContent.setContent(
        `${keyPrefix}/${relPath}${ext ? '' : '.txt'}`,
        leftText
      );

      options.onBeforeOpen?.();

      const fileName = path.basename(rightUri.fsPath);
      const diffTitle =
        typeof options.title === 'function'
          ? options.title(refLabel, fileName)
          : (options.title ?? `${fileName} (${refLabel} ↔ current)`);
      await vscode.commands.executeCommand(
        'vscode.diff',
        leftUri,
        rightUri,
        diffTitle,
        options.viewColumn !== undefined ? { viewColumn: options.viewColumn } : undefined
      );

      if (options.focusRange && vscode.window.activeTextEditor) {
        const doc = vscode.window.activeTextEditor.document;
        const range = toLineRange(
          doc,
          options.focusRange.startLine,
          options.focusRange.endLine ?? options.focusRange.startLine
        );
        vscode.window.activeTextEditor.revealRange(
          range,
          vscode.TextEditorRevealType.InCenter
        );
      }

      return {
        ok: true,
        filePath: relPath,
        comparedAgainst: refLabel,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async openVirtualDocument(
    key: string,
    content: string,
    viewColumn: vscode.ViewColumn = vscode.ViewColumn.Beside
  ): Promise<void> {
    const uri = this.virtualContent.setContent(key, content);
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc, {
      viewColumn,
      preview: true,
      preserveFocus: false,
    });
  }

  public async openVirtualDiff(
    leftKey: string,
    leftContent: string,
    rightKey: string,
    rightContent: string,
    title: string,
    viewColumn: vscode.ViewColumn = vscode.ViewColumn.Beside
  ): Promise<void> {
    const leftUri = this.virtualContent.setContent(leftKey, leftContent);
    const rightUri = this.virtualContent.setContent(rightKey, rightContent);
    await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, title, {
      viewColumn,
      preview: true,
    });
  }
}
