import type { StepBadge, StepCallout, VariableTrace, Walkthrough, WalkthroughStep } from './types.js';

export type WalkthroughCardDisplay = 'inline' | 'panel' | 'both';

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const LARGE_VALUE_THRESHOLD = 60;

const BADGE_LABEL: Record<StepBadge, string> = {
  info: 'INFO',
  warning: 'WARNING',
  tip: 'TIP',
  breaking: 'BREAKING',
  new: 'NEW',
};

function escapeAttr(input: string): string {
  return escapeHtml(input).replace(/'/g, '&#39;');
}

function formatLineTag(startLine: number, endLine?: number): string {
  return endLine && endLine > startLine ? `L${startLine}–${endLine}` : `L${startLine}`;
}

function getFileBaseName(filePath: string): string {
  const parts = filePath.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || filePath;
}

function isLargeValue(value?: string): boolean {
  if (!value) {
    return false;
  }
  return value.length > LARGE_VALUE_THRESHOLD || value.includes('\n');
}

function makeCompactPreview(value: string): string {
  const singleLine = value.replace(/\s+/g, ' ').trim();
  return singleLine.length > 52 ? `${singleLine.slice(0, 52)}…` : singleLine;
}

function findCalloutIndex(callouts: StepCallout[], token: string): number {
  const query = token.trim();
  const lower = query.toLowerCase();
  return callouts.findIndex((c, i) => {
    if (c.id && c.id.toLowerCase() === lower) {
      return true;
    }
    if (c.label.toLowerCase() === lower) {
      return true;
    }
    return query === String(i + 1);
  });
}

function renderInlineMarkdown(escapedText: string, callouts: StepCallout[]): string {
  // Split out inline code spans first so markdown syntax inside backticks is untouched
  const segments = escapedText.split(/(`[^`\n]+`)/g);
  return segments
    .map((segment) => {
      if (segment.startsWith('`') && segment.endsWith('`') && segment.length >= 2) {
        return `<code>${segment.slice(1, -1)}</code>`;
      }

      let out = segment;

      // [[callout-id]] interactive chips
      if (callouts.length > 0 && out.includes('[[')) {
        out = out.replace(/\[\[([^\]]+)\]\]/g, (raw, token: string) => {
          const idx = findCalloutIndex(callouts, token);
          if (idx < 0) {
            return raw;
          }
          const c = callouts[idx];
          const styleClass = `callout-${c.style ?? 'warning'}`;
          const lineTag = formatLineTag(c.startLine, c.endLine);
          return `<button type="button" class="inline-callout-link ${styleClass}" data-action="focusCallout" data-index="${idx}">${escapeHtml(c.label)} <span class="muted">(${lineTag})</span></button>`;
        });
      }

      // Safe http(s) links only
      out = out.replace(
        /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
        '<a href="$2" rel="noopener noreferrer">$1</a>'
      );

      // Bold and italic
      out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,;:!?])/g, '$1<em>$2</em>');
      return out;
    })
    .join('');
}

/**
 * Converts agent-authored Markdown into safe HTML (escapes all raw HTML first).
 */
export function renderSafeMarkdownToHtml(markdown: string, callouts: StepCallout[] = []): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let inCodeBlock = false;
  let codeLines: string[] = [];
  let listType: 'ul' | 'ol' | undefined;
  let paragraphLines: string[] = [];

  const flushParagraph = (): void => {
    if (paragraphLines.length === 0) {
      return;
    }
    const html = paragraphLines
      .map((line) => renderInlineMarkdown(escapeHtml(line), callouts))
      .join('<br>');
    out.push(`<p>${html}</p>`);
    paragraphLines = [];
  };

  const closeList = (): void => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = undefined;
    }
  };

  for (const rawLine of lines) {
    if (inCodeBlock) {
      if (rawLine.trim().startsWith('```')) {
        out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        inCodeBlock = false;
        codeLines = [];
      } else {
        codeLines.push(rawLine);
      }
      continue;
    }

    if (rawLine.trim().startsWith('```')) {
      flushParagraph();
      closeList();
      inCodeBlock = true;
      codeLines = [];
      continue;
    }

    const trimmed = rawLine.trim();
    if (trimmed === '') {
      flushParagraph();
      closeList();
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      flushParagraph();
      closeList();
      out.push('<hr>');
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (headingMatch) {
      flushParagraph();
      closeList();
      const level = Math.min(4, headingMatch[1].length + 2);
      out.push(`<h${level}>${renderInlineMarkdown(escapeHtml(headingMatch[2]), callouts)}</h${level}>`);
      continue;
    }

    const quoteMatch = /^>\s?(.*)$/.exec(trimmed);
    if (quoteMatch) {
      flushParagraph();
      closeList();
      out.push(
        `<blockquote>${renderInlineMarkdown(escapeHtml(quoteMatch[1]), callouts)}</blockquote>`
      );
      continue;
    }

    const ulMatch = /^[-*]\s+(.*)$/.exec(trimmed);
    if (ulMatch) {
      flushParagraph();
      if (listType !== 'ul') {
        closeList();
        out.push('<ul>');
        listType = 'ul';
      }
      out.push(`<li>${renderInlineMarkdown(escapeHtml(ulMatch[1]), callouts)}</li>`);
      continue;
    }

    const olMatch = /^\d+\.\s+(.*)$/.exec(trimmed);
    if (olMatch) {
      flushParagraph();
      if (listType !== 'ol') {
        closeList();
        out.push('<ol>');
        listType = 'ol';
      }
      out.push(`<li>${renderInlineMarkdown(escapeHtml(olMatch[1]), callouts)}</li>`);
      continue;
    }

    closeList();
    paragraphLines.push(rawLine);
  }

  if (inCodeBlock) {
    out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
  }
  flushParagraph();
  closeList();

  return out.join('\n');
}

