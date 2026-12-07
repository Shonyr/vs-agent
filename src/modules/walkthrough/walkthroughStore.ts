import * as vscode from 'vscode';
import {
  computeFileSha1,
  resolveWorkspacePath,
  toWorkspaceRelativePath,
} from '../../core/workspaceUtils.js';
import type { Walkthrough, WalkthroughHistoryEntry, WalkthroughStep } from './types.js';

const HISTORY_STORAGE_KEY = 'vsAgent.walkthroughs.history';
const MAX_HISTORY_ENTRIES = 20;

export interface WalkthroughStateSnapshot {
  walkthrough: Walkthrough | undefined;
  currentStepIndex: number;
  currentStep: WalkthroughStep | undefined;
  inlineValuesEnabled: boolean;
  staleFiles: string[];
  shouldReveal: boolean;
}

export interface WalkthroughHistorySummary {
  entry: WalkthroughHistoryEntry;
  active: boolean;
  staleFiles: string[];
}

function normalizeStepFileKey(filePath: string): string {
  try {
    const uri = resolveWorkspacePath(filePath);
    return toWorkspaceRelativePath(uri);
  } catch {
    return filePath;
  }
}

function computeHashesForSteps(steps: WalkthroughStep[]): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const step of steps) {
    try {
      const uri = resolveWorkspacePath(step.filePath);
      const key = toWorkspaceRelativePath(uri);
      if (hashes[key] !== undefined) {
        continue;
      }
      const hash = computeFileSha1(uri);
      if (hash !== undefined) {
        hashes[key] = hash;
      }
    } catch {
      // Skip unresolvable paths
    }
  }
  return hashes;
}

export function computeStaleFiles(entry: WalkthroughHistoryEntry): string[] {
  const stale: string[] = [];
  const checked = new Set<string>();

  for (const step of entry.walkthrough.steps) {
    let key: string;
    let currentHash: string | undefined;
    try {
      const uri = resolveWorkspacePath(step.filePath);
      key = toWorkspaceRelativePath(uri);
      if (checked.has(key)) {
        continue;
      }
      checked.add(key);
      currentHash = computeFileSha1(uri);
    } catch {
      key = step.filePath;
      if (checked.has(key)) {
        continue;
      }
      checked.add(key);
      currentHash = undefined;
    }

    const savedHash = entry.fileHashes[key];
    if (currentHash === undefined || (savedHash !== undefined && savedHash !== currentHash)) {
      stale.push(key);
    }
  }

  return stale;
}

export class WalkthroughStore implements vscode.Disposable {
  private readonly history = new Map<string, WalkthroughHistoryEntry>();
  private storage: vscode.Memento | undefined;
  private activeId: string | undefined;
  private currentStepIndex = 0;
  private activeStaleFiles: string[] = [];
  private inlineValuesEnabled: boolean;
  private readonly emitter = new vscode.EventEmitter<WalkthroughStateSnapshot>();

  public readonly onDidChange = this.emitter.event;

  constructor() {
    this.inlineValuesEnabled = vscode.workspace
      .getConfiguration('vsAgent')
      .get<boolean>('showInlineVariableValues', true);
  }

  public loadFromStorage(storage: vscode.Memento): void {
    this.storage = storage;
    this.history.clear();
    const saved = storage.get<WalkthroughHistoryEntry[]>(HISTORY_STORAGE_KEY, []);
    if (Array.isArray(saved)) {
      for (const item of saved) {
        if (item?.walkthrough?.id && Array.isArray(item.walkthrough.steps)) {
          this.history.set(item.walkthrough.id, {
            ...item,
            fileHashes: item.fileHashes ?? {},
          });
        }
      }
    }
    // Loaded without activating any walkthrough
    this.activeId = undefined;
    this.currentStepIndex = 0;
    this.activeStaleFiles = [];
    this.emit();
  }

