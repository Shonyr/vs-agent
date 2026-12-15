import type {
  Walkthrough,
  WalkthroughPane,
  WalkthroughStage,
  WalkthroughStep,
} from './types.js';

export interface StepLocationInfo {
  ok: boolean;
  relPath?: string;
  lineCount?: number;
  lines?: string[];
  error?: string;
}

export interface FlatSymbol {
  name: string;
  qualifiedName: string;
  startLine: number;
  endLine: number;
}

export interface CompactStepSummary {
  title: string;
  filePath: string;
  symbol?: string;
  stageId?: string;
  pane?: string;
  startLine: number;
  endLine: number;
  badge?: string;
  calloutCount?: number;
  hasDiff?: boolean;
  variableCount?: number;
}

export interface ResolvedStageContext {
  stage: WalkthroughStage;
  stageNumber: number;
  totalStages: number;
  isFirstStepOfStage: boolean;
}

export interface PaneSlotStep {
  slot: number;
  paneId: string;
  label: string;
  colorIndex: number;
  stepIndex: number;
  isActive: boolean;
}

export interface PanePillState {
  paneId: string;
  label: string;
  colorIndex: number;
  slot: number;
  status: 'active' | 'visible' | 'hidden';
  isVisible: boolean;
  lastStepIndex?: number;
  firstStepIndex?: number;
}

export interface MultiPaneViewState {
  enabled: boolean;
  visibleSlotCount: number;
  activePaneId?: string;
  activeSlot: number;
  slotSteps: PaneSlotStep[];
  panePills: PanePillState[];
}

function stripSignature(name: string): string {
  const idx = name.indexOf('(');
  return (idx >= 0 ? name.slice(0, idx) : name).trim();
}

