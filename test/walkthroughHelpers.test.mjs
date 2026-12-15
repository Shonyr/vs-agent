import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  assignPaneSlots,
  extractFallbackSymbols,
  findSymbolRange,
  mapSlotColumns,
  resolveCalloutHighlightStyle,
  resolveMultiPaneViewState,
  resolveStageContext,
  sanitizeStepForState,
  summarizeStep,
  validateStepLocation,
} from '../src/modules/walkthrough/walkthroughHelpers.ts';
import { sanitizeCommentThreadLabel } from '../src/core/textUtils.ts';

describe('findSymbolRange', () => {
  const symbols = [
    { name: 'DiffService', qualifiedName: 'DiffService', startLine: 25, endLine: 94 },
    { name: 'openDiff', qualifiedName: 'DiffService.openDiff', startLine: 28, endLine: 93 },
    {
      name: 'processOrder(Order, Context)',
      qualifiedName: 'com.app.OrderService.processOrder(Order, Context)',
      startLine: 100,
      endLine: 145,
    },
    {
      name: 'validateStepLocation',
      qualifiedName: 'validateStepLocation',
      startLine: 19,
      endLine: 62,
    },
  ];

  it('matches exact qualified symbol names', () => {
    const match = findSymbolRange(symbols, 'DiffService.openDiff');
    assert.equal(match?.startLine, 28);
    assert.equal(match?.endLine, 93);
  });

  it('matches qualified suffix and strips Java/C# parameter signatures', () => {
    const match = findSymbolRange(symbols, 'OrderService.processOrder');
    assert.equal(match?.startLine, 100);
    assert.equal(match?.endLine, 145);
  });

  it('matches unqualified function name, trailing parens, and :: separator', () => {
    assert.equal(findSymbolRange(symbols, 'validateStepLocation()')?.startLine, 19);
    assert.equal(findSymbolRange(symbols, 'DiffService::openDiff')?.startLine, 28);
    assert.equal(findSymbolRange(symbols, 'openDiff')?.startLine, 28);
  });

  it('falls back to case-insensitive match', () => {
    const match = findSymbolRange(symbols, 'diffservice.opendiff');
    assert.equal(match?.startLine, 28);
  });

  it('returns undefined when not found', () => {
    assert.equal(findSymbolRange(symbols, 'DoesNotExist.foo'), undefined);
  });
});

describe('validateStepLocation', () => {
  const okFile = (lineCount) => () => ({ ok: true, relPath: 'src/app.ts', lineCount });

  it('returns no warnings for a valid step within bounds', () => {
    const warnings = validateStepLocation(
      {
        title: 'Entry',
        filePath: 'src/app.ts',
        startLine: 5,
        endLine: 15,
        explanation: 'Starts here',
        variables: [{ name: 'req', value: '{}', line: 10 }],
      },
      1,
      okFile(50)
    );
    assert.deepEqual(warnings, []);
  });

  it('warns when file is missing or cannot be resolved', () => {
    const warnings = validateStepLocation(
      { title: 'Missing', filePath: 'nope.ts', startLine: 1, explanation: '...' },
      2,
      () => ({ ok: false, error: 'file not found (nope.ts)' })
    );
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /Step 2: file not found \(nope\.ts\)/);
  });

  it('warns on inverted range and out-of-bounds lines and variables', () => {
    const warnings = validateStepLocation(
      {
        title: 'Bad lines',
        filePath: 'src/app.ts',
        startLine: 25,
        endLine: 20,
        explanation: '...',
        variables: [{ name: 'x', value: '1', line: 30 }],
      },
      3,
      okFile(20)
    );
    assert.equal(warnings.length, 3);
    assert.match(warnings[0], /endLine \(20\) is less than startLine \(25\)/);
    assert.match(warnings[1], /startLine \(25\) exceeds line count \(20\)/);
    assert.match(warnings[2], /variable "x" line \(30\) exceeds line count \(20\)/);
  });

  it('warns when endLine exceeds file line count', () => {
    const warnings = validateStepLocation(
      { title: 'Overflow', filePath: 'src/app.ts', startLine: 10, endLine: 99, explanation: '...' },
      1,
      okFile(40)
    );
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /endLine \(99\) exceeds line count \(40\)/);
  });

  it('warns when startLine or endLine lands on a blank line with nearest code hint', () => {
    const lines = [
      'import x from "y";',
      '',
      'export function run() {',
      '  return 1;',
      '}',
      '',
    ];
    const warnings = validateStepLocation(
      { title: 'Drifted', filePath: 'src/app.ts', startLine: 2, endLine: 6, explanation: '...' },
      1,
      () => ({ ok: true, relPath: 'src/app.ts', lineCount: lines.length, lines })
    );
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /startLine \(2\) is blank.*L3 "export function run\(\) \{"/);
    assert.match(warnings[1], /endLine \(6\) is blank.*L5 "\}"/);
  });

  it('warns when step callouts have inverted or out-of-bounds ranges', () => {
    const warnings = validateStepLocation(
      {
        title: 'With callouts',
        filePath: 'src/app.ts',
        startLine: 1,
        endLine: 20,
        explanation: '...',
        callouts: [
          { label: 'Inverted', startLine: 15, endLine: 10 },
          { label: 'OutOfBounds', startLine: 25 },
        ],
      },
      1,
      okFile(20)
    );
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /callout "Inverted" endLine \(10\) is less than startLine \(15\)/);
    assert.match(warnings[1], /callout "OutOfBounds" startLine \(25\) exceeds line count \(20\)/);
  });
});

