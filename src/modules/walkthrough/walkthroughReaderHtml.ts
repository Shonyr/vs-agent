import type { StepBadge, StepCallout, VariableTrace, Walkthrough, WalkthroughStep } from './types.js';

export type WalkthroughCardDisplay = 'inline' | 'panel' | 'both' | 'editor';
export type WalkthroughReaderHost = 'view' | 'editor';

export const READER_LAYOUT_MODES = ['auto', 'stacked', 'split'] as const;
export type ReaderLayoutMode = (typeof READER_LAYOUT_MODES)[number];

export function normalizeReaderLayoutMode(value: string | undefined): ReaderLayoutMode {
  if (value === 'stacked' || value === 'split' || value === 'auto') {
    return value;
  }
  return 'auto';
}

export const READER_FONT_SCALES = [85, 90, 95, 100, 110, 120, 130, 140] as const;
export type ReaderFontScale = (typeof READER_FONT_SCALES)[number];

export function normalizeReaderFontScale(value: number | undefined): ReaderFontScale {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 100;
  }
  let closest: ReaderFontScale = 100;
  let bestDiff = Infinity;
  for (const candidate of READER_FONT_SCALES) {
    const diff = Math.abs(candidate - value);
    if (diff < bestDiff) {
      bestDiff = diff;
      closest = candidate;
    }
  }
  return closest;
}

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
  concept: 'CONCEPT',
};

function escapeAttr(input: string): string {
  return escapeHtml(input).replace(/'/g, '&#39;');
}

function formatLineTag(startLine: number, endLine?: number): string {
  return endLine && endLine > startLine ? `L${startLine}–${endLine}` : `L${startLine}`;
}

function splitFileDisplay(filePath: string): { dir?: string; base: string } {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length === 0) {
    return { base: filePath };
  }
  const base = parts[parts.length - 1];
  const parent = parts.length >= 2 ? parts[parts.length - 2] : undefined;
  return { dir: parent ? `${parent}/` : undefined, base };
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

function renderInlineMarkdown(
  escapedText: string,
  callouts: StepCallout[],
  calloutStyles?: string[]
): string {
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
          const styleClass = calloutStyles?.[idx] ?? `callout-${c.style ?? 'warning'}`;
          const lineTag = formatLineTag(c.startLine, c.endLine);
          return `<button type="button" class="inline-callout-link ${styleClass}" data-action="focusCallout" data-index="${idx}" data-source="inline">${escapeHtml(c.label)} <span class="muted">(${lineTag})</span></button>`;
        });
      }

      // Safe http(s) links only
      out = out.replace(
        /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
        '<a href="$2" rel="noopener noreferrer">$1</a>'
      );

      // Strikethrough, bold, and italic (word-boundary safe for snake_case identifiers)
      out = out.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
      out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      out = out.replace(/(^|[\s(])__([^_\n]+)__(?=$|[\s).,;:!?])/g, '$1<strong>$2</strong>');
      out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,;:!?])/g, '$1<em>$2</em>');
      out = out.replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s).,;:!?])/g, '$1<em>$2</em>');
      return out;
    })
    .join('');
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
    } else if (trimmed[i] === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += trimmed[i];
    }
  }
  cells.push(current.trim());
  return cells;
}

type TableAlign = 'left' | 'center' | 'right';

function parseTableSeparator(line: string): TableAlign[] | undefined {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) {
    return undefined;
  }
  if (!trimmed.includes('|')) {
    return undefined;
  }
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) {
    return undefined;
  }
  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell)) {
      return undefined;
    }
    if (cell.startsWith(':') && cell.endsWith(':')) {
      aligns.push('center');
    } else if (cell.endsWith(':')) {
      aligns.push('right');
    } else {
      aligns.push('left');
    }
  }
  return aligns;
}

function renderParagraphLines(
  paragraphLines: string[],
  callouts: StepCallout[],
  calloutStyles?: string[]
): string {
  const pieces: string[] = [];
  for (let i = 0; i < paragraphLines.length; i++) {
    const raw = paragraphLines[i];
    const hasTrailingHardBreak = / {2}$/.test(raw) || raw.endsWith('\\');
    const cleanLine = raw.endsWith('\\') ? raw.slice(0, -1) : raw.trimEnd();
    const rendered = renderInlineMarkdown(escapeHtml(cleanLine), callouts, calloutStyles);
    if (i === 0) {
      pieces.push(rendered);
      continue;
    }
    const prevRaw = paragraphLines[i - 1];
    const prevHadHardBreak = / {2}$/.test(prevRaw) || prevRaw.endsWith('\\');
    const startsWithBoldLabel = /^\s*\*\*[^*]+:\*\*/.test(raw);
    pieces.push(prevHadHardBreak || startsWithBoldLabel ? `<br>${rendered}` : ` ${rendered}`);
    if (hasTrailingHardBreak && i === paragraphLines.length - 1) {
      // No trailing <br> at the end of a paragraph
    }
  }
  return `<p>${pieces.join('')}</p>`;
}

/**
 * Converts agent-authored Markdown into safe HTML (escapes all raw HTML first).
 * Supports headings, paragraphs, GFM tables, nested lists, grouped blockquotes,
 * fenced code blocks with language tags, inline formatting, and [[callout]] chips.
 */
