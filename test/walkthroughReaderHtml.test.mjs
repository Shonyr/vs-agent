import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWalkthroughReaderHtml,
  normalizeReaderFontScale,
  normalizeReaderLayoutMode,
  renderSafeMarkdownToHtml,
} from '../src/modules/walkthrough/walkthroughReaderHtml.ts';

describe('renderSafeMarkdownToHtml', () => {
  it('escapes raw HTML and rejects non-http links to prevent XSS', () => {
    const html = renderSafeMarkdownToHtml(
      'Check <script>alert(1)</script> and <img src=x onerror=alert(2)> plus [bad](javascript:alert(3)) and [ok](https://example.com/docs).'
    );

    assert.doesNotMatch(html, /<script>/i);
    assert.doesNotMatch(html, /<img\b/i);
    assert.doesNotMatch(html, /href="javascript:/i);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(html, /<a href="https:\/\/example\.com\/docs" rel="noopener noreferrer">ok<\/a>/);
  });

  it('renders headings, lists, blockquotes, fenced code blocks, and inline callout buttons', () => {
    const callouts = [
      { id: 'guard', startLine: 18, endLine: 22, style: 'warning', label: 'Null guard' },
    ];
    const md = [
      '## Summary',
      'Watch **critical** path at [[guard]] with `foo<T>`.',
      '',
      '- First *item*',
      '- Second item',
      '',
      '> Important note',
      '',
      '```ts',
      'const x = a < b && c > d;',
      '```',
    ].join('\n');

    const html = renderSafeMarkdownToHtml(md, callouts);
    assert.match(html, /<h4>Summary<\/h4>/);
    assert.match(html, /<strong>critical<\/strong>/);
    assert.match(html, /<code>foo&lt;T&gt;<\/code>/);
    assert.match(
      html,
      /<button type="button" class="inline-callout-link callout-warning" data-action="focusCallout" data-index="0" data-source="inline">Null guard <span class="muted">\(L18–22\)<\/span><\/button>/
    );
    assert.match(html, /<ul>\n<li>First <em>item<\/em><\/li>\n<li>Second item<\/li>\n<\/ul>/);
    assert.match(html, /<blockquote><p>Important note<\/p><\/blockquote>/);
    assert.match(html, /<div class="code-lang">ts<\/div>/);
    assert.match(html, /<pre><code>const x = a &lt; b &amp;&amp; c &gt; d;<\/code><\/pre>/);
  });

  it('renders GFM tables, nested lists, grouped blockquotes, strikethrough, and keeps snake_case intact', () => {
    const md = [
      'Uses `user_id` and raw_snake_case plus _italic_ and ~~legacy~~.',
      '',
      '| Legacy (VB6) | Migration (Java) | Count |',
      '| :--- | :---: | ---: |',
      '| `Round()` | **HALF_EVEN** | 2 |',
      '| a \\| b | <script>x</script> | 10 |',
      '',
      '- Parent item',
      '  continuation text',
      '  - Nested child',
      '- Second parent',
      '',
      '> Line one',
      '> Line two',
    ].join('\n');

    const html = renderSafeMarkdownToHtml(md);
    assert.match(html, /raw_snake_case/);
    assert.doesNotMatch(html, /<em>snake<\/em>/);
    assert.match(html, /<em>italic<\/em>/);
    assert.match(html, /<del>legacy<\/del>/);
    assert.match(html, /<div class="table-wrap"><table>/);
    assert.match(html, /<th class="align-center">Migration \(Java\)<\/th>/);
    assert.match(html, /<th class="align-right">Count<\/th>/);
    assert.match(html, /<td><code>Round\(\)<\/code><\/td>/);
    assert.match(html, /<td class="align-center"><strong>HALF_EVEN<\/strong><\/td>/);
    assert.match(html, /<td>a \| b<\/td>/);
    assert.match(html, /&lt;script&gt;x&lt;\/script&gt;/);
    assert.match(html, /<ul>\n<li>Parent item\n continuation text\n<ul>\n<li>Nested child<\/li>\n<\/ul>\n<\/li>\n<li>Second parent<\/li>\n<\/ul>/);
    assert.match(html, /<blockquote><p>Line one Line two<\/p><\/blockquote>/);
  });
});

describe('buildWalkthroughReaderHtml', () => {
  const sampleWalkthrough = {
    id: 'wt-1',
    title: 'Invoice Migration <VB6 -> Java>',
    scenario: 'Tax-exempt order',
    createdAt: 1700000000000,
    steps: [
      {
        title: 'Validate input',
        badge: 'warning',
        filePath: 'src/orders/validator.ts',
        startLine: 12,
        endLine: 28,
        explanation: 'Checks totals and [[round-rule]].',
        callouts: [
          {
            id: 'round-rule',
            startLine: 20,
            endLine: 23,
            style: 'warning',
            label: 'Banker rounding',
            note: 'Matches legacy **VB6** `Round()`.',
          },
        ],
        calls: ['TaxService.compute', 'saveOrder'],
        variables: [
          { name: 'taxRate', value: '0', previousValue: '0.19', note: 'Exempt customer' },
          {
            name: 'payload',
            value: '{\n  "id": "inv-42",\n  "lines": [{"sku": "A1", "qty": 3}]\n}',
            note: 'Request JSON',
          },
        ],
        diff: { gitRef: 'HEAD', summary: 'Extracted tax exemption rule.' },
      },
      {
        title: 'Persist invoice',
        filePath: 'src/orders/repo.ts',
        startLine: 50,
        explanation: 'Saves to DB.',
      },
    ],
  };

  it('renders strict CSP with nonce, zero inline style/onclick attributes, and full step metadata', () => {
    const html = buildWalkthroughReaderHtml({
      nonce: 'test-nonce-123',
      walkthrough: sampleWalkthrough,
      stepIndex: 0,
      isStale: true,
      activeCalloutIndex: 0,
      calloutStyles: ['callout-contrast'],
    });

    assert.match(
      html,
      /content="default-src 'none'; style-src 'nonce-test-nonce-123'; script-src 'nonce-test-nonce-123';"/
    );
    assert.doesNotMatch(html, /\sstyle="/);
    assert.doesNotMatch(html, /\sonclick="/i);

    // Step 1/2 toolbar state: prev disabled, next enabled, diff visible, no duplicated view/title controls
    assert.match(html, /Step 1\/2/);
    assert.match(html, /Invoice Migration &lt;VB6 -&gt; Java&gt;/);
    assert.match(html, /title="Scenario: Tax-exempt order"/);
    assert.match(html, /validator\.ts · L12–28/);
    assert.match(html, /data-action="prev" disabled/);
    assert.match(html, /data-action="next" title=/);
    assert.match(html, /data-action="showDiff"/);
    assert.ok(
      html.indexOf('data-action="showDiff"') < html.indexOf('data-action="prev"') &&
        html.indexOf('data-action="prev"') < html.indexOf('data-action="next"'),
      'Expected Diff before Prev and Next at the right end of toolbar'
    );
    assert.doesNotMatch(html, /data-action="toggleInlineValues"/);
    assert.doesNotMatch(html, /data-action="switchDisplay"/);

    // Stale banner, badge, resolved coral callout accordion, calls, variables, change summary
    assert.match(html, /File modified since this walkthrough was created/);
    assert.match(html, /class="badge badge-warning">WARNING<\/span>/);
    assert.match(html, /class="inline-callout-link callout-contrast"/);
    assert.match(html, /class="callout-item callout-contrast selected"/);
    assert.match(html, /class="callout-detail callout-contrast"/);
    assert.match(html, /Matches legacy <strong>VB6<\/strong> <code>Round\(\)<\/code>\./);
    assert.match(html, /data-action="dismissCallout"/);
    assert.match(html, /data-action="navigateCall" data-target="TaxService\.compute"/);
    assert.match(html, /data-action="inspectVariable" data-index="1">View<\/button>/);
    assert.match(html, /Extracted tax exemption rule\./);
    // Step jump menu, reading footer with next step title, and Aa font scale popover
    assert.match(html, /data-toggle="step-menu"/);
    assert.match(html, /data-action="goToStep" data-index="1"/);
    assert.match(html, /class="footer-title">Persist invoice<\/span>/);
    assert.match(html, /data-toggle="font-menu"/);
    assert.match(html, /data-font-op="reset" disabled/);
  });

  it('disables Next on final step and omits Diff when absent', () => {
    const html = buildWalkthroughReaderHtml({
      nonce: 'n2',
      walkthrough: sampleWalkthrough,
      stepIndex: 1,
      isStale: false,
    });

    assert.match(html, /Step 2\/2/);
    assert.match(html, /data-action="prev" title=/);
    assert.match(html, /data-action="next" disabled/);
    assert.doesNotMatch(html, /data-action="showDiff"/);
  });

  it('renders a clean empty state when no walkthrough is active', () => {
    const html = buildWalkthroughReaderHtml({
      nonce: 'n3',
      walkthrough: undefined,
      stepIndex: 0,
      isStale: false,
    });

    assert.match(html, /No active walkthrough/);
  });

  it('renders stage banner, concept badge, and clickable multi-pane project pills without inline styles', () => {
    const html = buildWalkthroughReaderHtml({
      nonce: 'n4',
      walkthrough: {
        ...sampleWalkthrough,
        steps: [
          {
            ...sampleWalkthrough.steps[0],
            badge: 'concept',
          },
        ],
      },
      stepIndex: 0,
      isStale: false,
      stage: {
        title: 'Tax Parity',
        summary: 'Compares legacy VB6 with Java service.',
        stageNumber: 1,
        totalStages: 2,
        isFirstStepOfStage: true,
      },
      panePills: [
        { paneId: 'auth', label: 'Auth', colorIndex: 0, slot: 0, status: 'hidden', lastStepIndex: 0 },
        { paneId: 'core', label: 'Core', colorIndex: 1, slot: 1, status: 'visible', lastStepIndex: 1 },
        { paneId: 'scheduler', label: 'Scheduler', colorIndex: 2, slot: 0, status: 'active', lastStepIndex: 2 },
      ],
    });

    assert.doesNotMatch(html, /\sstyle="/);
    assert.match(html, /class="badge badge-concept">CONCEPT<\/span>/);
    assert.match(html, /Stage 1\/2 · Tax Parity/);
    assert.match(html, /Compares legacy VB6 with Java service\./);
    assert.match(html, /class="pane-bar"/);
    assert.match(html, /class="pane-pill pane-color-0 pane-hidden" data-action="focusPane" data-target="auth"/);
    assert.match(html, /class="pane-pill pane-color-1 pane-visible" data-action="focusPane" data-target="core"/);
    assert.match(html, /class="pane-pill pane-color-2 pane-active" data-action="focusPane" data-target="scheduler"/);
    assert.match(html, /<span class="section-label">Live Example Data<\/span>\s*<span class="section-pill">Illustrative<\/span>/);
    assert.match(html, /<div class="section-sub">Tax-exempt order<\/div>/);
    assert.match(html, /<progress class="step-progress" value="1" max="1"/);
    assert.match(html, /<body data-host="view" data-layout="auto" class="scale-100">/);

    const editorHostHtml = buildWalkthroughReaderHtml({
      nonce: 'n4b',
      host: 'editor',
      fontScale: 120,
      layoutMode: 'stacked',
      walkthrough: sampleWalkthrough,
      stepIndex: 0,
      isStale: false,
    });
    assert.match(editorHostHtml, /<body data-host="editor" data-layout="stacked" class="scale-120">/);
    assert.match(editorHostHtml, /data-font-op="reset" title="Reset to VS Code default size">120% ↺<\/button>/);
    assert.match(editorHostHtml, /data-layout-mode="stacked" aria-pressed="true"/);
    assert.match(editorHostHtml, /<span class="file-dir">orders\/<\/span>/);
    assert.doesNotMatch(editorHostHtml, /\sstyle="/);
    assert.equal(normalizeReaderFontScale(112), 110);
    assert.equal(normalizeReaderFontScale(undefined), 100);
    assert.equal(normalizeReaderLayoutMode('split'), 'split');
    assert.equal(normalizeReaderLayoutMode('invalid'), 'auto');

    const coveredHtml = buildWalkthroughReaderHtml({
      nonce: 'n5',
      walkthrough: sampleWalkthrough,
      stepIndex: 0,
      isStale: false,
      panePills: [
        { paneId: 'auth', label: 'Auth', colorIndex: 0, slot: 0, status: 'visible', isVisible: true, lastStepIndex: 0 },
        { paneId: 'scheduler', label: 'Scheduler', colorIndex: 2, slot: 0, status: 'active', isVisible: false, lastStepIndex: 2 },
      ],
    });
    assert.match(coveredHtml, /class="pane-pill pane-color-2 pane-active pane-covered"/);
    assert.doesNotMatch(coveredHtml, /Scheduler <span class="pane-col">/);
  });

  it('expands an active Key Spot directly beneath its own item instead of below sibling spots', () => {
    const html = buildWalkthroughReaderHtml({
      nonce: 'n6',
      walkthrough: {
        ...sampleWalkthrough,
        steps: [
          {
            ...sampleWalkthrough.steps[0],
            callouts: [
              { id: 'first', startLine: 12, label: 'First spot', note: 'First detail body.' },
              { id: 'second', startLine: 20, label: 'Second spot', note: 'Second detail body.' },
            ],
          },
        ],
      },
      stepIndex: 0,
      isStale: false,
      activeCalloutIndex: 0,
    });

    const firstPos = html.indexOf('First spot');
    const detailPos = html.indexOf('First detail body.');
    const secondPos = html.indexOf('Second spot');
    assert.ok(
      firstPos > 0 && detailPos > firstPos && secondPos > detailPos,
      'Expected first callout note to render immediately beneath First spot and before Second spot'
    );
  });
});