  public getSnapshot(shouldReveal = false): WalkthroughStateSnapshot {
    const entry = this.activeId ? this.history.get(this.activeId) : undefined;
    const wt = entry?.walkthrough;
    const step = wt ? wt.steps[this.currentStepIndex] : undefined;
    return {
      walkthrough: wt,
      currentStepIndex: this.currentStepIndex,
      currentStep: step,
      inlineValuesEnabled: this.inlineValuesEnabled,
      staleFiles: this.activeStaleFiles,
      shouldReveal,
    };
  }

  public isStepFileStale(step: WalkthroughStep): boolean {
    if (this.activeStaleFiles.length === 0) {
      return false;
    }
    const key = normalizeStepFileKey(step.filePath);
    return this.activeStaleFiles.includes(key);
  }

  public listHistory(): WalkthroughHistorySummary[] {
    const entries = Array.from(this.history.values()).sort(
      (a, b) => b.lastOpenedAt - a.lastOpenedAt
    );
    return entries.map((entry) => ({
      entry,
      active: entry.walkthrough.id === this.activeId,
      staleFiles: computeStaleFiles(entry),
    }));
  }

  public setWalkthrough(wt: Walkthrough, initialStepIndex = 0): WalkthroughStateSnapshot {
    const now = Date.now();
    const clampedIndex = Math.min(
      Math.max(0, initialStepIndex),
      Math.max(0, wt.steps.length - 1)
    );
    const entry: WalkthroughHistoryEntry = {
      walkthrough: wt,
      createdAt: wt.createdAt || now,
      lastOpenedAt: now,
      lastStepIndex: clampedIndex,
      fileHashes: computeHashesForSteps(wt.steps),
    };

    this.history.set(wt.id, entry);
    this.pruneHistory();

    this.activeId = wt.id;
    this.currentStepIndex = clampedIndex;
    this.activeStaleFiles = [];
    this.persist();
    return this.emit(true);
  }

  public openFromHistory(
    id: string,
    stepIndex?: number
  ): { snapshot: WalkthroughStateSnapshot; staleFiles: string[] } | undefined {
    const entry = this.history.get(id);
    if (!entry || entry.walkthrough.steps.length === 0) {
      return undefined;
    }

    const targetIndex = stepIndex !== undefined ? stepIndex : entry.lastStepIndex;
    const clampedIndex = Math.min(
      Math.max(0, targetIndex),
      Math.max(0, entry.walkthrough.steps.length - 1)
    );
    const staleFiles = computeStaleFiles(entry);

    entry.lastOpenedAt = Date.now();
    entry.lastStepIndex = clampedIndex;

    this.activeId = id;
    this.currentStepIndex = clampedIndex;
    this.activeStaleFiles = staleFiles;
    this.persist();
    const snapshot = this.emit(true);
    return { snapshot, staleFiles };
  }

  public deleteFromHistory(id: string): boolean {
    const existed = this.history.delete(id);
    if (!existed) {
      return false;
    }
    if (this.activeId === id) {
      this.activeId = undefined;
      this.currentStepIndex = 0;
      this.activeStaleFiles = [];
    }
    this.persist();
    this.emit();
    return true;
  }

  public clearHistory(): number {
    const count = this.history.size;
    this.history.clear();
    this.activeId = undefined;
    this.currentStepIndex = 0;
    this.activeStaleFiles = [];
    this.persist();
    this.emit();
    return count;
  }

  public goToStep(index: number): WalkthroughStateSnapshot | undefined {
    const entry = this.activeId ? this.history.get(this.activeId) : undefined;
    if (!entry || entry.walkthrough.steps.length === 0) {
      return undefined;
    }
    this.currentStepIndex = Math.min(Math.max(0, index), entry.walkthrough.steps.length - 1);
    entry.lastStepIndex = this.currentStepIndex;
    entry.lastOpenedAt = Date.now();
    this.persist();
    return this.emit(true);
  }

