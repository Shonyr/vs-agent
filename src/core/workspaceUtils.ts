import * as vscode from 'vscode';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';

import { extractFallbackSymbols } from '../modules/walkthrough/walkthroughHelpers.js';

const execFileAsync = promisify(execFile);

export function getPrimaryWorkspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function normalizePathForCompare(p: string): string {
  const resolved = path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathInsideFolder(targetPath: string, folderPath: string): boolean {
  const target = normalizePathForCompare(targetPath);
  const folder = normalizePathForCompare(folderPath);
  return target === folder || target.startsWith(`${folder}${path.sep}`);
}

function assertAllowedPath(resolvedPath: string): void {
  const allowOutside = vscode.workspace
    .getConfiguration('vsAgent')
    .get<boolean>('allowOutsideWorkspace', false);
  if (allowOutside) {
    return;
  }

  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 0) {
    return;
  }

  const insideAny = folders.some((f) => isPathInsideFolder(resolvedPath, f.uri.fsPath));
  if (!insideAny) {
    throw new Error(
      `Path "${resolvedPath}" is outside the open workspace folder(s). Add the folder to the workspace or enable "vsAgent.allowOutsideWorkspace".`
    );
  }
}

/**
 * Resolves either an absolute path or a path relative to any open workspace folder
 * (supporting multi-root workspaces, including "<folderName>/..." prefixes).
 */
export function resolveWorkspacePath(filePath: string): vscode.Uri {
  if (path.isAbsolute(filePath)) {
    const resolved = path.resolve(filePath);
    assertAllowedPath(resolved);
    return vscode.Uri.file(resolved);
  }

  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 0) {
    throw new Error(`Cannot resolve relative path "${filePath}": no workspace folder is open.`);
  }

  // 1. Support "<folderName>/relative/path" in multi-root workspaces
  const normalizedInput = filePath.replace(/\\/g, '/');
  const slashIdx = normalizedInput.indexOf('/');
  if (slashIdx > 0 && folders.length > 1) {
    const firstSegment = normalizedInput.slice(0, slashIdx);
    const rest = normalizedInput.slice(slashIdx + 1);
    const namedFolder = folders.find((f) =>
      process.platform === 'win32'
        ? f.name.toLowerCase() === firstSegment.toLowerCase()
        : f.name === firstSegment
    );
    if (namedFolder) {
      const candidate = path.resolve(namedFolder.uri.fsPath, rest);
      assertAllowedPath(candidate);
      return vscode.Uri.file(candidate);
    }
  }

  // 2. Check each workspace folder for an existing file
  for (const folder of folders) {
    const candidate = path.resolve(folder.uri.fsPath, filePath);
    if (fs.existsSync(candidate)) {
      assertAllowedPath(candidate);
      return vscode.Uri.file(candidate);
    }
  }

  // 3. Fallback to first workspace folder (e.g. for not-yet-created files)
  const fallback = path.resolve(folders[0].uri.fsPath, filePath);
  assertAllowedPath(fallback);
  return vscode.Uri.file(fallback);
}

/**
 * Returns a workspace-relative path, including the folder prefix in multi-root workspaces
 * so identical relative paths across different roots do not collide.
 */
export function toWorkspaceRelativePath(uri: vscode.Uri): string {
  const multiRoot = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
  return vscode.workspace.asRelativePath(uri, multiRoot);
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
 * validating the ref, working in monorepo subfolders, and forcing English git output.
 */
export async function readFileAtGitRef(
  fileUri: vscode.Uri,
  gitRef: string
): Promise<GitFileResult> {
  const trimmedRef = gitRef.trim();
  if (!trimmedRef || trimmedRef.startsWith('-') || /[\s\0]/.test(trimmedRef)) {
    return {
      kind: 'error',
      message: `Invalid git ref "${gitRef}". Refs cannot be empty, contain whitespace, or start with "-".`,
    };
  }

  const fileDir = path.dirname(fileUri.fsPath);
  const cwd = fs.existsSync(fileDir)
    ? fileDir
    : (vscode.workspace.getWorkspaceFolder(fileUri)?.uri.fsPath ?? fileDir);
  const gitEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' };

  let repoRoot: string;
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      env: gitEnv,
      windowsHide: true,
    });
    repoRoot = stdout.trim();
  } catch (err: unknown) {
    const execErr = err as NodeJS.ErrnoException & { stderr?: string };
    if (execErr.code === 'ENOENT') {
      return { kind: 'error', message: 'git is not installed or not available on PATH.' };
    }
    const stderr = (execErr.stderr ?? execErr.message ?? '').trim();
    if (stderr.toLowerCase().includes('not a git repository')) {
      return { kind: 'error', message: 'This folder is not inside a git repository.' };
    }
    return { kind: 'error', message: stderr || 'Failed to locate git repository root.' };
  }

  const relPath = path.relative(repoRoot, fileUri.fsPath).split(path.sep).join('/');

  try {
    const { stdout } = await execFileAsync('git', ['show', '--end-of-options', `${trimmedRef}:${relPath}`], {
      cwd: repoRoot,
      env: gitEnv,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
    });
    return { kind: 'found', content: stdout };
  } catch (err: unknown) {
    const execErr = err as NodeJS.ErrnoException & { stderr?: string };
    const stderr = (execErr.stderr ?? execErr.message ?? '').trim();
    const lower = stderr.toLowerCase();

    if (
      lower.includes('invalid object name') ||
      lower.includes('unknown revision') ||
      lower.includes('bad revision') ||
      lower.includes('ambiguous argument')
    ) {
      return { kind: 'error', message: `Invalid git ref "${trimmedRef}": ${stderr}` };
    }
    if (
      lower.includes('does not exist in') ||
      lower.includes('exists on disk, but not in')
    ) {
      return { kind: 'new-file' };
    }

    return {
      kind: 'error',
      message: stderr || `git show ${trimmedRef}:${relPath} failed.`,
    };
  }
}