export function renderSafeMarkdownToHtml(
  markdown: string,
  callouts: StepCallout[] = [],
  calloutStyles?: string[],
  quoteDepth = 0
): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let inCodeBlock = false;
  let codeLang = '';
  let codeLines: string[] = [];
  let paragraphLines: string[] = [];
  let quoteLines: string[] = [];

  interface OpenList {
    type: 'ul' | 'ol';
    indent: number;
    hasOpenItem: boolean;
  }
  const listStack: OpenList[] = [];

  const flushParagraph = (): void => {
    if (paragraphLines.length === 0) {
      return;
    }
    out.push(renderParagraphLines(paragraphLines, callouts, calloutStyles));
    paragraphLines = [];
  };

  const flushQuote = (): void => {
    if (quoteLines.length === 0) {
      return;
    }
    const inner =
      quoteDepth < 2
        ? renderSafeMarkdownToHtml(quoteLines.join('\n'), callouts, calloutStyles, quoteDepth + 1)
        : `<p>${quoteLines
            .map((l) => renderInlineMarkdown(escapeHtml(l), callouts, calloutStyles))
            .join('<br>')}</p>`;
    out.push(`<blockquote>${inner}</blockquote>`);
    quoteLines = [];
  };

  const closeOpenItem = (): void => {
    if (out.length > 0 && out[out.length - 1].startsWith('<li>')) {
      out[out.length - 1] += '</li>';
    } else {
      out.push('</li>');
    }
  };

  const closeListsTo = (targetLength: number): void => {
    while (listStack.length > targetLength) {
      const top = listStack.pop()!;
      if (top.hasOpenItem) {
        closeOpenItem();
      }
      out.push(`</${top.type}>`);
    }
  };

  const closeAllLists = (): void => {
    closeListsTo(0);
  };

  const renderCodeBlock = (): void => {
    const langHtml = codeLang
      ? `<div class="code-lang">${escapeHtml(codeLang)}</div>`
      : '';
    out.push(
      `<div class="code-block">${langHtml}<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre></div>`
    );
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (inCodeBlock) {
      if (trimmed.startsWith('```')) {
        renderCodeBlock();
        inCodeBlock = false;
        codeLang = '';
        codeLines = [];
      } else {
        codeLines.push(rawLine);
      }
      continue;
    }

    const fenceMatch = /^```([A-Za-z0-9_+#.-]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      flushParagraph();
      flushQuote();
      closeAllLists();
      inCodeBlock = true;
      codeLang = fenceMatch[1] ?? '';
      codeLines = [];
      continue;
    }

    if (trimmed === '') {
      flushParagraph();
      flushQuote();
      closeAllLists();
      continue;
    }

    // Blockquote lines (grouped into a single <blockquote>)
    const quoteMatch = /^>\s?(.*)$/.exec(trimmed);
    if (quoteMatch) {
      flushParagraph();
      closeAllLists();
      quoteLines.push(quoteMatch[1]);
      continue;
    }
    flushQuote();

    if (/^---+$/.test(trimmed) || /^\*\*\*+$/.test(trimmed)) {
      flushParagraph();
      closeAllLists();
      out.push('<hr>');
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (headingMatch) {
      flushParagraph();
      closeAllLists();
      const level = Math.min(4, headingMatch[1].length + 2);
      out.push(
        `<h${level}>${renderInlineMarkdown(escapeHtml(headingMatch[2]), callouts, calloutStyles)}</h${level}>`
      );
      continue;
    }

    // GFM Markdown tables (header row + separator row + body rows)
    if (trimmed.includes('|') && i + 1 < lines.length) {
      const aligns = parseTableSeparator(lines[i + 1]);
      if (aligns) {
        flushParagraph();
        closeAllLists();
        const headerCells = splitTableRow(trimmed);
        const colCount = Math.max(headerCells.length, aligns.length);
        const thHtml = Array.from({ length: colCount }, (_, colIdx) => {
          const align = aligns[colIdx] ?? 'left';
          const cls = align !== 'left' ? ` class="align-${align}"` : '';
          return `<th${cls}>${renderInlineMarkdown(escapeHtml(headerCells[colIdx] ?? ''), callouts, calloutStyles)}</th>`;
        }).join('');

        const bodyRows: string[] = [];
        let rowIdx = i + 2;
        while (rowIdx < lines.length) {
          const rowTrimmed = lines[rowIdx].trim();
          if (!rowTrimmed || !rowTrimmed.includes('|')) {
            break;
          }
          const rowCells = splitTableRow(rowTrimmed);
          const tdHtml = Array.from({ length: colCount }, (_, colIdx) => {
            const align = aligns[colIdx] ?? 'left';
            const cls = align !== 'left' ? ` class="align-${align}"` : '';
            return `<td${cls}>${renderInlineMarkdown(escapeHtml(rowCells[colIdx] ?? ''), callouts, calloutStyles)}</td>`;
          }).join('');
          bodyRows.push(`<tr>${tdHtml}</tr>`);
          rowIdx++;
        }

        const tbodyHtml = bodyRows.length > 0 ? `<tbody>${bodyRows.join('')}</tbody>` : '';
        out.push(
          `<div class="table-wrap"><table><thead><tr>${thHtml}</tr></thead>${tbodyHtml}</table></div>`
        );
        i = rowIdx - 1;
        continue;
      }
    }

    // Lists (unordered & ordered, with nesting support)
    const ulMatch = /^(\s*)[-*+]\s+(.*)$/.exec(rawLine);
    const olMatch = !ulMatch ? /^(\s*)\d+\.\s+(.*)$/.exec(rawLine) : null;
    if (ulMatch || olMatch) {
      flushParagraph();
      const type: 'ul' | 'ol' = ulMatch ? 'ul' : 'ol';
      const indentStr = (ulMatch ? ulMatch[1] : olMatch![1]).replace(/\t/g, '  ');
      const indent = indentStr.length;
      const content = ulMatch ? ulMatch[2] : olMatch![2];

      // Pop deeper lists until matching indent
      while (listStack.length > 0 && indent < listStack[listStack.length - 1].indent) {
        closeListsTo(listStack.length - 1);
      }

      if (listStack.length === 0 || indent > listStack[listStack.length - 1].indent) {
        out.push(`<${type}>`);
        listStack.push({ type, indent, hasOpenItem: false });
      } else if (listStack[listStack.length - 1].type !== type) {
        closeListsTo(listStack.length - 1);
        out.push(`<${type}>`);
        listStack.push({ type, indent, hasOpenItem: false });
      } else if (listStack[listStack.length - 1].hasOpenItem) {
        closeOpenItem();
        listStack[listStack.length - 1].hasOpenItem = false;
      }

      out.push(`<li>${renderInlineMarkdown(escapeHtml(content), callouts, calloutStyles)}`);
      listStack[listStack.length - 1].hasOpenItem = true;
      continue;
    }

    // Indented continuation line inside an open list item
    if (listStack.length > 0) {
      const leadingSpaces = rawLine.replace(/\t/g, '  ').match(/^(\s*)/)?.[1].length ?? 0;
      const top = listStack[listStack.length - 1];
      if (top.hasOpenItem && leadingSpaces >= top.indent + 2) {
        out.push(` ${renderInlineMarkdown(escapeHtml(trimmed), callouts, calloutStyles)}`);
        continue;
      }
      closeAllLists();
    }

    paragraphLines.push(rawLine);
  }

  if (inCodeBlock) {
    renderCodeBlock();
  }
  flushParagraph();
  flushQuote();
  closeAllLists();

  return out.join('\n');
}

function renderVariableRow(v: VariableTrace, index: number): string {
  const large = isLargeValue(v.value) || isLargeValue(v.previousValue);
  let valueHtml: string;
  if (large) {
    valueHtml = v.previousValue
      ? `<code class="var-prev">${escapeHtml(makeCompactPreview(v.previousValue))}</code> <span class="arrow">→</span> <code class="var-curr">${escapeHtml(makeCompactPreview(v.value))}</code>`
      : `<code class="var-curr">${escapeHtml(makeCompactPreview(v.value))}</code>`;
  } else if (v.previousValue !== undefined) {
    valueHtml = `<code class="var-prev">${escapeHtml(v.previousValue)}</code> <span class="arrow">→</span> <code class="var-curr">${escapeHtml(v.value)}</code>`;
  } else {
    valueHtml = `<code class="var-curr">${escapeHtml(v.value)}</code>`;
  }

  const noteHtml = v.note
    ? `<div class="var-note">${renderInlineMarkdown(escapeHtml(v.note), [])}</div>`
    : '';
  const viewLabel = v.previousValue ? 'Diff' : 'View';
  const actionsHtml = large
    ? `<span class="var-actions"><button type="button" class="mini-btn" data-action="inspectVariable" data-index="${index}">${viewLabel}</button><button type="button" class="mini-btn subtle" data-action="copyVariable" data-index="${index}" title="Copy value">Copy</button></span>`
    : `<span class="var-actions hover-reveal"><button type="button" class="mini-btn subtle" data-action="copyVariable" data-index="${index}" title="Copy value">Copy</button></span>`;

  return `<li class="var-item"><div class="var-header"><code class="var-name">${escapeHtml(v.name)}</code>${actionsHtml}</div><div class="var-val">${valueHtml}</div>${noteHtml}</li>`;
}

export interface ReaderStageMeta {
  title: string;
  summary?: string;
  stageNumber: number;
  totalStages: number;
  isFirstStepOfStage: boolean;
}

export interface ReaderPanePill {
  paneId: string;
  label: string;
  colorIndex: number;
  slot: number;
  status: 'active' | 'visible' | 'hidden';
  isVisible?: boolean;
  lastStepIndex?: number;
  firstStepIndex?: number;
}

export interface WalkthroughReaderHtmlOptions {
  nonce: string;
  host?: WalkthroughReaderHost;
  fontScale?: ReaderFontScale;
  layoutMode?: ReaderLayoutMode;
  walkthrough?: Walkthrough;
  stepIndex: number;
  isStale: boolean;
  activeCalloutIndex?: number;
  calloutStyles?: string[];
  stage?: ReaderStageMeta;
  panePills?: ReaderPanePill[];
}

function buildStepMenuHtml(walkthrough: Walkthrough, activeStepIndex: number): string {
  const paneColorById = new Map<string, number>();
  (walkthrough.panes ?? []).forEach((p, idx) => {
    paneColorById.set(p.id, idx % 4);
  });

  const renderStepItem = (step: WalkthroughStep, idx: number): string => {
    const isCurrent = idx === activeStepIndex;
    const paneIdx = step.pane !== undefined ? paneColorById.get(step.pane) : undefined;
    const paneDot =
      paneIdx !== undefined
        ? `<span class="step-menu-pane pane-color-${paneIdx}" title="${escapeAttr(step.pane ?? '')}">●</span>`
        : '';
    const fileBase = splitFileDisplay(step.filePath).base;
    return `<button type="button" class="step-menu-item${isCurrent ? ' current' : ''}" data-action="goToStep" data-index="${idx}"${isCurrent ? ' aria-current="step"' : ''}><span class="step-menu-num">${idx + 1}</span>${paneDot}<span class="step-menu-title">${escapeHtml(step.title)}</span><span class="step-menu-file muted">${escapeHtml(fileBase)}</span></button>`;
  };

  const stages = walkthrough.stages ?? [];
  const stageById = new Map(stages.map((s, i) => [s.id, { stage: s, number: i + 1 }]));
  const items: string[] = [];
  let lastStageId: string | undefined;

  for (let i = 0; i < walkthrough.steps.length; i++) {
    const step = walkthrough.steps[i];
    if (step.stageId && step.stageId !== lastStageId) {
      const stageInfo = stageById.get(step.stageId);
      if (stageInfo) {
        items.push(
          `<div class="step-menu-stage">Stage ${stageInfo.number} · ${escapeHtml(stageInfo.stage.title)}</div>`
        );
      }
      lastStageId = step.stageId;
    } else if (!step.stageId) {
      lastStageId = undefined;
    }
    items.push(renderStepItem(step, i));
  }

  return `<nav class="step-menu" id="step-menu" hidden aria-label="Jump to step">${items.join('')}</nav>`;
}

export function buildWalkthroughReaderHtml(options: WalkthroughReaderHtmlOptions): string {
  const {
    nonce,
    host = 'view',
    walkthrough,
    stepIndex,
    isStale,
    activeCalloutIndex,
    calloutStyles,
    stage,
    panePills,
  } = options;
  const fontScale = normalizeReaderFontScale(options.fontScale);
  const layoutMode = normalizeReaderLayoutMode(options.layoutMode);

  const step: WalkthroughStep | undefined = walkthrough?.steps[stepIndex];
  const total = walkthrough?.steps.length ?? 0;
  const stepNumber = stepIndex + 1;
  const hasPrev = stepIndex > 0;
  const hasNext = stepIndex < total - 1;
  const prevStep = hasPrev ? walkthrough?.steps[stepIndex - 1] : undefined;
  const nextStep = hasNext ? walkthrough?.steps[stepIndex + 1] : undefined;
  const stepKey = walkthrough ? `${walkthrough.id}:${stepIndex}` : '';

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
      ? `<div class="scenario-banner" title="Scenario: ${escapeAttr(walkthrough.scenario)}"><span class="scenario-label">Scenario</span><span class="scenario-text">${escapeHtml(walkthrough.scenario)}</span></div>`
      : '';

    const lineTag = formatLineTag(step.startLine, step.endLine);
    const fileParts = splitFileDisplay(step.filePath);
    const fileDirHtml = fileParts.dir
      ? `<span class="file-dir">${escapeHtml(fileParts.dir)}</span>`
      : '';
    const fileChipHtml = `<button type="button" class="file-chip" data-action="focusStep" title="Reveal ${escapeAttr(step.filePath)} (${lineTag}) in editor">${fileDirHtml}<span class="file-base">${escapeHtml(fileParts.base)} · ${lineTag}</span></button>`;

    const explanationHtml = renderSafeMarkdownToHtml(step.explanation, callouts, calloutStyles);

    const sideSections: string[] = [];

    if (step.diff?.summary) {
      sideSections.push(`
        <section class="meta-section change-section">
          <div class="section-header">
            <span class="section-label">Change Summary</span>
            <button type="button" class="mini-btn" data-action="showDiff" title="Open Step Diff">View Diff</button>
          </div>
          <div class="change-summary">${renderInlineMarkdown(escapeHtml(step.diff.summary), [])}</div>
        </section>
      `);
    }

    if (callouts.length > 0) {
      const calloutItems = callouts
        .map((c, idx) => {
          const styleClass = calloutStyles?.[idx] ?? `callout-${c.style ?? 'warning'}`;
          const isSelected = activeCalloutIndex === idx;
          const lineTagText = formatLineTag(c.startLine, c.endLine);
          const triggerAction = isSelected
            ? 'data-action="dismissCallout"'
            : `data-action="focusCallout" data-index="${idx}"`;
          const noteHtml = isSelected
            ? `<div class="callout-detail ${styleClass}" id="active-callout-detail"><div class="callout-detail-body markdown">${
                c.note
                  ? renderSafeMarkdownToHtml(c.note, [])
                  : '<p class="muted">Focused in editor.</p>'
              }</div></div>`
            : '';
          return `<li class="callout-item ${styleClass}${isSelected ? ' selected' : ''}"><button type="button" class="callout-trigger" ${triggerAction} aria-expanded="${isSelected ? 'true' : 'false'}"><span class="chip-dot"></span><span class="callout-label">${escapeHtml(c.label)}</span><span class="callout-lines muted">${lineTagText}</span><span class="callout-chevron" aria-hidden="true">${isSelected ? '▾' : '▸'}</span></button>${noteHtml}</li>`;
        })
        .join('');

      sideSections.push(`
        <section class="meta-section">
          <div class="section-header">
            <span class="section-label">Key Spots</span>
          </div>
          <ul class="callout-list">${calloutItems}</ul>
        </section>
      `);
    }

    if (variables.length > 0) {
      const varRows = variables.map((v, idx) => renderVariableRow(v, idx)).join('');
      const scenarioSub = walkthrough.scenario
        ? `<div class="section-sub">${escapeHtml(walkthrough.scenario)}</div>`
        : '';
      sideSections.push(`
        <section class="meta-section">
          <div class="section-header">
            <span class="section-label">Live Example Data</span>
            <span class="section-pill">Illustrative</span>
          </div>
          ${scenarioSub}
          <ul class="var-list">${varRows}</ul>
        </section>
      `);
    }

    if (calls.length > 0) {
      const callChips = calls
        .map(
          (target) =>
            `<button type="button" class="chip call-chip" data-action="navigateCall" data-target="${escapeAttr(target)}"><span class="call-icon">↗</span>${escapeHtml(target)}</button>`
        )
        .join('');
      sideSections.push(`
        <section class="meta-section">
          <div class="section-header">
            <span class="section-label">Flow / Calls</span>
          </div>
          <div class="chip-row">${callChips}</div>
        </section>
      `);
    }

    let paneBarHtml = '';
    if (panePills && panePills.length > 0) {
      const pillsHtml = panePills
        .map((p) => {
          const colorCls = `pane-color-${((p.colorIndex % 4) + 4) % 4}`;
          const visibleNow = p.isVisible ?? (p.status === 'active' || p.status === 'visible');
          const dot = p.status === 'active' ? '●' : visibleNow ? '○' : '◌';
          const stateCls =
            p.status === 'active' && !visibleNow ? 'pane-active pane-covered' : `pane-${p.status}`;
          let tooltip: string;
          if (p.status === 'active' && visibleNow) {
            tooltip = `Active step project (Col ${p.slot + 1}) — click to focus`;
          } else if (p.status === 'active' && !visibleNow) {
            tooltip = `Active step project (covered) — click to bring back to Col ${p.slot + 1}`;
          } else if (visibleNow) {
            tooltip = `Visible in Col ${p.slot + 1} — click to focus`;
          } else if (p.lastStepIndex !== undefined) {
            tooltip = `Hidden project (last seen Step ${p.lastStepIndex + 1}) — click to view in Col ${p.slot + 1}`;
          } else if (p.firstStepIndex !== undefined) {
            tooltip = `Upcoming project (first seen Step ${p.firstStepIndex + 1}) — click to view in Col ${p.slot + 1}`;
          } else {
            tooltip = p.label;
          }
          const colTag = visibleNow ? ` <span class="pane-col">Col ${p.slot + 1}</span>` : '';
          return `<button type="button" class="pane-pill ${colorCls} ${stateCls}" data-action="focusPane" data-target="${escapeAttr(p.paneId)}" title="${escapeAttr(tooltip)}"><span class="pane-dot">${dot}</span> ${escapeHtml(p.label)}${colTag}</button>`;
        })
        .join('');
      paneBarHtml = `<div class="pane-bar"><span class="pane-bar-label">Projects</span>${pillsHtml}</div>`;
    }

    let stageHtml = '';
    if (stage) {
      const summaryHtml =
        stage.isFirstStepOfStage && stage.summary
          ? `<div class="stage-summary">${renderInlineMarkdown(escapeHtml(stage.summary), [])}</div>`
          : '';
      stageHtml = `<div class="stage-banner${stage.isFirstStepOfStage ? ' stage-first' : ''}"><div class="stage-eyebrow">Stage ${stage.stageNumber}/${stage.totalStages} · ${escapeHtml(stage.title)}</div>${summaryHtml}</div>`;
    }

    const stepMenuHtml = buildStepMenuHtml(walkthrough, stepIndex);
    const minScale = READER_FONT_SCALES[0];
    const maxScale = READER_FONT_SCALES[READER_FONT_SCALES.length - 1];
    const resetLabel = fontScale === 100 ? '100%' : `${fontScale}% ↺`;
    const fontPopoverHtml = `
      <div class="font-popover" id="font-menu" hidden role="dialog" aria-label="Reader display options">
        <div class="popover-row">
          <span class="popover-label">Text</span>
          <div class="popover-group" role="group" aria-label="Reader text size">
            <button type="button" class="mini-btn" data-font-op="dec"${fontScale <= minScale ? ' disabled' : ''} title="Decrease text size">A−</button>
            <button type="button" class="mini-btn subtle" data-font-op="reset"${fontScale === 100 ? ' disabled' : ''} title="Reset to VS Code default size">${resetLabel}</button>
            <button type="button" class="mini-btn" data-font-op="inc"${fontScale >= maxScale ? ' disabled' : ''} title="Increase text size">A+</button>
          </div>
        </div>
        <div class="popover-row popover-layout-row">
          <span class="popover-label">Layout</span>
          <div class="popover-group" role="group" aria-label="Wide layout mode">
            <button type="button" class="mini-btn subtle${layoutMode === 'auto' ? ' active' : ''}" data-layout-mode="auto" aria-pressed="${layoutMode === 'auto' ? 'true' : 'false'}" title="Stacked in tall windows, 2 columns in short panels">Auto</button>
            <button type="button" class="mini-btn subtle${layoutMode === 'stacked' ? ' active' : ''}" data-layout-mode="stacked" aria-pressed="${layoutMode === 'stacked' ? 'true' : 'false'}" title="Full-width explanation with extras underneath">Stacked</button>
            <button type="button" class="mini-btn subtle${layoutMode === 'split' ? ' active' : ''}" data-layout-mode="split" aria-pressed="${layoutMode === 'split' ? 'true' : 'false'}" title="Side-by-side explanation and extras">2 Cols</button>
          </div>
        </div>
      </div>
    `;

    const stepFooterHtml =
      total > 1
        ? `
          <nav class="step-footer" aria-label="Step navigation">
            ${
              prevStep
                ? `<button type="button" class="footer-nav footer-prev" data-action="prev"><span class="footer-eyebrow">← Previous</span><span class="footer-title">${escapeHtml(prevStep.title)}</span></button>`
                : '<span></span>'
            }
            ${
              nextStep
                ? `<button type="button" class="footer-nav footer-next" data-action="next"><span class="footer-eyebrow">Next →</span><span class="footer-title">${escapeHtml(nextStep.title)}</span></button>`
                : '<span class="footer-end muted">End of walkthrough</span>'
            }
          </nav>
        `
        : '';

    bodyHtml = `
      <header class="topbar">
        <div class="toolbar">
          <div class="toolbar-meta">
            <button type="button" class="step-counter" data-toggle="step-menu" aria-expanded="false" aria-controls="step-menu" title="Jump to any step">Step ${stepNumber}/${total} <span class="caret" aria-hidden="true">▾</span></button>
            <span class="wt-title" title="${escapeAttr(walkthrough.title)}">${escapeHtml(walkthrough.title)}</span>
          </div>
          <div class="toolbar-actions">
            <button type="button" class="nav-btn subtle font-toggle" data-toggle="font-menu" aria-expanded="false" aria-controls="font-menu" title="Adjust Reader text size & layout">Aa</button>
            ${step.diff ? '<button type="button" class="nav-btn" data-action="showDiff" title="Open Step Diff">Diff</button>' : ''}
            <button type="button" class="nav-btn" data-action="prev"${hasPrev ? '' : ' disabled'} title="Previous Step (Alt+Shift+Left)">← Prev</button>
            <button type="button" class="nav-btn primary" data-action="next"${hasNext ? '' : ' disabled'} title="Next Step (Alt+Shift+Right)">Next →</button>
          </div>
        </div>
        <progress class="step-progress" value="${stepNumber}" max="${Math.max(1, total)}" aria-label="Walkthrough progress"></progress>
        ${stepMenuHtml}
        ${fontPopoverHtml}
      </header>
      ${paneBarHtml}
      <main class="content${hasSideMeta ? ' two-col' : ' single-col'}" data-step-key="${escapeAttr(stepKey)}">
        <article class="narrative">
          ${staleHtml}
          ${scenarioHtml}
          ${stageHtml}
          <div class="step-header">
            <h2 class="step-heading">${badgeHtml}<span>${escapeHtml(step.title)}</span></h2>
            <div class="step-location">${fileChipHtml}</div>
          </div>
          <div class="markdown">${explanationHtml}</div>
        </article>
        ${hasSideMeta ? `<aside class="meta-pane">${sideSections.join('')}</aside>` : ''}
        ${stepFooterHtml}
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
      --reader-border: var(--vscode-panel-border, var(--vscode-widget-border, rgba(128, 128, 128, 0.24)));
      --reader-surface: var(--vscode-textBlockQuote-background, rgba(128, 128, 128, 0.08));
      --reader-code-bg: var(--vscode-textCodeBlock-background, rgba(128, 128, 128, 0.12));
      --reader-font-scale: 1;
    }
    body.scale-85 { --reader-font-scale: 0.85; }
    body.scale-90 { --reader-font-scale: 0.9; }
    body.scale-95 { --reader-font-scale: 0.95; }
    body.scale-100 { --reader-font-scale: 1; }
    body.scale-110 { --reader-font-scale: 1.1; }
    body.scale-120 { --reader-font-scale: 1.2; }
    body.scale-130 { --reader-font-scale: 1.3; }
    body.scale-140 { --reader-font-scale: 1.4; }
    * {
      box-sizing: border-box;
    }
    html, body {
      margin: 0;
      padding: 0;
      height: 100%;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size, 13px);
      line-height: 1.55;
      color: var(--vscode-foreground);
      background: var(--vscode-panel-background, var(--vscode-sideBar-background, var(--vscode-editor-background)));
    }
    body[data-host="editor"] {
      background: var(--vscode-editor-background);
    }
    body {
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .content {
      font-size: calc(var(--vscode-font-size, 13px) * var(--reader-font-scale, 1));
    }

    /* Sticky single-row topbar + thin progress track */
    .topbar {
      position: relative;
      flex: 0 0 auto;
      background: var(--vscode-sideBarSectionHeader-background, transparent);
      border-bottom: 1px solid var(--reader-border);
      z-index: 20;
    }
    body[data-host="editor"] .topbar {
      background: var(--vscode-editorGroupHeader-tabsBackground, var(--vscode-sideBarSectionHeader-background, transparent));
    }
    .toolbar {
      display: flex;
      flex-wrap: nowrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 12px;
      min-height: 36px;
    }
    .toolbar-meta {
      display: flex;
      flex-wrap: nowrap;
      align-items: center;
      gap: 8px;
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
    }
    .step-counter {
      font-family: inherit;
      font-weight: 600;
      font-size: 0.86em;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid transparent;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
      flex: 0 0 auto;
      white-space: nowrap;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .step-counter:hover {
      filter: brightness(1.08);
    }
    .step-counter .caret {
      font-size: 0.85em;
      opacity: 0.85;
    }
    .wt-title {
      font-weight: 600;
      font-size: 0.94em;
      opacity: 0.85;
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .toolbar-actions {
      display: flex;
      flex-wrap: nowrap;
      align-items: center;
      gap: 5px;
      flex: 0 0 auto;
    }
    .nav-btn.subtle {
      background: transparent;
      color: var(--vscode-foreground);
      border-color: var(--reader-border);
    }
    .nav-btn.subtle:hover:not(:disabled) {
      background: var(--vscode-list-hoverBackground);
    }
    .font-toggle {
      font-weight: 600;
      padding: 3px 7px;
      letter-spacing: -0.02em;
    }

    /* Quick step-jump dropdown & font-size popover */
    .step-menu {
      position: absolute;
      top: 100%;
      left: 8px;
      right: 8px;
      max-width: 440px;
      max-height: 62vh;
      overflow-y: auto;
      margin-top: 4px;
      padding: 6px;
      border-radius: 6px;
      border: 1px solid var(--vscode-menu-border, var(--reader-border));
      background: var(--vscode-menu-background, var(--vscode-editorWidget-background, var(--vscode-editor-background)));
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.28);
      display: flex;
      flex-direction: column;
      gap: 2px;
      z-index: 30;
    }
    .step-menu[hidden],
    .font-popover[hidden] {
      display: none;
    }
    .step-menu-stage {
      font-size: 0.75em;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--vscode-textLink-foreground);
      padding: 7px 8px 3px;
    }
    .step-menu-stage:first-child {
      padding-top: 3px;
    }
    .step-menu-item {
      font-family: inherit;
      font-size: 0.9em;
      width: 100%;
      text-align: left;
      padding: 6px 8px;
      border-radius: 4px;
      border: none;
      background: transparent;
      color: var(--vscode-foreground);
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 7px;
    }
    .step-menu-item:hover {
      background: var(--vscode-list-hoverBackground);
    }
    .step-menu-item.current {
      background: var(--vscode-list-activeSelectionBackground);
      color: var(--vscode-list-activeSelectionForeground);
      font-weight: 600;
    }
    .step-menu-num {
      font-size: 0.85em;
      min-width: 18px;
      opacity: 0.72;
      flex: 0 0 auto;
    }
    .step-menu-pane {
      color: var(--pane-accent);
      font-size: 0.8em;
      flex: 0 0 auto;
    }
    .step-menu-title {
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .step-menu-file {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.82em;
      flex: 0 0 auto;
      max-width: 120px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .font-popover {
      position: absolute;
      top: 100%;
      right: 10px;
      margin-top: 4px;
      padding: 8px 10px;
      border-radius: 6px;
      border: 1px solid var(--vscode-menu-border, var(--reader-border));
      background: var(--vscode-menu-background, var(--vscode-editorWidget-background, var(--vscode-editor-background)));
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.28);
      display: flex;
      flex-direction: column;
      gap: 7px;
      z-index: 30;
    }
    .popover-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .popover-layout-row {
      display: none;
    }
    @media (min-width: 720px) {
      .popover-layout-row {
        display: flex;
      }
    }
    .popover-label {
      font-size: 0.78em;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      opacity: 0.72;
      min-width: 44px;
    }
    .popover-group {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .font-popover .mini-btn {
      font-size: 0.86em;
      padding: 3px 9px;
    }
    .font-popover .mini-btn.active {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border-color: var(--vscode-button-background);
      opacity: 1;
    }
    .font-popover .mini-btn:disabled {
      opacity: 0.45;
      cursor: default;
    }
    .step-progress {
      display: block;
      width: 100%;
      height: 2px;
      border: 0;
      appearance: none;
      -webkit-appearance: none;
      background: transparent;
    }
    .step-progress::-webkit-progress-bar {
      background: transparent;
    }
    .step-progress::-webkit-progress-value {
      background: var(--vscode-progressBar-background, var(--vscode-button-background, #0078d4));
      transition: width 120ms ease;
    }

    .nav-btn {
      font-family: inherit;
      font-size: 0.88em;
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
    .nav-btn:disabled {
      opacity: 0.4;
      cursor: default;
    }
    @media (max-width: 360px) {
      .toolbar {
        padding: 5px 8px;
        gap: 6px;
      }
      .wt-title {
        display: none;
      }
      .nav-btn {
        padding: 3px 7px;
      }
    }

    /* Multi-pane project bar */
    .pane-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      padding: 5px 12px;
      border-bottom: 1px solid var(--reader-border);
      background: var(--reader-surface);
      flex: 0 0 auto;
    }
    .pane-bar-label {
      font-size: 0.74em;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      opacity: 0.65;
      margin-right: 2px;
    }
    .pane-color-0 { --pane-accent: #d99b26; --pane-bg: rgba(217, 155, 38, 0.16); }
    .pane-color-1 { --pane-accent: #58a6ff; --pane-bg: rgba(88, 166, 255, 0.16); }
    .pane-color-2 { --pane-accent: #3fb950; --pane-bg: rgba(63, 185, 80, 0.16); }
    .pane-color-3 { --pane-accent: #a371f7; --pane-bg: rgba(163, 113, 247, 0.16); }
    body.vscode-light .pane-color-0 { --pane-accent: #9a6700; --pane-bg: rgba(154, 103, 0, 0.12); }
    body.vscode-light .pane-color-1 { --pane-accent: #0969da; --pane-bg: rgba(9, 105, 218, 0.11); }
    body.vscode-light .pane-color-2 { --pane-accent: #1a7f37; --pane-bg: rgba(26, 127, 55, 0.11); }
    body.vscode-light .pane-color-3 { --pane-accent: #8250df; --pane-bg: rgba(130, 80, 223, 0.11); }
    .pane-pill {
      font-family: inherit;
      font-size: 0.83em;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--pane-accent);
      background: transparent;
      color: var(--vscode-foreground);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .pane-pill:hover {
      background: var(--vscode-list-hoverBackground);
    }
    .pane-pill.pane-active {
      background: var(--pane-bg);
      font-weight: 600;
    }
    .pane-pill.pane-covered {
      border-style: dashed;
      opacity: 0.88;
    }
    .pane-pill.pane-visible {
      opacity: 0.9;
    }
    .pane-pill.pane-hidden {
      border-style: dashed;
      opacity: 0.68;
    }
    .pane-dot {
      color: var(--pane-accent);
      font-size: 0.9em;
      line-height: 1;
    }
    .pane-col {
      font-size: 0.84em;
      opacity: 0.72;
    }

    /* Adaptive content container: Sidebar (1-col), Bottom Panel (2-col independent scroll), Wide Editor/Window (full-width stacked or split) */
    .content {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      padding: 14px 16px 24px;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 18px;
      align-content: start;
    }
    .narrative {
      min-width: 0;
    }
    .meta-pane {
      display: flex;
      flex-direction: column;
      gap: 14px;
      min-width: 0;
      border-top: 1px solid var(--reader-border);
      padding-top: 14px;
    }

    /* Wide layouts (>= 720px): full-width fluid canvas */
    @media (min-width: 720px) {
      .content {
        padding: 18px 24px 28px;
      }

      /* Stacked extras grid in wide view: fills horizontal space cleanly below full-width narrative */
      body[data-layout="stacked"] .content.two-col .meta-pane {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 18px 24px;
        align-items: start;
        padding-top: 18px;
      }
      body[data-layout="stacked"] .content.two-col .meta-pane > .change-section,
      body[data-layout="stacked"] .content.two-col .meta-pane > .meta-section:only-child {
        grid-column: 1 / -1;
      }

      /* Explicit 2-column split mode on any wide viewport */
      body[data-layout="split"] .content.two-col {
        grid-template-columns: minmax(0, 1fr) clamp(280px, 33%, 420px);
        gap: 24px;
      }
      body[data-layout="split"] .content.two-col .narrative {
        grid-column: 1;
        grid-row: 1;
      }
      body[data-layout="split"] .content.two-col .meta-pane {
        grid-column: 2;
        grid-row: 1 / span 2;
        border-top: none;
        padding-top: 0;
        border-left: 1px solid var(--reader-border);
        padding-left: 20px;
        align-self: start;
        position: sticky;
        top: 0;
      }
      body[data-layout="split"] .content.two-col .step-footer {
        grid-column: 1;
        grid-row: 2;
      }
    }

    /* Bottom Panel geometry (wide & short): Auto defaults to 2-col independent scroll */
    @media (min-width: 720px) and (max-height: 500px) {
      body[data-layout="auto"] .content.two-col,
      body[data-layout="split"] .content.two-col {
        grid-template-columns: minmax(0, 1.48fr) minmax(260px, 1fr);
        gap: 22px;
        overflow: hidden;
        padding: 12px 18px 0;
        align-content: stretch;
        grid-template-rows: minmax(0, 1fr);
      }
      body[data-layout="auto"] .content.two-col .narrative,
      body[data-layout="split"] .content.two-col .narrative {
        grid-column: 1;
        grid-row: 1;
        overflow-y: auto;
        min-height: 0;
        padding-bottom: 18px;
        padding-right: 6px;
      }
      body[data-layout="auto"] .content.two-col .meta-pane,
      body[data-layout="split"] .content.two-col .meta-pane {
        grid-column: 2;
        grid-row: 1;
        position: static;
        align-self: stretch;
        border-top: none;
        padding-top: 0;
        border-left: 1px solid var(--reader-border);
        padding-left: 18px;
        overflow-y: auto;
        min-height: 0;
        padding-bottom: 18px;
        padding-right: 6px;
      }
      body[data-layout="auto"] .content.two-col .step-footer,
      body[data-layout="split"] .content.two-col .step-footer {
        display: none;
      }
    }

    /* Editor tab / Floating window geometry (wide & tall): 100% full width + airy reading rhythm */
    @media (min-width: 720px) and (min-height: 501px) {
      .content {
        padding: 24px 30px 40px;
        gap: 22px;
      }
      /* Auto defaults to full-width stacked with 2-col extras grid underneath */
      body[data-layout="auto"] .content.two-col .meta-pane {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 20px 26px;
        align-items: start;
        padding-top: 20px;
      }
      body[data-layout="auto"] .content.two-col .meta-pane > .change-section,
      body[data-layout="auto"] .content.two-col .meta-pane > .meta-section:only-child {
        grid-column: 1 / -1;
      }
      body[data-layout="split"] .content.two-col {
        gap: 28px;
      }
      body[data-layout="split"] .content.two-col .meta-pane {
        padding-left: 24px;
        gap: 18px;
      }

      /* More generous typography & vertical rhythm when plenty of reading space is available */
      .step-header {
        margin-bottom: 16px;
      }
      .step-heading {
        font-size: 1.38em;
        line-height: 1.32;
      }
      .markdown {
        font-size: 1.07em;
        line-height: 1.76;
      }
      .markdown p {
        margin: 0 0 14px;
      }
      .markdown h3 {
        margin: 22px 0 9px;
        font-size: 1.15em;
      }
      .markdown h4 {
        margin: 16px 0 6px;
        font-size: 1.05em;
      }
      .markdown ul, .markdown ol {
        margin: 8px 0 14px;
      }
      .markdown li {
        margin-bottom: 6px;
      }
      .markdown .code-block {
        margin: 12px 0 16px;
      }
      .markdown pre {
        padding: 11px 14px;
        line-height: 1.56;
      }
      .markdown blockquote {
        margin: 12px 0 15px;
        padding: 9px 14px;
      }
      .markdown .table-wrap {
        margin: 13px 0 16px;
      }
      .markdown th, .markdown td {
        padding: 8px 11px;
      }
      .callout-list {
        gap: 8px;
      }
      .callout-trigger {
        padding: 8px 10px;
      }
      .callout-detail {
        padding: 9px 12px 11px;
      }
      .var-list {
        gap: 9px;
      }
      .var-item {
        padding: 9px 11px;
      }
    }

    /* Context banners & step header */
    .stale-banner {
      margin-bottom: 10px;
      padding: 7px 10px;
      border-radius: 5px;
      border-left: 3px solid #cca700;
      background: rgba(204, 167, 0, 0.14);
      font-size: 0.91em;
    }
    body.vscode-light .stale-banner {
      border-left-color: #9a6700;
      background: rgba(154, 103, 0, 0.1);
    }
    .scenario-banner {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 6px;
      margin-bottom: 10px;
      padding: 5px 9px;
      border-radius: 5px;
      background: var(--reader-surface);
      border: 1px solid var(--reader-border);
      font-size: 0.88em;
    }
    .scenario-label {
      font-size: 0.8em;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      opacity: 0.72;
      flex: 0 0 auto;
    }
    .scenario-text {
      opacity: 0.92;
      overflow-wrap: anywhere;
    }
    .stage-banner {
      margin-bottom: 8px;
    }
    .stage-banner.stage-first {
      padding: 8px 11px;
      border-radius: 5px;
      border-left: 3px solid var(--vscode-textLink-foreground);
      background: var(--reader-surface);
      margin-bottom: 12px;
    }
    .stage-eyebrow {
      font-size: 0.78em;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--vscode-textLink-foreground);
    }
    .stage-summary {
      margin-top: 3px;
      font-size: 0.92em;
      opacity: 0.9;
    }
    .step-header {
      margin-bottom: 12px;
    }
    .step-heading {
      margin: 0;
      font-size: 1.28em;
      font-weight: 650;
      line-height: 1.3;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 7px;
    }
    .step-location {
      margin-top: 6px;
      display: flex;
      align-items: center;
    }
    .file-chip {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.84em;
      padding: 2px 8px;
      border-radius: 4px;
      border: 1px solid var(--reader-border);
      background: var(--reader-code-bg);
      color: var(--vscode-textLink-foreground);
      cursor: pointer;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      text-align: left;
    }
    .file-chip:hover {
      background: var(--vscode-list-hoverBackground);
    }
    .file-dir {
      opacity: 0.68;
      color: var(--vscode-foreground);
    }

    /* Typed badges & callout palette (dark + light contrast safe) */
    .badge {
      font-size: 0.66em;
      font-weight: 700;
      letter-spacing: 0.04em;
      padding: 2px 6px;
      border-radius: 3px;
      vertical-align: middle;
      flex: 0 0 auto;
    }
    .badge-info { color: #3794ff; background: rgba(55, 148, 255, 0.16); }
    .badge-warning { color: #cca700; background: rgba(204, 167, 0, 0.18); }
    .badge-tip { color: #3fb950; background: rgba(63, 185, 80, 0.16); }
    .badge-breaking { color: #f14c4c; background: rgba(241, 76, 76, 0.16); }
    .badge-new { color: #a371f7; background: rgba(163, 113, 247, 0.16); }
    .badge-concept { color: #2dd4bf; background: rgba(45, 212, 191, 0.16); }
    body.vscode-light .badge-info { color: #0969da; background: rgba(9, 105, 218, 0.12); }
    body.vscode-light .badge-warning { color: #9a6700; background: rgba(154, 103, 0, 0.13); }
    body.vscode-light .badge-tip { color: #1a7f37; background: rgba(26, 127, 55, 0.12); }
    body.vscode-light .badge-breaking { color: #cf222e; background: rgba(207, 34, 46, 0.12); }
    body.vscode-light .badge-new { color: #8250df; background: rgba(130, 80, 223, 0.12); }
    body.vscode-light .badge-concept { color: #0f766e; background: rgba(15, 118, 110, 0.12); }

    .callout-focus { --chip-accent: #38bdf8; }
    .callout-info { --chip-accent: #a855f7; }
    .callout-added { --chip-accent: #22c55e; }
    .callout-warning { --chip-accent: #eab308; }
    .callout-contrast { --chip-accent: #f43f5e; }
    body.vscode-light .callout-focus { --chip-accent: #0284c7; }
    body.vscode-light .callout-info { --chip-accent: #7e22ce; }
    body.vscode-light .callout-added { --chip-accent: #15803d; }
    body.vscode-light .callout-warning { --chip-accent: #a16207; }
    body.vscode-light .callout-contrast { --chip-accent: #be123c; }

    /* Prose & Markdown typography */
    .markdown {
      font-size: 1.04em;
      line-height: 1.64;
      overflow-wrap: break-word;
    }
    .markdown p {
      margin: 0 0 11px;
    }
    .markdown p:last-child {
      margin-bottom: 0;
    }
    .markdown h3 {
      margin: 16px 0 7px;
      padding-bottom: 3px;
      font-size: 1.12em;
      font-weight: 650;
      border-bottom: 1px solid var(--reader-border);
    }
    .markdown h4 {
      margin: 13px 0 5px;
      font-size: 1.03em;
      font-weight: 650;
    }
    .markdown hr {
      border: 0;
      border-top: 1px solid var(--reader-border);
      margin: 14px 0;
    }
    .markdown ul, .markdown ol {
      margin: 6px 0 11px;
      padding-left: 20px;
    }
    .markdown ul ul, .markdown ul ol, .markdown ol ul, .markdown ol ol {
      margin: 4px 0 4px;
    }
    .markdown li {
      margin-bottom: 4px;
    }
    .markdown li:last-child {
      margin-bottom: 0;
    }
    .markdown code {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.9em;
      padding: 1px 5px;
      border-radius: 4px;
      background: var(--reader-code-bg);
      border: 1px solid rgba(128, 128, 128, 0.16);
      overflow-wrap: anywhere;
    }
    .markdown .code-block {
      position: relative;
      margin: 9px 0 12px;
      border-radius: 5px;
      border: 1px solid var(--reader-border);
      background: var(--reader-code-bg);
      overflow: hidden;
    }
    .markdown .code-lang {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.75em;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      opacity: 0.65;
      padding: 3px 10px 0;
    }
    .markdown pre {
      margin: 0;
      padding: 8px 11px;
      overflow-x: auto;
      line-height: 1.48;
    }
    .markdown pre code {
      padding: 0;
      border: none;
      background: transparent;
      overflow-wrap: normal;
      font-size: 0.89em;
    }
    .markdown blockquote {
      margin: 9px 0 11px;
      padding: 7px 11px;
      border-radius: 0 5px 5px 0;
      border-left: 3px solid var(--vscode-textBlockQuote-border, var(--vscode-textLink-foreground));
      background: var(--reader-surface);
    }
    .markdown blockquote p {
      margin: 0 0 6px;
    }
    .markdown blockquote p:last-child {
      margin-bottom: 0;
    }
    .markdown .table-wrap {
      margin: 10px 0 12px;
      overflow-x: auto;
      border: 1px solid var(--reader-border);
      border-radius: 5px;
    }
    .markdown table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.92em;
      line-height: 1.45;
    }
    .markdown th, .markdown td {
      padding: 6px 9px;
      border-bottom: 1px solid var(--reader-border);
      text-align: left;
      vertical-align: top;
    }
    .markdown tr:last-child td {
      border-bottom: none;
    }
    .markdown thead th {
      font-weight: 650;
      background: var(--reader-surface);
    }
    .markdown th.align-center, .markdown td.align-center {
      text-align: center;
    }
    .markdown th.align-right, .markdown td.align-right {
      text-align: right;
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
      font-size: 0.9em;
      padding: 1px 6px;
      border-radius: 4px;
      border: 1px solid var(--chip-accent, #cca700);
      background: transparent;
      color: var(--vscode-foreground);
      cursor: pointer;
      vertical-align: baseline;
    }
    .inline-callout-link:hover {
      background: var(--vscode-list-hoverBackground);
    }

    /* Metadata sections */
    .meta-section {
      min-width: 0;
    }
    .section-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 7px;
    }
    .section-label {
      font-size: 0.77em;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      opacity: 0.74;
    }
    .section-pill {
      font-size: 0.74em;
      padding: 1px 6px;
      border-radius: 999px;
      border: 1px solid var(--reader-border);
      opacity: 0.75;
    }
    .section-sub {
      font-size: 0.86em;
      opacity: 0.78;
      margin: -3px 0 7px;
      overflow-wrap: anywhere;
    }
    .change-section {
      padding: 9px 11px;
      border-radius: 6px;
      border: 1px solid var(--reader-border);
      background: var(--reader-surface);
    }
    .change-summary {
      font-size: 0.93em;
      line-height: 1.5;
    }

    /* Key spots accordion & Calls chips */
    .callout-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .callout-item {
      border-radius: 5px;
      border: 1px solid var(--reader-border);
      border-left: 3px solid var(--chip-accent, #cca700);
      background: var(--reader-code-bg);
      overflow: hidden;
    }
    .callout-item.selected {
      border-color: var(--chip-accent, var(--vscode-focusBorder));
      background: var(--reader-surface);
    }
    .callout-trigger {
      font-family: inherit;
      font-size: 0.88em;
      width: 100%;
      padding: 6px 9px;
      border: none;
      background: transparent;
      color: var(--vscode-foreground);
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 7px;
      text-align: left;
    }
    .callout-trigger:hover {
      background: var(--vscode-list-hoverBackground);
    }
    .callout-item.selected .callout-trigger {
      font-weight: 600;
    }
    .callout-label {
      flex: 1 1 auto;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .callout-lines {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.86em;
      flex: 0 0 auto;
      white-space: nowrap;
    }
    .callout-chevron {
      font-size: 0.85em;
      opacity: 0.72;
      flex: 0 0 auto;
    }
    .callout-detail {
      padding: 7px 10px 9px;
      border-top: 1px solid var(--reader-border);
    }
    .callout-detail-body {
      font-size: 0.93em;
      line-height: 1.55;
    }
    .chip-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .chip {
      font-family: inherit;
      font-size: 0.87em;
      padding: 4px 9px;
      border-radius: 5px;
      border: 1px solid var(--chip-accent, var(--reader-border));
      background: var(--reader-code-bg);
      color: var(--vscode-foreground);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      max-width: 100%;
    }
    .chip:hover {
      background: var(--vscode-list-hoverBackground);
    }
    .chip-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--chip-accent, var(--vscode-textLink-foreground));
      flex: 0 0 auto;
    }
    .call-chip {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.85em;
      border-color: var(--reader-border);
      color: var(--vscode-textLink-foreground);
    }
    .call-icon {
      opacity: 0.72;
      font-family: var(--vscode-font-family);
    }

    /* Reading footer at bottom of narrative */
    .step-footer {
      margin-top: 4px;
      padding-top: 16px;
      border-top: 1px solid var(--reader-border);
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
      align-items: stretch;
    }
    .footer-nav {
      font-family: inherit;
      padding: 8px 10px;
      border-radius: 5px;
      border: 1px solid var(--reader-border);
      background: var(--reader-surface);
      color: var(--vscode-foreground);
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 2px;
      text-align: left;
      min-width: 0;
    }
    .footer-nav:hover {
      background: var(--vscode-list-hoverBackground);
      border-color: var(--vscode-textLink-foreground);
    }
    .footer-next {
      text-align: right;
      align-items: flex-end;
    }
    .footer-eyebrow {
      font-size: 0.76em;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--vscode-textLink-foreground);
    }
    .footer-title {
      font-size: 0.9em;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 100%;
    }
    .footer-end {
      font-size: 0.86em;
      align-self: center;
      justify-self: end;
    }
    @media (max-width: 420px) {
      .step-footer {
        grid-template-columns: 1fr;
      }
      .step-footer > span:empty {
        display: none;
      }
      .footer-next {
        text-align: left;
        align-items: flex-start;
      }
      .footer-end {
        justify-self: start;
      }
    }

    /* Variable cards (two-tier layout for clean sideview scanning) */
    .var-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .var-item {
      padding: 7px 9px;
      border-radius: 5px;
      border: 1px solid var(--reader-border);
      background: var(--reader-code-bg);
    }
    .var-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 3px;
    }
    .var-name {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.9em;
      font-weight: 650;
      overflow-wrap: anywhere;
    }
    .var-actions {
      display: inline-flex;
      gap: 4px;
      flex: 0 0 auto;
    }
    .var-actions.hover-reveal {
      opacity: 0.45;
      transition: opacity 100ms ease;
    }
    .var-item:hover .var-actions.hover-reveal,
    .var-item:focus-within .var-actions.hover-reveal {
      opacity: 1;
    }
    .var-val {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.89em;
      line-height: 1.45;
      overflow-wrap: anywhere;
    }
    .var-prev {
      opacity: 0.68;
      text-decoration: line-through;
    }
    .var-curr {
      font-weight: 500;
    }
    .var-note {
      margin-top: 4px;
      font-size: 0.87em;
      line-height: 1.45;
      opacity: 0.82;
    }

    .mini-btn {
      font-family: inherit;
      font-size: 0.79em;
      padding: 2px 7px;
      border-radius: 3px;
      border: 1px solid var(--reader-border);
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
      cursor: pointer;
      white-space: nowrap;
    }
    .mini-btn:hover {
      background: var(--vscode-button-secondaryHoverBackground);
    }
    .mini-btn.subtle {
      background: transparent;
      color: var(--vscode-foreground);
      opacity: 0.82;
    }
    .mini-btn.subtle:hover {
      opacity: 1;
      background: var(--vscode-list-hoverBackground);
    }
    .arrow {
      opacity: 0.68;
      margin: 0 2px;
    }
    .muted {
      opacity: 0.72;
    }
    .empty-state {
      padding: 24px 18px;
    }
    .empty-title {
      margin: 0 0 6px;
      font-size: 1.08em;
      font-weight: 600;
    }
  </style>
</head>
<body data-host="${host}" data-layout="${layoutMode}" class="scale-${fontScale}">
  ${bodyHtml}
  <script nonce="${nonce}">
    (function () {
      const vscode = acquireVsCodeApi();
      const FONT_SCALES = ${JSON.stringify(READER_FONT_SCALES)};
      let currentScale = ${fontScale};
      const contentEl = document.querySelector('.content');
      const narrativeEl = document.querySelector('.narrative');
      const metaEl = document.querySelector('.meta-pane');
      const stepMenuEl = document.getElementById('step-menu');
      const fontMenuEl = document.getElementById('font-menu');
      const currentStepKey = contentEl ? contentEl.getAttribute('data-step-key') || '' : '';

      const setMenuOpen = (id, open) => {
        const menu = document.getElementById(id);
        const toggle = document.querySelector('[data-toggle="' + id + '"]');
        if (menu) {
          menu.hidden = !open;
        }
        if (toggle) {
          toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        }
      };

      const closePopovers = () => {
        setMenuOpen('step-menu', false);
        setMenuOpen('font-menu', false);
      };

      const applyFontScale = (nextScale) => {
        for (const s of FONT_SCALES) {
          document.body.classList.remove('scale-' + s);
        }
        document.body.classList.add('scale-' + nextScale);
        currentScale = nextScale;
        const decBtn = document.querySelector('[data-font-op="dec"]');
        const resetBtn = document.querySelector('[data-font-op="reset"]');
        const incBtn = document.querySelector('[data-font-op="inc"]');
        if (decBtn) {
          decBtn.disabled = nextScale <= FONT_SCALES[0];
        }
        if (incBtn) {
          incBtn.disabled = nextScale >= FONT_SCALES[FONT_SCALES.length - 1];
        }
        if (resetBtn) {
          resetBtn.disabled = nextScale === 100;
          resetBtn.textContent = nextScale === 100 ? '100%' : nextScale + '% ↺';
        }
        vscode.postMessage({ action: 'setFontScale', scale: nextScale });
      };

      const applyLayoutMode = (nextMode) => {
        document.body.setAttribute('data-layout', nextMode);
        document.querySelectorAll('[data-layout-mode]').forEach((el) => {
          const active = el.getAttribute('data-layout-mode') === nextMode;
          el.classList.toggle('active', active);
          el.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        vscode.postMessage({ action: 'setLayoutMode', mode: nextMode });
      };

      const saveScrollState = (scrollToCallout) => {
        if (!currentStepKey) {
          return;
        }
        vscode.setState({
          stepKey: currentStepKey,
          contentTop: contentEl ? contentEl.scrollTop : 0,
          narrativeTop: narrativeEl ? narrativeEl.scrollTop : 0,
          metaTop: metaEl ? metaEl.scrollTop : 0,
          scrollToCallout: Boolean(scrollToCallout),
        });
      };

      const prevState = vscode.getState();
      if (prevState && currentStepKey && prevState.stepKey === currentStepKey) {
        if (contentEl && typeof prevState.contentTop === 'number') {
          contentEl.scrollTop = prevState.contentTop;
        }
        if (narrativeEl && typeof prevState.narrativeTop === 'number') {
          narrativeEl.scrollTop = prevState.narrativeTop;
        }
        if (metaEl && typeof prevState.metaTop === 'number') {
          metaEl.scrollTop = prevState.metaTop;
        }
        if (prevState.scrollToCallout) {
          const detail = document.getElementById('active-callout-detail');
          if (detail) {
            detail.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          }
          saveScrollState(false);
        }
      } else if (currentStepKey) {
        vscode.setState({ stepKey: currentStepKey, contentTop: 0, narrativeTop: 0, metaTop: 0, scrollToCallout: false });
      }

      document.addEventListener('click', (event) => {
        const target = event.target;
        const toggleBtn = target && target.closest ? target.closest('[data-toggle]') : null;
        if (toggleBtn) {
          const menuId = toggleBtn.getAttribute('data-toggle');
          const menu = menuId ? document.getElementById(menuId) : null;
          const willOpen = menu ? menu.hidden : false;
          closePopovers();
          if (menuId && willOpen) {
            setMenuOpen(menuId, true);
          }
          return;
        }

        const fontBtn = target && target.closest ? target.closest('[data-font-op]') : null;
        if (fontBtn && !fontBtn.disabled) {
          const op = fontBtn.getAttribute('data-font-op');
          const idx = FONT_SCALES.indexOf(currentScale);
          if (op === 'dec' && idx > 0) {
            applyFontScale(FONT_SCALES[idx - 1]);
          } else if (op === 'inc' && idx >= 0 && idx < FONT_SCALES.length - 1) {
            applyFontScale(FONT_SCALES[idx + 1]);
          } else if (op === 'reset') {
            applyFontScale(100);
          }
          return;
        }

        const layoutBtn = target && target.closest ? target.closest('[data-layout-mode]') : null;
        if (layoutBtn) {
          const mode = layoutBtn.getAttribute('data-layout-mode');
          if (mode === 'auto' || mode === 'stacked' || mode === 'split') {
            applyLayoutMode(mode);
          }
          return;
        }

        const btn = target && target.closest ? target.closest('[data-action]') : null;
        if (btn && !btn.disabled) {
          const action = btn.getAttribute('data-action');
          if (!action) {
            return;
          }
          closePopovers();
          if (action === 'focusCallout' || action === 'dismissCallout') {
            saveScrollState(action === 'focusCallout' && btn.getAttribute('data-source') === 'inline');
          }
          if (action === 'copyVariable') {
            const original = btn.textContent;
            btn.textContent = 'Copied';
            setTimeout(() => {
              btn.textContent = original;
            }, 1200);
          }
          const payload = { action };
          if (btn.hasAttribute('data-index')) {
            payload.index = Number(btn.getAttribute('data-index'));
          }
          if (btn.hasAttribute('data-target')) {
            payload.target = btn.getAttribute('data-target');
          }
          vscode.postMessage(payload);
          return;
        }

        const inMenu =
          (stepMenuEl && !stepMenuEl.hidden && stepMenuEl.contains(target)) ||
          (fontMenuEl && !fontMenuEl.hidden && fontMenuEl.contains(target));
        if (!inMenu) {
          closePopovers();
        }
      });

      window.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          closePopovers();
          return;
        }
        if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) {
          return;
        }
        if (event.key === 'ArrowRight') {
          const nextBtn = document.querySelector('[data-action="next"]');
          if (nextBtn && !nextBtn.disabled) {
            event.preventDefault();
            vscode.postMessage({ action: 'next' });
          }
        } else if (event.key === 'ArrowLeft') {
          const prevBtn = document.querySelector('[data-action="prev"]');
          if (prevBtn && !prevBtn.disabled) {
            event.preventDefault();
            vscode.postMessage({ action: 'prev' });
          }
        }
      });
    })();
  </script>
</body>
</html>`;
}