function normalizeSymbolQuery(query: string): string {
  return query
    .trim()
    .replace(/\(\s*\)$/, '')
    .replace(/::|#/g, '.');
}

function normalizeQualified(qualifiedName: string): string {
  return qualifiedName
    .split('.')
    .map((part) => stripSignature(part))
    .join('.');
}

/**
 * Finds the best matching symbol range for a query like "DiffService.openDiff",
 * "openDiff", "openDiff()", or "DiffService::openDiff".
 * Strips parameter lists (e.g. Java/C++/C# "openDiff(OpenDiffOptions)") for matching.
 */
export function findSymbolRange(
  symbols: FlatSymbol[],
  query: string
): FlatSymbol | undefined {
  const normalized = normalizeSymbolQuery(query);
  if (!normalized || symbols.length === 0) {
    return undefined;
  }

  const prepared = symbols.map((sym) => ({
    sym,
    name: stripSignature(sym.name),
    qualified: normalizeQualified(sym.qualifiedName),
  }));

  const matchBy = (caseInsensitive: boolean): FlatSymbol | undefined => {
    const q = caseInsensitive ? normalized.toLowerCase() : normalized;
    const norm = (s: string) => (caseInsensitive ? s.toLowerCase() : s);

    // 1. Exact qualified name (e.g. "DiffService.openDiff")
    const exactQualified = prepared.find((p) => norm(p.qualified) === q);
    if (exactQualified) {
      return exactQualified.sym;
    }

    // 2. Qualified suffix (e.g. query "DiffService.openDiff" matching "mod.DiffService.openDiff")
    const suffix = `.${q}`;
    const suffixMatch = prepared.find((p) => norm(p.qualified).endsWith(suffix));
    if (suffixMatch) {
      return suffixMatch.sym;
    }

    // 3. Exact base symbol name (e.g. "validateStepLocation")
    if (!q.includes('.')) {
      const exactName = prepared.find((p) => norm(p.name) === q);
      if (exactName) {
        return exactName.sym;
      }
    }

    return undefined;
  };

  return matchBy(false) ?? matchBy(true);
}

function findNearestCodeLine(
  lines: string[],
  targetLine: number,
  preferDirection: 'down' | 'up',
  maxDistance = 5
): { line: number; preview: string } | undefined {
  const formatPreview = (idx: number): { line: number; preview: string } => {
    const trimmed = lines[idx].trim();
    const preview = trimmed.length > 50 ? `${trimmed.slice(0, 50)}...` : trimmed;
    return { line: idx + 1, preview };
  };

  const baseIdx = targetLine - 1;
  for (let delta = 1; delta <= maxDistance; delta++) {
    const first = preferDirection === 'down' ? baseIdx + delta : baseIdx - delta;
    const second = preferDirection === 'down' ? baseIdx - delta : baseIdx + delta;

    if (first >= 0 && first < lines.length && lines[first].trim() !== '') {
      return formatPreview(first);
    }
    if (second >= 0 && second < lines.length && lines[second].trim() !== '') {
      return formatPreview(second);
    }
  }
  return undefined;
}

export function validateStepLocation(
  step: WalkthroughStep,
  stepNumber: number,
  inspectFile: (filePath: string) => StepLocationInfo
): string[] {
  const warnings: string[] = [];

  if (step.endLine !== undefined && step.endLine < step.startLine) {
    warnings.push(
      `Step ${stepNumber}: endLine (${step.endLine}) is less than startLine (${step.startLine}).`
    );
  }

  const info = inspectFile(step.filePath);
  if (!info.ok || info.lineCount === undefined) {
    warnings.push(
      `Step ${stepNumber}: ${info.error ?? `file not found (${step.filePath})`}.`
    );
    return warnings;
  }

  const label = info.relPath ?? step.filePath;
  const { lineCount, lines } = info;

  if (step.startLine > lineCount) {
    warnings.push(
      `Step ${stepNumber}: startLine (${step.startLine}) exceeds line count (${lineCount}) in ${label}.`
    );
  } else {
    if (step.endLine !== undefined && step.endLine > lineCount) {
      warnings.push(
        `Step ${stepNumber}: endLine (${step.endLine}) exceeds line count (${lineCount}) in ${label}.`
      );
    }

    if (lines) {
      if (lines[step.startLine - 1]?.trim() === '') {
        const near = findNearestCodeLine(lines, step.startLine, 'down');
        const hint = near ? ` (nearest code: L${near.line} "${near.preview}")` : '';
        warnings.push(
          `Step ${stepNumber}: startLine (${step.startLine}) is blank in ${label}${hint}.`
        );
      }
      if (
        step.endLine !== undefined &&
        step.endLine !== step.startLine &&
        step.endLine <= lineCount &&
        lines[step.endLine - 1]?.trim() === ''
      ) {
        const near = findNearestCodeLine(lines, step.endLine, 'up');
        const hint = near ? ` (nearest code: L${near.line} "${near.preview}")` : '';
        warnings.push(
          `Step ${stepNumber}: endLine (${step.endLine}) is blank in ${label}${hint}.`
        );
      }
    }
  }

  for (const v of step.variables ?? []) {
    if (v.line !== undefined && v.line > lineCount) {
      warnings.push(
        `Step ${stepNumber}: variable "${v.name}" line (${v.line}) exceeds line count (${lineCount}) in ${label}.`
      );
    }
  }

  for (let i = 0; i < (step.callouts ?? []).length; i++) {
    const c = step.callouts![i];
    if (c.endLine !== undefined && c.endLine < c.startLine) {
      warnings.push(
        `Step ${stepNumber}: callout "${c.label}" endLine (${c.endLine}) is less than startLine (${c.startLine}).`
      );
    }
    if (c.startLine > lineCount) {
      warnings.push(
        `Step ${stepNumber}: callout "${c.label}" startLine (${c.startLine}) exceeds line count (${lineCount}) in ${label}.`
      );
    } else if (c.endLine !== undefined && c.endLine > lineCount) {
      warnings.push(
        `Step ${stepNumber}: callout "${c.label}" endLine (${c.endLine}) exceeds line count (${lineCount}) in ${label}.`
      );
    }
  }

  return warnings;
}

export function summarizeStep(step: WalkthroughStep): CompactStepSummary {
  const summary: CompactStepSummary = {
    title: step.title,
    filePath: step.filePath,
    ...(step.symbol ? { symbol: step.symbol } : {}),
    ...(step.stageId ? { stageId: step.stageId } : {}),
    ...(step.pane ? { pane: step.pane } : {}),
    startLine: step.startLine,
    endLine: step.endLine ?? step.startLine,
  };
  if (step.badge) {
    summary.badge = step.badge;
  }
  if (step.callouts && step.callouts.length > 0) {
    summary.calloutCount = step.callouts.length;
  }
  if (step.diff !== undefined) {
    summary.hasDiff = true;
  }
  if (step.variables && step.variables.length > 0) {
    summary.variableCount = step.variables.length;
  }
  return summary;
}

export function resolveStageContext(
  walkthrough: Walkthrough | undefined,
  stepIndex: number
): ResolvedStageContext | undefined {
  if (!walkthrough?.stages || walkthrough.stages.length === 0) {
    return undefined;
  }
  const step = walkthrough.steps[stepIndex];
  if (!step?.stageId) {
    return undefined;
  }
  const stageIdx = walkthrough.stages.findIndex((s) => s.id === step.stageId);
  if (stageIdx < 0) {
    return undefined;
  }
  const prevStep = stepIndex > 0 ? walkthrough.steps[stepIndex - 1] : undefined;
  return {
    stage: walkthrough.stages[stageIdx],
    stageNumber: stageIdx + 1,
    totalStages: walkthrough.stages.length,
    isFirstStepOfStage: prevStep?.stageId !== step.stageId,
  };
}

function dedupePanes(panes: WalkthroughPane[]): WalkthroughPane[] {
  const seen = new Set<string>();
  const unique: WalkthroughPane[] = [];
  for (const p of panes) {
    if (!seen.has(p.id)) {
      seen.add(p.id);
      unique.push(p);
    }
  }
  return unique;
}

/**
 * Assigns each pane a deterministic sticky column slot (0..slotCount-1) for the lifetime
 * of a walkthrough. When panes exceed maxVisiblePanes, the hub pane(s) with the most
 * cross-pane transitions get dedicated columns and less-coupled panes share a slot.
 */
export function assignPaneSlots(
  panes: WalkthroughPane[],
  steps: WalkthroughStep[],
  maxVisiblePanes: number
): Map<string, number> {
  const uniquePanes = dedupePanes(panes);
  const slotMap = new Map<string, number>();
  if (uniquePanes.length === 0) {
    return slotMap;
  }

  const slotCount = Math.max(1, Math.min(Math.floor(maxVisiblePanes) || 1, uniquePanes.length));
  if (slotCount === 1) {
    for (const p of uniquePanes) {
      slotMap.set(p.id, 0);
    }
    return slotMap;
  }

  if (uniquePanes.length <= slotCount) {
    uniquePanes.forEach((p, idx) => slotMap.set(p.id, idx));
    return slotMap;
  }

  const validIds = new Set(uniquePanes.map((p) => p.id));
  const firstSeen = new Map<string, number>();
  steps.forEach((s, idx) => {
    if (s.pane && validIds.has(s.pane) && !firstSeen.has(s.pane)) {
      firstSeen.set(s.pane, idx);
    }
  });
  uniquePanes.forEach((p, idx) => {
    if (!firstSeen.has(p.id)) {
      firstSeen.set(p.id, steps.length + idx);
    }
  });

  const degree = new Map<string, number>();
  const pairWeight = new Map<string, Map<string, number>>();
  for (const p of uniquePanes) {
    degree.set(p.id, 0);
    pairWeight.set(p.id, new Map());
  }

  let prevPane: string | undefined;
  for (const s of steps) {
    if (!s.pane || !validIds.has(s.pane)) {
      continue;
    }
    if (prevPane && prevPane !== s.pane) {
      degree.set(prevPane, (degree.get(prevPane) ?? 0) + 1);
      degree.set(s.pane, (degree.get(s.pane) ?? 0) + 1);
      const mapA = pairWeight.get(prevPane)!;
      mapA.set(s.pane, (mapA.get(s.pane) ?? 0) + 1);
      const mapB = pairWeight.get(s.pane)!;
      mapB.set(prevPane, (mapB.get(prevPane) ?? 0) + 1);
    }
    prevPane = s.pane;
  }

  // Pick top (slotCount - 1) hub panes by transition degree (ties broken by earliest appearance)
  const byHubPriority = [...uniquePanes].sort((a, b) => {
    const degDiff = (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0);
    if (degDiff !== 0) {
      return degDiff;
    }
    return (firstSeen.get(a.id) ?? 0) - (firstSeen.get(b.id) ?? 0);
  });

  const dedicatedIds = new Set(byHubPriority.slice(0, slotCount - 1).map((p) => p.id));
  const nonHubsByFirstSeen = uniquePanes
    .filter((p) => !dedicatedIds.has(p.id))
    .sort((a, b) => (firstSeen.get(a.id) ?? 0) - (firstSeen.get(b.id) ?? 0));

  // Seed each visible column with dedicated hubs + earliest non-hub, ordered left-to-right by firstSeen
  const seeds = [
    ...uniquePanes.filter((p) => dedicatedIds.has(p.id)),
    nonHubsByFirstSeen[0],
  ].sort((a, b) => (firstSeen.get(a.id) ?? 0) - (firstSeen.get(b.id) ?? 0));

  const slotMembers: string[][] = Array.from({ length: slotCount }, () => []);
  const dedicatedSlots = new Set<number>();

  seeds.forEach((pane, slotIdx) => {
    slotMap.set(pane.id, slotIdx);
    slotMembers[slotIdx].push(pane.id);
    if (dedicatedIds.has(pane.id)) {
      dedicatedSlots.add(slotIdx);
    }
  });

  // Assign remaining panes to non-dedicated slot minimizing direct transition conflicts
  const candidateSlots: number[] = [];
  for (let s = 0; s < slotCount; s++) {
    if (!dedicatedSlots.has(s)) {
      candidateSlots.push(s);
    }
  }
  const fallbackSlots = candidateSlots.length > 0 ? candidateSlots : Array.from({ length: slotCount }, (_, i) => i);

  for (const pane of nonHubsByFirstSeen.slice(1)) {
    let bestSlot = fallbackSlots[0];
    let bestConflict = Number.POSITIVE_INFINITY;
    let bestSize = Number.POSITIVE_INFINITY;

    for (const s of fallbackSlots) {
      let conflict = 0;
      for (const memberId of slotMembers[s]) {
        conflict += pairWeight.get(pane.id)?.get(memberId) ?? 0;
      }
      const size = slotMembers[s].length;
      if (
        conflict < bestConflict ||
        (conflict === bestConflict && size < bestSize)
      ) {
        bestConflict = conflict;
        bestSize = size;
        bestSlot = s;
      }
    }

    slotMap.set(pane.id, bestSlot);
    slotMembers[bestSlot].push(pane.id);
  }

  return slotMap;
}

export function resolveMultiPaneViewState(
  walkthrough: Walkthrough | undefined,
  stepIndex: number,
  maxVisiblePanes: number,
  slotOverrides?: ReadonlyMap<number, string>
): MultiPaneViewState {
  if (!walkthrough?.panes || walkthrough.panes.length < 2) {
    return {
      enabled: false,
      visibleSlotCount: 1,
      activeSlot: 0,
      slotSteps: [],
      panePills: [],
    };
  }

  const uniquePanes = dedupePanes(walkthrough.panes);
  if (uniquePanes.length < 2) {
    return {
      enabled: false,
      visibleSlotCount: 1,
      activeSlot: 0,
      slotSteps: [],
      panePills: [],
    };
  }

  const paneById = new Map<string, { pane: WalkthroughPane; colorIndex: number }>();
  uniquePanes.forEach((pane, idx) => {
    paneById.set(pane.id, { pane, colorIndex: idx % 4 });
  });

  const slotMap = assignPaneSlots(uniquePanes, walkthrough.steps, maxVisiblePanes);
  const visibleSlotCount = Math.max(
    1,
    Math.min(Math.floor(maxVisiblePanes) || 1, uniquePanes.length)
  );

  const resolvePaneIdForStep = (idx: number): string => {
    const raw = walkthrough.steps[idx]?.pane;
    return raw && paneById.has(raw) ? raw : uniquePanes[0].id;
  };

  const activePaneId = resolvePaneIdForStep(stepIndex);
  const activeSlot = slotMap.get(activePaneId) ?? 0;

  const slotStepMap = new Map<number, PaneSlotStep>();
  const activeMeta = paneById.get(activePaneId)!;
  slotStepMap.set(activeSlot, {
    slot: activeSlot,
    paneId: activePaneId,
    label: activeMeta.pane.label,
    colorIndex: activeMeta.colorIndex,
    stepIndex,
    isActive: true,
  });

  for (let slot = 0; slot < visibleSlotCount; slot++) {
    if (slot === activeSlot) {
      continue;
    }
    for (let i = stepIndex - 1; i >= 0; i--) {
      const pId = resolvePaneIdForStep(i);
      if (slotMap.get(pId) === slot) {
        const meta = paneById.get(pId)!;
        slotStepMap.set(slot, {
          slot,
          paneId: pId,
          label: meta.pane.label,
          colorIndex: meta.colorIndex,
          stepIndex: i,
          isActive: false,
        });
        break;
      }
    }
  }

  const findStepIndexForPane = (paneId: string): { last?: number; first?: number } => {
    let last: number | undefined;
    for (let i = stepIndex; i >= 0; i--) {
      if (resolvePaneIdForStep(i) === paneId) {
        last = i;
        break;
      }
    }
    let first: number | undefined;
    for (let i = 0; i < walkthrough.steps.length; i++) {
      if (resolvePaneIdForStep(i) === paneId) {
        first = i;
        break;
      }
    }
    return { last, first };
  };

  if (slotOverrides && slotOverrides.size > 0) {
    for (const [slot, overridePaneId] of slotOverrides.entries()) {
      if (slot < 0 || slot >= visibleSlotCount) {
        continue;
      }
      const meta = paneById.get(overridePaneId);
      if (!meta || slotMap.get(overridePaneId) !== slot) {
        continue;
      }
      const { last, first } = findStepIndexForPane(overridePaneId);
      const targetIdx = last ?? first;
      if (targetIdx === undefined) {
        continue;
      }
      slotStepMap.set(slot, {
        slot,
        paneId: overridePaneId,
        label: meta.pane.label,
        colorIndex: meta.colorIndex,
        stepIndex: targetIdx,
        isActive: overridePaneId === activePaneId && targetIdx === stepIndex,
      });
    }
  }

  const slotSteps = Array.from(slotStepMap.values()).sort((a, b) => a.slot - b.slot);
  const visiblePaneIds = new Set(slotSteps.map((s) => s.paneId));

  const panePills: PanePillState[] = uniquePanes.map((pane, idx) => {
    const { last: lastStepIndex, first: firstStepIndex } = findStepIndexForPane(pane.id);
    const isVisible = visiblePaneIds.has(pane.id);
    const status: PanePillState['status'] =
      pane.id === activePaneId ? 'active' : isVisible ? 'visible' : 'hidden';

    return {
      paneId: pane.id,
      label: pane.label,
      colorIndex: idx % 4,
      slot: slotMap.get(pane.id) ?? 0,
      status,
      isVisible,
      ...(lastStepIndex !== undefined ? { lastStepIndex } : {}),
      ...(firstStepIndex !== undefined ? { firstStepIndex } : {}),
    };
  });

  return {
    enabled: true,
    visibleSlotCount,
    activePaneId,
    activeSlot,
    slotSteps,
    panePills,
  };
}

/**
 * Lightweight regex symbol fallback for legacy languages without an LSP
 * (VB6/VBA Sub/Function/Property and SQL CREATE PROCEDURE/FUNCTION/VIEW/TRIGGER).
 */
export type CalloutHighlightStyle =
  | 'callout-focus'
  | 'callout-info'
  | 'callout-added'
  | 'callout-warning'
  | 'callout-contrast';

function getHueFamily(style: string): 'blue' | 'amber' | 'green' | 'purple' | undefined {
  switch (style) {
    case 'focus':
    case 'pane-1':
      return 'blue';
    case 'warning':
    case 'pane-0':
      return 'amber';
    case 'added':
    case 'pane-2':
      return 'green';
    case 'info':
    case 'pane-3':
      return 'purple';
    default:
      return undefined;
  }
}

/**
 * Picks a high-contrast editor highlight style for a step callout so it never
 * blends into its parent step or pane color family.
 */
export function resolveCalloutHighlightStyle(
  calloutStyle: 'focus' | 'info' | 'added' | 'warning' | undefined,
  parentStepStyle: string
): CalloutHighlightStyle {
  const requested = calloutStyle ?? 'warning';
  const calloutFamily = getHueFamily(requested);
  const parentFamily = getHueFamily(parentStepStyle);
  if (calloutFamily && parentFamily && calloutFamily === parentFamily) {
    return 'callout-contrast';
  }
  return `callout-${requested}`;
}

export function extractFallbackSymbols(filePath: string, lines: string[]): FlatSymbol[] {
  const lowerPath = filePath.toLowerCase();
  const extMatch = /\.([a-z0-9]+)$/.exec(lowerPath);
  const ext = extMatch ? extMatch[1] : '';

  if (ext === 'bas' || ext === 'cls' || ext === 'frm' || ext === 'vb' || ext === 'vbs') {
    return extractVbSymbols(lines);
  }
  if (ext === 'sql' || ext === 'pls' || ext === 'pkb' || ext === 'pks') {
    return extractSqlSymbols(lines);
  }
  return [];
}

function extractVbSymbols(lines: string[]): FlatSymbol[] {
  const symbols: FlatSymbol[] = [];
  const startRegex =
    /^\s*(?:(?:Public|Private|Friend|Protected)\s+)?(?:Static\s+)?(Sub|Function|Property\s+(?:Get|Let|Set))\s+([A-Za-z_][A-Za-z0-9_]*)\b/i;

  for (let i = 0; i < lines.length; i++) {
    const match = startRegex.exec(lines[i]);
    if (!match) {
      continue;
    }
    const kind = match[1].toLowerCase().startsWith('property')
      ? 'property'
      : match[1].toLowerCase();
    const name = match[2];
    const endRegex = new RegExp(`^\\s*End\\s+${kind}\\b`, 'i');

    let endIdx = i;
    for (let j = i + 1; j < lines.length; j++) {
      if (endRegex.test(lines[j])) {
        endIdx = j;
        break;
      }
      if (startRegex.test(lines[j])) {
        endIdx = j - 1;
        break;
      }
    }

    symbols.push({
      name,
      qualifiedName: name,
      startLine: i + 1,
      endLine: endIdx + 1,
    });
    i = endIdx;
  }
  return symbols;
}

function stripSqlQuotes(ident: string): string {
  return ident.replace(/^[\["`]|[\]"`]$/g, '');
}

function extractSqlSymbols(lines: string[]): FlatSymbol[] {
  const symbols: FlatSymbol[] = [];
  const createRegex =
    /^\s*CREATE\s+(?:OR\s+(?:REPLACE|ALTER)\s+)?(?:TEMP(?:ORARY)?\s+)?(?:PROCEDURE|PROC|FUNCTION|VIEW|TRIGGER)\s+((?:[\["`]?[A-Za-z_][A-Za-z0-9_$#]*[\]"`]?\.)?[\["`]?[A-Za-z_][A-Za-z0-9_$#]*[\]"`]?)/i;
  const batchSepRegex = /^\s*(?:GO|\/)\s*(?:--.*)?$/i;

  const starts: Array<{ lineIdx: number; name: string; qualifiedName: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const match = createRegex.exec(lines[i]);
    if (!match) {
      continue;
    }
    const rawParts = match[1].split('.').map(stripSqlQuotes);
    const qualifiedName = rawParts.join('.');
    const name = rawParts[rawParts.length - 1];
    starts.push({ lineIdx: i, name, qualifiedName });
  }

  for (let s = 0; s < starts.length; s++) {
    const cur = starts[s];
    const limitIdx = s + 1 < starts.length ? starts[s + 1].lineIdx - 1 : lines.length - 1;
    let endIdx = limitIdx;
    for (let j = cur.lineIdx + 1; j <= limitIdx; j++) {
      if (batchSepRegex.test(lines[j])) {
        endIdx = j - 1;
        break;
      }
    }
    while (endIdx > cur.lineIdx && lines[endIdx].trim() === '') {
      endIdx--;
    }
    symbols.push({
      name: cur.name,
      qualifiedName: cur.qualifiedName,
      startLine: cur.lineIdx + 1,
      endLine: endIdx + 1,
    });
  }

  return symbols;
}

export function sanitizeStepForState(step: WalkthroughStep): Record<string, unknown> {
  if (!step.diff || step.diff.beforeContent === undefined) {
    return step;
  }
  const { beforeContent: _omitted, ...restDiff } = step.diff;
  return {
    ...step,
    diff: {
      ...restDiff,
      hasBeforeContent: true,
    },
  };
}

/**
 * Maps multi-pane slots (0-based) to editor columns.
 * Without an editor-hosted Reader, slot N keeps column N+1 (unchanged behavior).
 * With one, slots use the existing groups other than the Reader's, in column order, so code
 * never opens on top of the Reader tab (which may live in a floating window). Slots with no
 * free group map to `undefined`: the caller creates that group beside the previous slot.
 */
export function mapSlotColumns(
  slotCount: number,
  groupColumns: readonly number[],
  readerColumn: number | undefined
): (number | undefined)[] {
  const count = Math.max(0, Math.floor(slotCount) || 0);
  if (readerColumn === undefined) {
    return Array.from({ length: count }, (_, i) => i + 1);
  }
  const free = [...new Set(groupColumns)].filter((c) => c !== readerColumn).sort((a, b) => a - b);
  return Array.from({ length: count }, (_, i) => free[i]);
}