/**
 * Counts lines in a text string, matching VS Code's TextDocument.lineCount semantics
 * (empty string = 1 line).
 */
export function countTextLines(text: string): number {
  return text.split(/\r\n|\r|\n/).length;
}

/**
 * Returns the lines of a file (preferring an already-open VS Code document so unsaved
 * edits are reflected), or undefined if the path does not exist or is not a file.
 */
export function getFileLines(fileUri: vscode.Uri): string[] | undefined {
  const targetKey = normalizePathForCompare(fileUri.fsPath);
  const openDoc = vscode.workspace.textDocuments.find(
    (doc) => doc.uri.scheme === 'file' && normalizePathForCompare(doc.uri.fsPath) === targetKey
  );
  if (openDoc) {
    return openDoc.getText().split(/\r\n|\r|\n/);
  }

  try {
    const stat = fs.statSync(fileUri.fsPath);
    if (!stat.isFile()) {
      return undefined;
    }
    return fs.readFileSync(fileUri.fsPath, 'utf8').split(/\r\n|\r|\n/);
  } catch {
    return undefined;
  }
}

/**
 * Returns the line count of a file (preferring an already-open VS Code document
 * so unsaved edits are reflected), or undefined if the path does not exist or is not a file.
 */
export function getFileLineCount(fileUri: vscode.Uri): number | undefined {
  const lines = getFileLines(fileUri);
  return lines?.length;
}

export interface DocumentFlatSymbol {
  name: string;
  qualifiedName: string;
  startLine: number;
  endLine: number;
}

function isDocumentSymbol(
  item: vscode.DocumentSymbol | vscode.SymbolInformation
): item is vscode.DocumentSymbol {
  return 'range' in item && 'selectionRange' in item;
}

function collectDocumentSymbols(
  symbols: vscode.DocumentSymbol[],
  prefix: string,
  out: DocumentFlatSymbol[]
): void {
  for (const sym of symbols) {
    const qualifiedName = prefix ? `${prefix}.${sym.name}` : sym.name;
    out.push({
      name: sym.name,
      qualifiedName,
      startLine: sym.range.start.line + 1,
      endLine: sym.range.end.line + 1,
    });
    if (sym.children && sym.children.length > 0) {
      collectDocumentSymbols(sym.children, qualifiedName, out);
    }
  }
}

/**
 * Queries VS Code's warm DocumentSymbolProvider (LSP) for a file and returns a flat list
 * of 1-based symbol ranges. Falls back to lightweight regex extraction for legacy
 * languages without an LSP (VB6/VBA and SQL).
 */
export async function getDocumentFlatSymbols(uri: vscode.Uri): Promise<DocumentFlatSymbol[]> {
  try {
    await vscode.workspace.openTextDocument(uri);
    const raw = await vscode.commands.executeCommand<
      (vscode.DocumentSymbol | vscode.SymbolInformation)[] | undefined
    >('vscode.executeDocumentSymbolProvider', uri);
    if (Array.isArray(raw) && raw.length > 0) {
      const out: DocumentFlatSymbol[] = [];
      if (isDocumentSymbol(raw[0])) {
        collectDocumentSymbols(raw as vscode.DocumentSymbol[], '', out);
      } else {
        for (const info of raw as vscode.SymbolInformation[]) {
          const qualifiedName = info.containerName
            ? `${info.containerName}.${info.name}`
            : info.name;
          out.push({
            name: info.name,
            qualifiedName,
            startLine: info.location.range.start.line + 1,
            endLine: info.location.range.end.line + 1,
          });
        }
      }
      return out;
    }
  } catch {
    // Fall through to legacy regex fallback
  }

  const lines = getFileLines(uri);
  return lines ? extractFallbackSymbols(uri.fsPath, lines) : [];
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