  public nextStep(): WalkthroughStateSnapshot | undefined {
    const entry = this.activeId ? this.history.get(this.activeId) : undefined;
    if (!entry || entry.walkthrough.steps.length === 0) {
      return undefined;
    }
    if (this.currentStepIndex < entry.walkthrough.steps.length - 1) {
      this.currentStepIndex++;
    }
    entry.lastStepIndex = this.currentStepIndex;
    entry.lastOpenedAt = Date.now();
    this.persist();
    return this.emit(true);
  }

  public previousStep(): WalkthroughStateSnapshot | undefined {
    const entry = this.activeId ? this.history.get(this.activeId) : undefined;
    if (!entry || entry.walkthrough.steps.length === 0) {
      return undefined;
    }
    if (this.currentStepIndex > 0) {
      this.currentStepIndex--;
    }
    entry.lastStepIndex = this.currentStepIndex;
    entry.lastOpenedAt = Date.now();
    this.persist();
    return this.emit(true);
  }

  public updateStep(
    stepIndex: number,
    patch: Partial<WalkthroughStep>,
    scenario?: string
  ): WalkthroughStateSnapshot | undefined {
    const entry = this.activeId ? this.history.get(this.activeId) : undefined;
    if (!entry || stepIndex < 0 || stepIndex >= entry.walkthrough.steps.length) {
      return undefined;
    }
    const updatedStep: WalkthroughStep = {
      ...entry.walkthrough.steps[stepIndex],
      ...patch,
    };
    entry.walkthrough.steps[stepIndex] = updatedStep;
    if (scenario !== undefined) {
      entry.walkthrough.scenario = scenario;
    }

    // Recompute hash for the updated step's file
    try {
      const uri = resolveWorkspacePath(updatedStep.filePath);
      const key = toWorkspaceRelativePath(uri);
      const hash = computeFileSha1(uri);
      if (hash !== undefined) {
        entry.fileHashes[key] = hash;
      }
    } catch {
      // Ignore unresolvable path
    }

    entry.lastOpenedAt = Date.now();
    this.activeStaleFiles = computeStaleFiles(entry);
    this.persist();
    return this.emit();
  }

  public toggleInlineValues(): WalkthroughStateSnapshot {
    this.inlineValuesEnabled = !this.inlineValuesEnabled;
    return this.emit();
  }

  public closeActive(): WalkthroughStateSnapshot {
    const entry = this.activeId ? this.history.get(this.activeId) : undefined;
    if (entry) {
      entry.lastStepIndex = this.currentStepIndex;
      entry.lastOpenedAt = Date.now();
      this.persist();
    }
    this.activeId = undefined;
    this.currentStepIndex = 0;
    this.activeStaleFiles = [];
    return this.emit();
  }

  private pruneHistory(): void {
    if (this.history.size <= MAX_HISTORY_ENTRIES) {
      return;
    }
    const sorted = Array.from(this.history.values()).sort(
      (a, b) => b.lastOpenedAt - a.lastOpenedAt
    );
    const keepIds = new Set(sorted.slice(0, MAX_HISTORY_ENTRIES).map((e) => e.walkthrough.id));
    for (const id of Array.from(this.history.keys())) {
      if (!keepIds.has(id)) {
        this.history.delete(id);
      }
    }
  }

  private persist(): void {
    if (!this.storage) {
      return;
    }
    const items = Array.from(this.history.values()).sort(
      (a, b) => b.lastOpenedAt - a.lastOpenedAt
    );
    void this.storage.update(HISTORY_STORAGE_KEY, items);
  }

  private emit(shouldReveal = false): WalkthroughStateSnapshot {
    const snap = this.getSnapshot(shouldReveal);
    void vscode.commands.executeCommand(
      'setContext',
      'vsAgent.walkthroughActive',
      snap.walkthrough !== undefined
    );
    void vscode.commands.executeCommand(
      'setContext',
      'vsAgent.walkthrough.stepHasDiff',
      snap.currentStep?.diff !== undefined
    );
    this.emitter.fire(snap);
    return snap;
  }

  public dispose(): void {
    this.emitter.dispose();
  }
}