describe('summarizeStep', () => {
  it('returns compact summary without echoing explanation or variables', () => {
    const summary = summarizeStep({
      title: 'Parse input',
      filePath: 'src/parser.ts',
      symbol: 'Parser.parse',
      startLine: 10,
      endLine: 22,
      explanation: 'Very long markdown explanation...',
      calls: ['tokenize', 'validate'],
      variables: [
        { name: 'raw', value: '"abc"' },
        { name: 'tokens', value: '["abc"]' },
      ],
      diff: { gitRef: 'HEAD', beforeContent: 'old huge content' },
    });

    assert.deepEqual(summary, {
      title: 'Parse input',
      filePath: 'src/parser.ts',
      symbol: 'Parser.parse',
      startLine: 10,
      endLine: 22,
      hasDiff: true,
      variableCount: 2,
    });
  });

  it('omits optional flags when absent and defaults endLine to startLine', () => {
    const summary = summarizeStep({
      title: 'Single line',
      filePath: 'src/index.ts',
      startLine: 4,
      explanation: 'Simple',
    });

    assert.deepEqual(summary, {
      title: 'Single line',
      filePath: 'src/index.ts',
      startLine: 4,
      endLine: 4,
    });
  });
});

describe('sanitizeStepForState', () => {
  it('strips diff.beforeContent without mutating the original step', () => {
    const step = {
      title: 'Edited',
      filePath: 'src/a.ts',
      startLine: 1,
      explanation: 'Details',
      diff: { beforeContent: 'very large original file', summary: 'Updated logic' },
    };

    const sanitized = sanitizeStepForState(step);
    assert.deepEqual(sanitized.diff, {
      summary: 'Updated logic',
      hasBeforeContent: true,
    });
    assert.equal(step.diff.beforeContent, 'very large original file');
  });
});

describe('sanitizeCommentThreadLabel', () => {
  it('avoids ASCII &, <, > that VS Code CommentThreadHeader double-escapes', () => {
    assert.equal(
      sanitizeCommentThreadLabel('Phase 2A-1 Polish & Context Budget Demo · Step 1 of 4'),
      'Phase 2A-1 Polish + Context Budget Demo · Step 1 of 4'
    );
    assert.equal(
      sanitizeCommentThreadLabel('VB6 -> Java & Map<K, V> (A <-> B)'),
      'VB6 → Java + Map‹K, V› (A ↔ B)'
    );
  });
});

describe('resolveStageContext', () => {
  const wt = {
    id: 'wt-stages',
    title: 'Migration Tour',
    createdAt: 1,
    stages: [
      { id: 'ingest', title: 'Input Validation', summary: 'Normalizes legacy requests.' },
      { id: 'persist', title: 'Persistence' },
    ],
    steps: [
      { title: 'S1', filePath: 'a.ts', startLine: 1, stageId: 'ingest', explanation: '' },
      { title: 'S2', filePath: 'a.ts', startLine: 10, stageId: 'ingest', explanation: '' },
      { title: 'S3', filePath: 'b.ts', startLine: 1, stageId: 'persist', explanation: '' },
      { title: 'S4', filePath: 'c.ts', startLine: 1, explanation: '' },
    ],
  };

  it('marks first step of each stage and tracks stage numbers', () => {
    const s0 = resolveStageContext(wt, 0);
    assert.equal(s0?.stage.id, 'ingest');
    assert.equal(s0?.stageNumber, 1);
    assert.equal(s0?.totalStages, 2);
    assert.equal(s0?.isFirstStepOfStage, true);

    const s1 = resolveStageContext(wt, 1);
    assert.equal(s1?.stage.id, 'ingest');
    assert.equal(s1?.isFirstStepOfStage, false);

    const s2 = resolveStageContext(wt, 2);
    assert.equal(s2?.stage.id, 'persist');
    assert.equal(s2?.stageNumber, 2);
    assert.equal(s2?.isFirstStepOfStage, true);

    assert.equal(resolveStageContext(wt, 3), undefined);
  });
});

