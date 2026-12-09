import type { WalkthroughStep } from './types.js';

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
  startLine: number;
  endLine: number;
  badge?: string;
  calloutCount?: number;
  hasDiff?: boolean;
  variableCount?: number;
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