function renderVariableRow(v: VariableTrace, index: number): string {
  const large = isLargeValue(v.value) || isLargeValue(v.previousValue);
  const valueHtml = large
    ? `<code>${escapeHtml(
        v.previousValue
          ? `${makeCompactPreview(v.previousValue)} → ${makeCompactPreview(v.value)}`
          : makeCompactPreview(v.value)
      )}</code>`
    : v.previousValue
      ? `<code>${escapeHtml(v.previousValue)}</code> <span class="arrow">→</span> <code>${escapeHtml(v.value)}</code>`
      : `<code>${escapeHtml(v.value)}</code>`;

  const noteHtml = v.note
    ? `<div class="var-note">${renderInlineMarkdown(escapeHtml(v.note), [])}</div>`
    : '';
  const viewLabel = v.previousValue ? 'Diff' : 'View';
  const actionsHtml = large
    ? `<span class="var-actions"><button type="button" class="mini-btn" data-action="inspectVariable" data-index="${index}">${viewLabel}</button><button type="button" class="mini-btn" data-action="copyVariable" data-index="${index}" title="Copy value">Copy</button></span>`
    : `<span class="var-actions"><button type="button" class="mini-btn subtle" data-action="copyVariable" data-index="${index}" title="Copy value">Copy</button></span>`;

  return `<li class="var-item"><div class="var-main"><code class="var-name">${escapeHtml(v.name)}</code><span class="var-val">${valueHtml}</span>${actionsHtml}</div>${noteHtml}</li>`;
}

export interface WalkthroughReaderHtmlOptions {
  nonce: string;
  walkthrough?: Walkthrough;
  stepIndex: number;
  isStale: boolean;
  activeCalloutIndex?: number;
}

