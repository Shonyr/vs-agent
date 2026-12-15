import type { StepBadge, StepCallout, VariableTrace, WalkthroughStep } from './types.js';

export const TRUSTED_WALKTHROUGH_COMMANDS = [
  'vsAgent.walkthrough.focusCallout',
  'vsAgent.walkthrough.focusStepCard',
  'vsAgent.walkthrough.navigateCall',
  'vsAgent.walkthrough.goToStep',
  'vsAgent.walkthrough.inspectVariable',
  'vsAgent.walkthrough.copyVariable',
] as const;

const LARGE_VALUE_THRESHOLD = 60;

const BADGE_META: Record<StepBadge, { icon: string; label: string; color: string; bg: string }> = {
  info: { icon: '$(info)', label: 'INFO', color: '#3794ff', bg: 'rgba(55, 148, 255, 0.16)' },
  warning: { icon: '$(warning)', label: 'WARNING', color: '#cca700', bg: 'rgba(204, 167, 0, 0.18)' },
  tip: { icon: '$(lightbulb)', label: 'TIP', color: '#3fb950', bg: 'rgba(63, 185, 80, 0.16)' },
  breaking: { icon: '$(flame)', label: 'BREAKING', color: '#f14c4c', bg: 'rgba(241, 76, 76, 0.16)' },
  new: { icon: '$(sparkle)', label: 'NEW', color: '#a371f7', bg: 'rgba(163, 113, 247, 0.16)' },
  concept: { icon: '$(book)', label: 'CONCEPT', color: '#2dd4bf', bg: 'rgba(45, 212, 191, 0.16)' },
};

const PANE_COLORS: ReadonlyArray<{ color: string; bg: string }> = [
  { color: '#d99b26', bg: 'rgba(217, 155, 38, 0.18)' },
  { color: '#58a6ff', bg: 'rgba(88, 166, 255, 0.18)' },
  { color: '#3fb950', bg: 'rgba(63, 185, 80, 0.18)' },
  { color: '#a371f7', bg: 'rgba(163, 113, 247, 0.18)' },
];

const CALLOUT_STYLE_ICON: Record<NonNullable<StepCallout['style']>, string> = {
  focus: '$(symbol-color)',
  info: '$(info)',
  added: '$(diff-added)',
  warning: '$(warning)',
};

const CALLOUT_STYLE_BADGE: Record<NonNullable<StepCallout['style']>, StepBadge> = {
  focus: 'info',
  info: 'info',
  added: 'new',
  warning: 'warning',
};

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeMarkdownLinkLabel(label: string): string {
  return label.replace(/([\\[\]()])/g, '\\$1');
}

export function buildCommandUri(command: string, args?: unknown[]): string {
  if (!args || args.length === 0) {
    return `command:${command}`;
  }
  return `command:${command}?${encodeURIComponent(JSON.stringify(args))}`;
}

export function renderBadgeHtml(badge: StepBadge): string {
  const meta = BADGE_META[badge];
  return `<span style="color:${meta.color};background-color:${meta.bg};">&nbsp;${meta.icon}&nbsp;<b>${meta.label}</b>&nbsp;</span>`;
}

function formatLineTag(startLine: number, endLine?: number): string {
  return endLine && endLine > startLine ? `L${startLine}–${endLine}` : `L${startLine}`;
}

function isLargeValue(value?: string): boolean {
  if (!value) {
    return false;
  }
  return value.length > LARGE_VALUE_THRESHOLD || value.includes('\n');
}

function makeCompactPreview(value: string): string {
  const singleLine = value.replace(/\s+/g, ' ').trim();
  return singleLine.length > 44 ? `${singleLine.slice(0, 44)}…` : singleLine;
}

/**
 * Replaces `[[callout-id]]` references in step explanations with clickable command links
 * that focus and expand the matching step callout.
 */
export function expandCalloutLinks(explanation: string, callouts: StepCallout[]): string {
  if (callouts.length === 0 || !explanation.includes('[[')) {
    return explanation;
  }

  return explanation.replace(/\[\[([^\]]+)\]\]/g, (raw, token: string) => {
    const query = token.trim();
    const lower = query.toLowerCase();
    const idx = callouts.findIndex((c, i) => {
      if (c.id && c.id.toLowerCase() === lower) {
        return true;
      }
      if (c.label.toLowerCase() === lower) {
        return true;
      }
      return query === String(i + 1);
    });

    if (idx < 0) {
      return raw;
    }

    const callout = callouts[idx];
    const icon = CALLOUT_STYLE_ICON[callout.style ?? 'warning'];
    const uri = buildCommandUri('vsAgent.walkthrough.focusCallout', [idx]);
    const safeLabel = escapeMarkdownLinkLabel(callout.label);
    return `[${icon} ${safeLabel} (${formatLineTag(callout.startLine, callout.endLine)})](${uri})`;
  });
}

export function detectVirtualExtension(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      JSON.parse(trimmed);
      return '.json';
    } catch {
      return '.txt';
    }
  }
  return '.txt';
}