describe('assignPaneSlots & resolveMultiPaneViewState', () => {
  const panes3 = [
    { id: 'auth', label: 'Auth' },
    { id: 'core', label: 'Core' },
    { id: 'scheduler', label: 'Scheduler' },
  ];

  const makeSteps = (paneSeq) =>
    paneSeq.map((pane, idx) => ({
      title: `Step ${idx + 1}`,
      filePath: `${pane}.ts`,
      startLine: 1,
      pane,
      explanation: '...',
    }));

  it('assigns 1:1 slots when panes <= maxVisiblePanes', () => {
    const slots = assignPaneSlots(panes3, makeSteps(['auth', 'core', 'scheduler']), 3);
    assert.equal(slots.get('auth'), 0);
    assert.equal(slots.get('core'), 1);
    assert.equal(slots.get('scheduler'), 2);
  });

  it('gives the hub project a dedicated column and keeps sticky slots with maxVisiblePanes=2', () => {
    const steps = makeSteps(['auth', 'core', 'scheduler', 'core', 'auth']);
    const slots = assignPaneSlots(panes3, steps, 2);

    // Core is the hub (4 transitions); Auth appeared first -> Col 0, Core -> Col 1, Scheduler shares Col 0
    assert.equal(slots.get('auth'), 0);
    assert.equal(slots.get('core'), 1);
    assert.equal(slots.get('scheduler'), 0);

    const wt = { id: 'wt-mp', title: '3-Service Flow', createdAt: 1, panes: panes3, steps };

    // Step 1 (Auth): only Col 0 open, Core & Scheduler hidden/upcoming
    const v0 = resolveMultiPaneViewState(wt, 0, 2);
    assert.equal(v0.enabled, true);
    assert.deepEqual(
      v0.slotSteps.map((s) => [s.slot, s.paneId, s.isActive]),
      [[0, 'auth', true]]
    );

    // Step 2 (Core): Auth passive Col 0, Core active Col 1
    const v1 = resolveMultiPaneViewState(wt, 1, 2);
    assert.deepEqual(
      v1.slotSteps.map((s) => [s.slot, s.paneId, s.isActive]),
      [
        [0, 'auth', false],
        [1, 'core', true],
      ]
    );

    // Step 3 (Scheduler): Scheduler takes Col 0, Core stays untouched in Col 1, Auth becomes hidden
    const v2 = resolveMultiPaneViewState(wt, 2, 2);
    assert.deepEqual(
      v2.slotSteps.map((s) => [s.slot, s.paneId, s.isActive]),
      [
        [0, 'scheduler', true],
        [1, 'core', false],
      ]
    );
    assert.deepEqual(
      v2.panePills.map((p) => [p.paneId, p.status, p.lastStepIndex]),
      [
        ['auth', 'hidden', 0],
        ['core', 'visible', 1],
        ['scheduler', 'active', 2],
      ]
    );

    // Step 5 (Auth returns): Auth returns to its sticky Col 0, Core remains in Col 1
    const v4 = resolveMultiPaneViewState(wt, 4, 2);
    assert.deepEqual(
      v4.slotSteps.map((s) => [s.slot, s.paneId, s.isActive]),
      [
        [0, 'auth', true],
        [1, 'core', false],
      ]
    );
  });

  it('still dedicates a column to the hub even when it appears 3rd', () => {
    const steps = makeSteps(['auth', 'scheduler', 'core', 'auth', 'core', 'scheduler']);
    const slots = assignPaneSlots(panes3, steps, 2);
    // Core has highest degree (4 vs 3 and 3), so Core gets its own column and Auth+Scheduler share
    assert.notEqual(slots.get('core'), slots.get('auth'));
    assert.equal(slots.get('auth'), slots.get('scheduler'));
  });

  it('degrades gracefully to 1 column when maxVisiblePanes=1', () => {
    const slots = assignPaneSlots(panes3, makeSteps(['auth', 'core', 'scheduler']), 1);
    assert.equal(slots.get('auth'), 0);
    assert.equal(slots.get('core'), 0);
    assert.equal(slots.get('scheduler'), 0);
  });

  it('supports manual slot overrides to view a hidden pane in its fixed column without changing step', () => {
    const steps = makeSteps(['auth', 'core', 'scheduler', 'core', 'auth']);
    const wt = { id: 'wt-mp-override', title: '3-Service Flow', createdAt: 1, panes: panes3, steps };

    // On Step 3 (scheduler active on Col 0, core on Col 1, auth hidden), override Col 0 with auth
    const overrides = new Map([[0, 'auth']]);
    const view = resolveMultiPaneViewState(wt, 2, 2, overrides);

    assert.deepEqual(
      view.slotSteps.map((s) => [s.slot, s.paneId, s.stepIndex, s.isActive]),
      [
        [0, 'auth', 0, false],
        [1, 'core', 1, false],
      ]
    );
    assert.deepEqual(
      view.panePills.map((p) => [p.paneId, p.status, p.isVisible]),
      [
        ['auth', 'visible', true],
        ['core', 'visible', true],
        ['scheduler', 'active', false],
      ]
    );
  });
});

