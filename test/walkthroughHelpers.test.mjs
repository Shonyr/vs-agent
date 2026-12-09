import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  findSymbolRange,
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
