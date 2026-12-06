import * as vscode from 'vscode';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export function getPrimaryWorkspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

/**
 * Resolves either an absolute path or a path relative to the first workspace folder.
 */
export function resolveWorkspacePath(filePath: string): vscode.Uri {
  if (path.isAbsolute(filePath)) {
    return vscode.Uri.file(filePath);
  }
  const root = getPrimaryWorkspaceRoot();
  if (!root) {
    throw new Error(`Cannot resolve relative path "${filePath}": no workspace folder is open.`);
  }
  return vscode.Uri.file(path.resolve(root, filePath));
}

export function toWorkspaceRelativePath(uri: vscode.Uri): string {
  return vscode.workspace.asRelativePath(uri, false);
}

/**
 * Converts 1-based line numbers into a clamped 0-based vscode.Range covering full lines.
 */
export function toLineRange(
  document: vscode.TextDocument,
  startLine: number,
  endLine?: number
): vscode.Range {
  const maxLine = Math.max(0, document.lineCount - 1);
  const s = Math.min(Math.max(0, startLine - 1), maxLine);
  const e = Math.min(Math.max(s, (endLine ?? startLine) - 1), maxLine);
  const endChar = document.lineAt(e).text.length;
  return new vscode.Range(s, 0, e, endChar);
}

export type GitFileResult =
  | { kind: 'found'; content: string }
  | { kind: 'new-file' }
  | { kind: 'error'; message: string };

/**
 * Reads a file's contents at a given git ref (e.g. "HEAD", "HEAD~1", "main"),
 * distinguishing between a genuinely new file in a valid repo/ref vs. git errors.
 */
export async function readFileAtGitRef(
  fileUri: vscode.Uri,
  gitRef: string
): Promise<GitFileResult> {
  const folder = vscode.workspace.getWorkspaceFolder(fileUri);
  const cwd = folder?.uri.fsPath ?? path.dirname(fileUri.fsPath);
  const relPath = path.relative(cwd, fileUri.fsPath).split(path.sep).join('/');

  try {
    const { stdout } = await execFileAsync('git', ['show', `${gitRef}:${relPath}`], {
      cwd,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
    });
    return { kind: 'found', content: stdout };
  } catch (err: unknown) {
    const execErr = err as NodeJS.ErrnoException & { stderr?: string };
    if (execErr.code === 'ENOENT') {
      return { kind: 'error', message: 'git is not installed or not available on PATH.' };
    }

    const stderr = (execErr.stderr ?? execErr.message ?? '').trim();
    const lower = stderr.toLowerCase();

    if (lower.includes('not a git repository')) {
      return { kind: 'error', message: 'This folder is not inside a git repository.' };
    }
    if (
      lower.includes('invalid object name') ||
      lower.includes('unknown revision') ||
      lower.includes('bad revision') ||
      lower.includes('ambiguous argument')
    ) {
      return { kind: 'error', message: `Invalid git ref "${gitRef}": ${stderr}` };
    }
    if (
      lower.includes('does not exist in') ||
      lower.includes('exists on disk, but not in')
    ) {
      return { kind: 'new-file' };
    }

    return {
      kind: 'error',
      message: stderr || `git show ${gitRef}:${relPath} failed.`,
    };
  }
}

/**
 * Computes the SHA-1 hex hash of a file on disk, or undefined if unreadable/missing.
 */
export function computeFileSha1(fileUri: vscode.Uri): string | undefined {
  try {
    const data = fs.readFileSync(fileUri.fsPath);
    return crypto.createHash('sha1').update(data).digest('hex');
  } catch {
    return undefined;
  }
}