describe('extractFallbackSymbols', () => {
  it('extracts VB6 Sub, Function, and Property ranges', () => {
    const vbLines = [
      'Option Explicit',
      'Public Sub CalcInvoice(ByVal id As Long)',
      '  Dim total As Currency',
      '  total = 10',
      'End Sub',
      '',
      'Private Function ApplyTax(ByVal amt As Currency) As Currency',
      '  ApplyTax = amt * 1.19',
      'End Function',
    ];
    const symbols = extractFallbackSymbols('legacy/modBilling.bas', vbLines);
    assert.deepEqual(symbols, [
      { name: 'CalcInvoice', qualifiedName: 'CalcInvoice', startLine: 2, endLine: 5 },
      { name: 'ApplyTax', qualifiedName: 'ApplyTax', startLine: 7, endLine: 9 },
    ]);
  });

  it('extracts SQL stored procedures and functions across GO batches', () => {
    const sqlLines = [
      'CREATE OR ALTER PROCEDURE [dbo].[sp_CalcTax]',
      'AS',
      'BEGIN',
      '  SELECT 1;',
      'END',
      'GO',
      'CREATE FUNCTION dbo.fn_RoundBanker(@val DECIMAL(18,4))',
      'RETURNS DECIMAL(18,2)',
      'AS',
      'BEGIN',
      '  RETURN ROUND(@val, 2);',
      'END',
    ];
    const symbols = extractFallbackSymbols('db/tax.sql', sqlLines);
    assert.deepEqual(symbols, [
      { name: 'sp_CalcTax', qualifiedName: 'dbo.sp_CalcTax', startLine: 1, endLine: 5 },
      { name: 'fn_RoundBanker', qualifiedName: 'dbo.fn_RoundBanker', startLine: 7, endLine: 12 },
    ]);
    assert.equal(findSymbolRange(symbols, 'sp_CalcTax')?.startLine, 1);
    assert.equal(findSymbolRange(symbols, 'dbo.fn_RoundBanker')?.endLine, 12);
  });

  it('returns empty array for non-legacy file extensions', () => {
    assert.deepEqual(extractFallbackSymbols('src/app.ts', ['export function foo() {}']), []);
  });
});

describe('resolveCalloutHighlightStyle', () => {
  it('switches to callout-contrast whenever callout hue matches parent step or pane hue', () => {
    assert.equal(resolveCalloutHighlightStyle('focus', 'focus'), 'callout-contrast');
    assert.equal(resolveCalloutHighlightStyle('focus', 'pane-1'), 'callout-contrast');
    assert.equal(resolveCalloutHighlightStyle('warning', 'pane-0'), 'callout-contrast');
    assert.equal(resolveCalloutHighlightStyle(undefined, 'pane-0'), 'callout-contrast');
    assert.equal(resolveCalloutHighlightStyle('added', 'pane-2'), 'callout-contrast');
    assert.equal(resolveCalloutHighlightStyle('info', 'pane-3'), 'callout-contrast');
  });

  it('keeps dedicated callout style when it contrasts with parent step color', () => {
    assert.equal(resolveCalloutHighlightStyle('warning', 'focus'), 'callout-warning');
    assert.equal(resolveCalloutHighlightStyle('warning', 'pane-1'), 'callout-warning');
    assert.equal(resolveCalloutHighlightStyle('added', 'pane-1'), 'callout-added');
    assert.equal(resolveCalloutHighlightStyle('focus', 'pane-0'), 'callout-focus');
  });
});

describe('mapSlotColumns', () => {
  it('keeps slot N on column N+1 when no editor Reader is open', () => {
    assert.deepEqual(mapSlotColumns(3, [1], undefined), [1, 2, 3]);
  });

  it('skips the Reader column and reports missing groups as undefined', () => {
    // Reader in a floating window after one main group: column 2.
    assert.deepEqual(mapSlotColumns(2, [1, 2], 2), [1, undefined]);
    // Reader moved to the left-most group of the main window.
    assert.deepEqual(mapSlotColumns(2, [1, 2, 3], 1), [2, 3]);
    // Reader is the only group.
    assert.deepEqual(mapSlotColumns(1, [1], 1), [undefined]);
  });

  it('dedupes and sorts group columns and tolerates bad slot counts', () => {
    assert.deepEqual(mapSlotColumns(2, [3, 1, 1, 2], 2), [1, 3]);
    assert.deepEqual(mapSlotColumns(Number.NaN, [1], undefined), []);
  });
});