export function buildWalkthroughReaderHtml(options: WalkthroughReaderHtmlOptions): string {
  const { nonce, walkthrough, stepIndex, isStale, activeCalloutIndex } = options;

  const step: WalkthroughStep | undefined = walkthrough?.steps[stepIndex];
  const total = walkthrough?.steps.length ?? 0;
  const stepNumber = stepIndex + 1;
  const hasPrev = stepIndex > 0;
  const hasNext = stepIndex < total - 1;

  let bodyHtml: string;
  if (!walkthrough || !step) {
    bodyHtml = `
      <div class="empty-state">
        <p class="empty-title">No active walkthrough</p>
        <p class="muted">Ask your agent to walk you through a flow or open one from the <strong>Walkthroughs</strong> view.</p>
      </div>
    `;
  } else {
    const callouts = step.callouts ?? [];
    const calls = step.calls ?? [];
    const variables = step.variables ?? [];
    const hasSideMeta =
      callouts.length > 0 || calls.length > 0 || variables.length > 0 || Boolean(step.diff?.summary);

    const badgeHtml = step.badge
      ? `<span class="badge badge-${step.badge}">${BADGE_LABEL[step.badge]}</span>`
      : '';

    const staleHtml = isStale
      ? `<div class="stale-banner">File modified since this walkthrough was created — line numbers may have shifted.</div>`
      : '';

    const scenarioHtml = walkthrough.scenario
      ? `<span class="scenario-pill" title="Example scenario">${escapeHtml(walkthrough.scenario)}</span>`
      : '';

    const lineTag = formatLineTag(step.startLine, step.endLine);
    const fileChipLabel = `${getFileBaseName(step.filePath)} · ${lineTag}`;

    const explanationHtml = renderSafeMarkdownToHtml(step.explanation, callouts);

    const sideSections: string[] = [];

    if (callouts.length > 0) {
      const chips = callouts
        .map((c, idx) => {
          const styleClass = `callout-${c.style ?? 'warning'}`;
          const isSelected = activeCalloutIndex === idx;
          return `<button type="button" class="chip ${styleClass}${isSelected ? ' selected' : ''}" data-action="focusCallout" data-index="${idx}">${escapeHtml(c.label)} <span class="muted">${formatLineTag(c.startLine, c.endLine)}</span></button>`;
        })
        .join('');

      let activeNoteHtml = '';
      if (activeCalloutIndex !== undefined && callouts[activeCalloutIndex]) {
        const activeCallout = callouts[activeCalloutIndex];
        const styleClass = `callout-${activeCallout.style ?? 'warning'}`;
        const noteBody = activeCallout.note
          ? renderSafeMarkdownToHtml(activeCallout.note, [])
          : '<p class="muted">Focused in editor.</p>';
        activeNoteHtml = `
          <div class="callout-detail ${styleClass}">
            <div class="callout-detail-header">
              <strong>${escapeHtml(activeCallout.label)}</strong>
              <span class="muted">${formatLineTag(activeCallout.startLine, activeCallout.endLine)}</span>
              <button type="button" class="mini-btn subtle" data-action="dismissCallout" title="Close callout note">Dismiss</button>
            </div>
            <div class="callout-detail-body">${noteBody}</div>
          </div>
        `;
      }

      sideSections.push(`
        <section class="meta-section">
          <div class="section-label">Key Spots</div>
          <div class="chip-row">${chips}</div>
          ${activeNoteHtml}
        </section>
      `);
    }

    if (calls.length > 0) {
      const callChips = calls
        .map(
          (target) =>
            `<button type="button" class="chip call-chip" data-action="navigateCall" data-target="${escapeAttr(target)}">${escapeHtml(target)}</button>`
        )
        .join('<span class="arrow">→</span>');
      sideSections.push(`
        <section class="meta-section">
          <div class="section-label">Flow / Calls</div>
          <div class="chip-row">${callChips}</div>
        </section>
      `);
    }

    if (variables.length > 0) {
      const varRows = variables.map((v, idx) => renderVariableRow(v, idx)).join('');
      const varHeading = walkthrough.scenario
        ? `Live Example Data (${escapeHtml(walkthrough.scenario)})`
        : 'Live Example Data';
      sideSections.push(`
        <section class="meta-section">
          <div class="section-label">${varHeading}</div>
          <ul class="var-list">${varRows}</ul>
        </section>
      `);
    }

    if (step.diff?.summary) {
      sideSections.push(`
        <section class="meta-section">
          <div class="section-label">Change Summary</div>
          <div class="change-summary">${renderInlineMarkdown(escapeHtml(step.diff.summary), [])}</div>
        </section>
      `);
    }

    bodyHtml = `
      <header class="toolbar">
        <div class="toolbar-meta">
          <span class="step-counter">Step ${stepNumber}/${total}</span>
          <span class="wt-title" title="${escapeAttr(walkthrough.title)}">${escapeHtml(walkthrough.title)}</span>
          ${scenarioHtml}
          <button type="button" class="file-chip" data-action="focusStep" title="Reveal ${escapeAttr(step.filePath)} (${lineTag}) in editor">${escapeHtml(fileChipLabel)}</button>
        </div>
        <div class="toolbar-actions">
          ${step.diff ? '<button type="button" class="nav-btn" data-action="showDiff" title="Open Step Diff">Diff</button>' : ''}
          <button type="button" class="nav-btn" data-action="prev"${hasPrev ? '' : ' disabled'} title="Previous Step (Alt+Shift+Left)">← Prev</button>
          <button type="button" class="nav-btn primary" data-action="next"${hasNext ? '' : ' disabled'} title="Next Step (Alt+Shift+Right)">Next →</button>
        </div>
      </header>
      <main class="content${hasSideMeta ? ' two-col' : ''}">
        <article class="narrative">
          ${staleHtml}
          <h2 class="step-heading">${badgeHtml}${escapeHtml(step.title)}</h2>
          <div class="markdown">${explanationHtml}</div>
        </article>
        ${hasSideMeta ? `<aside class="meta-pane">${sideSections.join('')}</aside>` : ''}
      </main>
    `;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
  <style nonce="${nonce}">
    :root {
      color-scheme: light dark;
    }
    * {
      box-sizing: border-box;
    }
    html, body {
      margin: 0;
      padding: 0;
      height: 100%;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size, 13px);
      line-height: 1.5;
      color: var(--vscode-foreground);
      background: var(--vscode-panel-background, var(--vscode-editor-background));
    }
    body {
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 12px;
      border-bottom: 1px solid var(--vscode-panel-border, var(--vscode-widget-border));
      background: var(--vscode-sideBarSectionHeader-background, transparent);
      flex: 0 0 auto;
    }
    .toolbar-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .step-counter {
      font-weight: 600;
      font-size: 0.9em;
      padding: 1px 7px;
      border-radius: 999px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
      white-space: nowrap;
    }
    .wt-title {
      font-weight: 600;
      opacity: 0.9;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 280px;
    }
    .scenario-pill {
      font-size: 0.85em;
      padding: 1px 7px;
      border-radius: 4px;
      background: var(--vscode-textBlockQuote-background);
      border: 1px solid var(--vscode-widget-border, transparent);
      opacity: 0.9;
    }
    .file-chip {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.85em;
      padding: 1px 7px;
      border-radius: 4px;
      border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.3));
      background: transparent;
      color: var(--vscode-textLink-foreground);
      cursor: pointer;
    }
    .file-chip:hover {
      background: var(--vscode-list-hoverBackground);
    }
    .toolbar-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .nav-btn {
      font-family: inherit;
      font-size: 0.9em;
      padding: 3px 9px;
      border-radius: 3px;
      border: 1px solid var(--vscode-button-border, transparent);
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
      cursor: pointer;
      white-space: nowrap;
    }
    .nav-btn:hover:not(:disabled) {
      background: var(--vscode-button-secondaryHoverBackground);
    }
    .nav-btn.primary {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
    .nav-btn.primary:hover:not(:disabled) {
      background: var(--vscode-button-hoverBackground);
    }
    .nav-btn.subtle {
      background: transparent;
      color: var(--vscode-foreground);
      border-color: var(--vscode-widget-border, rgba(128, 128, 128, 0.35));
    }
    .nav-btn.subtle:hover:not(:disabled) {
      background: var(--vscode-list-hoverBackground);
    }
    .nav-btn:disabled {
      opacity: 0.4;
      cursor: default;
    }
    .content {
      flex: 1 1 auto;
      overflow-y: auto;
      padding: 10px 14px 14px;
      display: grid;
      grid-template-columns: 1fr;
      gap: 14px;
      align-content: start;
    }
    @media (min-width: 720px) {
      .content.two-col {
        grid-template-columns: minmax(0, 1.55fr) minmax(240px, 1fr);
        gap: 18px;
      }
      .content.two-col .meta-pane {
        border-left: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.2));
        padding-left: 14px;
      }
    }
    .step-heading {
      margin: 0 0 8px;
      font-size: 1.15em;
      line-height: 1.35;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .badge {
      font-size: 0.72em;
      font-weight: 700;
      letter-spacing: 0.03em;
      padding: 2px 6px;
      border-radius: 3px;
      vertical-align: middle;
    }
    .badge-info { color: #3794ff; background: rgba(55, 148, 255, 0.16); }
    .badge-warning { color: #cca700; background: rgba(204, 167, 0, 0.18); }
    .badge-tip { color: #3fb950; background: rgba(63, 185, 80, 0.16); }
    .badge-breaking { color: #f14c4c; background: rgba(241, 76, 76, 0.16); }
    .badge-new { color: #a371f7; background: rgba(163, 113, 247, 0.16); }
    .callout-focus { --chip-accent: #3794ff; }
    .callout-info { --chip-accent: #3794ff; }
    .callout-added { --chip-accent: #3fb950; }
    .callout-warning { --chip-accent: #cca700; }
    .stale-banner {
      margin-bottom: 8px;
      padding: 6px 10px;
      border-radius: 4px;
      border-left: 3px solid #cca700;
      background: rgba(204, 167, 0, 0.14);
      font-size: 0.92em;
    }
    .markdown p {
      margin: 0 0 8px;
    }
    .markdown p:last-child {
      margin-bottom: 0;
    }
    .markdown h3, .markdown h4 {
      margin: 10px 0 4px;
      font-size: 1em;
    }
    .markdown ul, .markdown ol {
      margin: 4px 0 8px;
      padding-left: 20px;
    }
    .markdown li {
      margin-bottom: 3px;
    }
    .markdown code {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.92em;
      padding: 1px 4px;
      border-radius: 3px;
      background: var(--vscode-textCodeBlock-background);
    }
    .markdown pre {
      margin: 6px 0 8px;
      padding: 8px 10px;
      border-radius: 4px;
      overflow-x: auto;
      background: var(--vscode-textCodeBlock-background);
    }
    .markdown pre code {
      padding: 0;
      background: transparent;
    }
    .markdown blockquote {
      margin: 6px 0;
      padding: 4px 10px;
      border-left: 3px solid var(--vscode-textBlockQuote-border);
      background: var(--vscode-textBlockQuote-background);
    }
    .markdown a {
      color: var(--vscode-textLink-foreground);
      text-decoration: none;
    }
    .markdown a:hover {
      text-decoration: underline;
    }
    .inline-callout-link {
      font-family: inherit;
      font-size: 0.92em;
      padding: 0 5px;
      border-radius: 3px;
      border: 1px solid var(--chip-accent, #cca700);
      background: transparent;
      color: var(--vscode-foreground);
      cursor: pointer;
    }
    .inline-callout-link:hover {
      background: var(--vscode-list-hoverBackground);
    }
    .meta-pane {
      display: flex;
      flex-direction: column;
      gap: 12px;
      min-width: 0;
    }
    .section-label {
      font-size: 0.78em;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      opacity: 0.75;
      margin-bottom: 5px;
    }
    .chip-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .chip {
      font-family: inherit;
      font-size: 0.88em;
      padding: 3px 8px;
      border-radius: 4px;
      border: 1px solid var(--chip-accent, var(--vscode-widget-border, rgba(128, 128, 128, 0.35)));
      background: var(--vscode-textCodeBlock-background);
      color: var(--vscode-foreground);
      cursor: pointer;
    }
    .chip:hover {
      background: var(--vscode-list-hoverBackground);
    }
    .chip.selected {
      outline: 1px solid var(--chip-accent, var(--vscode-focusBorder));
      background: var(--vscode-list-activeSelectionBackground);
      color: var(--vscode-list-activeSelectionForeground);
    }
    .call-chip {
      font-family: var(--vscode-editor-font-family, monospace);
      border-color: var(--vscode-widget-border, rgba(128, 128, 128, 0.35));
      color: var(--vscode-textLink-foreground);
    }
    .callout-detail {
      margin-top: 8px;
      padding: 8px 10px;
      border-radius: 4px;
      border-left: 3px solid var(--chip-accent, #cca700);
      background: var(--vscode-textBlockQuote-background);
    }
    .callout-detail-header {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 4px;
    }
    .callout-detail-header .mini-btn {
      margin-left: auto;
    }
    .callout-detail-body p {
      margin: 0 0 4px;
    }
    .callout-detail-body p:last-child {
      margin-bottom: 0;
    }
    .var-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .var-item {
      padding: 5px 8px;
      border-radius: 4px;
      background: var(--vscode-textCodeBlock-background);
    }
    .var-main {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .var-name {
      font-family: var(--vscode-editor-font-family, monospace);
      font-weight: 600;
    }
    .var-val {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.92em;
      word-break: break-word;
    }
    .var-actions {
      margin-left: auto;
      display: inline-flex;
      gap: 4px;
    }
    .var-note {
      margin-top: 3px;
      font-size: 0.88em;
      opacity: 0.85;
    }
    .mini-btn {
      font-family: inherit;
      font-size: 0.8em;
      padding: 1px 6px;
      border-radius: 3px;
      border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35));
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
      cursor: pointer;
    }
    .mini-btn:hover {
      background: var(--vscode-button-secondaryHoverBackground);
    }
    .mini-btn.subtle {
      background: transparent;
      color: var(--vscode-foreground);
      opacity: 0.8;
    }
    .mini-btn.subtle:hover {
      opacity: 1;
      background: var(--vscode-list-hoverBackground);
    }
    .change-summary {
      font-size: 0.92em;
    }
    .arrow {
      opacity: 0.7;
    }
    .muted {
      opacity: 0.75;
    }
    .empty-state {
      padding: 20px 16px;
    }
    .empty-title {
      margin: 0 0 4px;
      font-weight: 600;
    }
  </style>
</head>
<body>
  ${bodyHtml}
  <script nonce="${nonce}">
    (function () {
      const vscode = acquireVsCodeApi();
      document.addEventListener('click', (event) => {
        const btn = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
        if (!btn || btn.disabled) {
          return;
        }
        const action = btn.getAttribute('data-action');
        if (!action) {
          return;
        }
        const payload = { action };
        if (btn.hasAttribute('data-index')) {
          payload.index = Number(btn.getAttribute('data-index'));
        }
        if (btn.hasAttribute('data-target')) {
          payload.target = btn.getAttribute('data-target');
        }
        vscode.postMessage(payload);
      });
    })();
  </script>
</body>
</html>`;
}
