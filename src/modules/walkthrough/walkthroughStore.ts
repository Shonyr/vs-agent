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

export interface StaleState {
  staleFiles: string[];
  staleStepIndices: Set<number>;
}

function resolveStepFileHash(filePath: string): { key: string; hash: string | undefined } {
  try {
    const uri = resolveWorkspacePath(filePath);
    const key = toWorkspaceRelativePath(uri);
    const hash = computeFileSha1(uri);
    return { key, hash };
  } catch {
    return { key: filePath, hash: undefined };
  }
}

function computeHashesForSteps(steps: WalkthroughStep[]): {
  fileHashes: Record<string, string>;
  stepHashes: (string | undefined)[];
} {
  const fileHashes: Record<string, string> = {};
  const cache = new Map<string, { key: string; hash: string | undefined }>();
  const stepHashes: (string | undefined)[] = [];

  for (const step of steps) {
    let resolved = cache.get(step.filePath);
    if (!resolved) {
      resolved = resolveStepFileHash(step.filePath);
      cache.set(step.filePath, resolved);
    }
    if (resolved.hash !== undefined) {
      fileHashes[resolved.key] = resolved.hash;
    }
    stepHashes.push(resolved.hash);
  }

  return { fileHashes, stepHashes };
}

export function computeStaleState(entry: WalkthroughHistoryEntry): StaleState {
  const staleFiles: string[] = [];
  const staleFileSet = new Set<string>();
  const staleStepIndices = new Set<number>();
  const cache = new Map<string, { key: string; hash: string | undefined }>();

  for (let i = 0; i < entry.walkthrough.steps.length; i++) {
    const step = entry.walkthrough.steps[i];
    let resolved = cache.get(step.filePath);
    if (!resolved) {
      resolved = resolveStepFileHash(step.filePath);
      cache.set(step.filePath, resolved);
    }

    const { key, hash: currentHash } = resolved;
    const savedHash =
      entry.stepHashes !== undefined ? entry.stepHashes[i] : entry.fileHashes[key];

    if (currentHash === undefined || (savedHash !== undefined && savedHash !== currentHash)) {
      staleStepIndices.add(i);
      if (!staleFileSet.has(key)) {
        staleFileSet.add(key);
        staleFiles.push(key);
      }
    }
  }

  return { staleFiles, staleStepIndices };
}

export function computeStaleFiles(entry: WalkthroughHistoryEntry): string[] {
  return computeStaleState(entry).staleFiles;
}

export class WalkthroughStore implements vscode.Disposable {
  private readonly history = new Map<string, WalkthroughHistoryEntry>();
  private storage: vscode.Memento | undefined;
  private activeId: string | undefined;
  private currentStepIndex = 0;
  private activeStaleFiles: string[] = [];
  private activeStaleStepIndices = new Set<number>();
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
            stepHashes: Array.isArray(item.stepHashes) ? item.stepHashes : undefined,
          });
        }
      }
    }
    // Loaded without activating any walkthrough
    this.activeId = undefined;
    this.currentStepIndex = 0;
    this.activeStaleFiles = [];
    this.activeStaleStepIndices = new Set();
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

  public isStepStale(stepIndex: number): boolean {
    return this.activeStaleStepIndices.has(stepIndex);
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
    const { fileHashes, stepHashes } = computeHashesForSteps(wt.steps);
    const entry: WalkthroughHistoryEntry = {
      walkthrough: wt,
      createdAt: wt.createdAt || now,
      lastOpenedAt: now,
      lastStepIndex: clampedIndex,
      fileHashes,
      stepHashes,
    };

    this.history.set(wt.id, entry);
    this.pruneHistory();

    this.activeId = wt.id;
    this.currentStepIndex = clampedIndex;
    const staleState = computeStaleState(entry);
    this.activeStaleFiles = staleState.staleFiles;
    this.activeStaleStepIndices = staleState.staleStepIndices;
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
    const staleState = computeStaleState(entry);

    entry.lastOpenedAt = Date.now();
    entry.lastStepIndex = clampedIndex;

    this.activeId = id;
    this.currentStepIndex = clampedIndex;
    this.activeStaleFiles = staleState.staleFiles;
    this.activeStaleStepIndices = staleState.staleStepIndices;
    this.persist();
    const snapshot = this.emit(true);
    return { snapshot, staleFiles: staleState.staleFiles };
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
      this.activeStaleStepIndices = new Set();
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
    this.activeStaleStepIndices = new Set();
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

    // Backfill granular per-step hashes from fileHashes for legacy saved entries
    if (!entry.stepHashes || entry.stepHashes.length !== entry.walkthrough.steps.length) {
      entry.stepHashes = entry.walkthrough.steps.map((s) => {
        try {
          const key = toWorkspaceRelativePath(resolveWorkspacePath(s.filePath));
          return entry.fileHashes[key];
        } catch {
          return entry.fileHashes[s.filePath];
        }
      });
    }

    const updatedStep: WalkthroughStep = {
      ...entry.walkthrough.steps[stepIndex],
      ...patch,
    };
    entry.walkthrough.steps[stepIndex] = updatedStep;
    if (scenario !== undefined) {
      entry.walkthrough.scenario = scenario;
    }

    // Update only this step's hash so other stale steps in the same file stay flagged
    const { hash: updatedHash } = resolveStepFileHash(updatedStep.filePath);
    entry.stepHashes[stepIndex] = updatedHash;

    // Keep fileHashes clean by pruning keys no longer referenced by any step
    const activeKeys = new Set<string>();
    for (let i = 0; i < entry.walkthrough.steps.length; i++) {
      const s = entry.walkthrough.steps[i];
      let key = s.filePath;
      try {
        key = toWorkspaceRelativePath(resolveWorkspacePath(s.filePath));
      } catch {
        // Use raw filePath
      }
      activeKeys.add(key);
      if (entry.fileHashes[key] === undefined && entry.stepHashes[i] !== undefined) {
        entry.fileHashes[key] = entry.stepHashes[i]!;
      }
    }
    for (const key of Object.keys(entry.fileHashes)) {
      if (!activeKeys.has(key)) {
        delete entry.fileHashes[key];
      }
    }

    entry.lastOpenedAt = Date.now();
    const staleState = computeStaleState(entry);
    this.activeStaleFiles = staleState.staleFiles;
    this.activeStaleStepIndices = staleState.staleStepIndices;
    this.persist();

    const locationChanged =
      stepIndex === this.currentStepIndex &&
      (patch.filePath !== undefined ||
        patch.startLine !== undefined ||
        patch.endLine !== undefined);
    return this.emit(locationChanged);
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
    this.activeStaleStepIndices = new Set();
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