function renderVariableItem(v: VariableTrace, index: number): string {
  if (!isLargeValue(v.value) && !isLargeValue(v.previousValue)) {
    const val = v.previousValue
      ? `\`${v.previousValue}\` → \`${v.value}\``
      : `\`${v.value}\``;
    const notePart = v.note ? ` — ${v.note}` : '';
    return `- \`${v.name}\`: ${val}${notePart}\n`;
  }

  const inspectUri = buildCommandUri('vsAgent.walkthrough.inspectVariable', [index]);
  const copyUri = buildCommandUri('vsAgent.walkthrough.copyVariable', [index]);
  const notePart = v.note ? ` — ${v.note}` : '';
  const preview = v.previousValue
    ? `${makeCompactPreview(v.previousValue)} → ${makeCompactPreview(v.value)}`
    : makeCompactPreview(v.value);
  const actionLabel = v.previousValue ? '$(diff) View Diff' : '$(open-preview) View';

  return `- \`${v.name}\`: \`${preview}\`${notePart} · [${actionLabel}](${inspectUri}) · [$(copy)](${copyUri})\n`;
}

export function renderPaneBadgeHtml(label: string, colorIndex: number): string {
  const palette = PANE_COLORS[((colorIndex % PANE_COLORS.length) + PANE_COLORS.length) % PANE_COLORS.length];
  return `<span style="color:${palette.color};background-color:${palette.bg};">&nbsp;<b>${escapeHtml(label)}</b>&nbsp;</span>`;
}

export interface StepCardStageMeta {
  title: string;
  summary?: string;
  stageNumber: number;
  totalStages: number;
  isFirstStepOfStage: boolean;
}

export interface StepCardRenderOptions {
  step: WalkthroughStep;
  scenario?: string;
  isStale: boolean;
  stage?: StepCardStageMeta;
  activePane?: { label: string; colorIndex: number };
}

export function buildStepCardMarkdown(options: StepCardRenderOptions): string {
  const { step, scenario, isStale, stage, activePane } = options;
  const callouts = step.callouts ?? [];
  const parts: string[] = [];

  if (stage) {
    if (stage.isFirstStepOfStage) {
      const summaryPart = stage.summary ? ` — ${stage.summary}` : '';
      parts.push(
        `> **Stage ${stage.stageNumber}/${stage.totalStages}: ${escapeHtml(stage.title)}**${summaryPart}\n\n`
      );
    } else {
      parts.push(
        `*Stage ${stage.stageNumber}/${stage.totalStages}: ${escapeHtml(stage.title)}*\n\n`
      );
    }
  }

  const panePrefix = activePane
    ? `${renderPaneBadgeHtml(activePane.label, activePane.colorIndex)}&nbsp; `
    : '';
  const badgePrefix = step.badge ? `${renderBadgeHtml(step.badge)}&nbsp; ` : '';
  parts.push(`### ${panePrefix}${badgePrefix}${escapeHtml(step.title)}\n\n`);

  if (isStale) {
    parts.push(
      `> $(warning) *File modified since this walkthrough was created — line numbers may have shifted.*\n\n`
    );
  }

  parts.push(`${expandCalloutLinks(step.explanation, callouts)}\n`);

  const metaParts: string[] = [];

  if (step.diff?.summary) {
    metaParts.push(`**Change summary:** ${step.diff.summary}\n`);
  }

  if (callouts.length > 0) {
    const links = callouts.map((c, idx) => {
      const icon = CALLOUT_STYLE_ICON[c.style ?? 'warning'];
      const uri = buildCommandUri('vsAgent.walkthrough.focusCallout', [idx]);
      const label = escapeMarkdownLinkLabel(c.label);
      return `[${icon} ${label} (${formatLineTag(c.startLine, c.endLine)})](${uri})`;
    });
    metaParts.push(`**Key spots:** ${links.join(' · ')}\n`);
  }

  if (step.calls && step.calls.length > 0) {
    const callLinks = step.calls.map((c) => {
      const uri = buildCommandUri('vsAgent.walkthrough.navigateCall', [c]);
      const label = escapeMarkdownLinkLabel(c);
      return `[$(symbol-method) ${label}](${uri})`;
    });
    metaParts.push(`**Flow / Calls:** ${callLinks.join(' · ')}\n`);
  }

  if (step.variables && step.variables.length > 0) {
    const scenarioTag = scenario ? ` (${escapeHtml(scenario)})` : '';
    const varLines = [
      `**Live Example Data${scenarioTag}** *(illustrative)*:\n`,
      ...step.variables.map((v, i) => renderVariableItem(v, i)),
    ];
    metaParts.push(varLines.join(''));
  }

  if (metaParts.length > 0) {
    parts.push(`\n---\n\n${metaParts.join('\n')}`);
  }

  return parts.join('');
}

export function buildCalloutCardMarkdown(
  callout: StepCallout,
  stepTitle: string,
  resolvedStyle?: string
): string {
  const style = callout.style ?? 'warning';
  const badgeHtml =
    resolvedStyle === 'callout-contrast'
      ? `<span style="color:#f43f5e;background-color:rgba(244, 63, 94, 0.18);">&nbsp;$(symbol-color)&nbsp;<b>KEY SPOT</b>&nbsp;</span>`
      : renderBadgeHtml(CALLOUT_STYLE_BADGE[style]);
  const lineTag = formatLineTag(callout.startLine, callout.endLine);
  const backUri = buildCommandUri('vsAgent.walkthrough.focusStepCard');

  const parts: string[] = [];
  parts.push(`#### ${badgeHtml}&nbsp; ${escapeHtml(callout.label)} \`${lineTag}\`\n\n`);
  if (callout.note) {
    parts.push(`${callout.note}\n\n`);
  }
  parts.push(
    `[$(arrow-down) Back to step: ${escapeMarkdownLinkLabel(stepTitle)}](${backUri})\n`
  );
  return parts.join('');
}
