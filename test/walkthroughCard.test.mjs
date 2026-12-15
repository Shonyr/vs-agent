import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCalloutCardMarkdown,
  buildCommandUri,
  buildStepCardMarkdown,
  detectVirtualExtension,
  escapeHtml,
  expandCalloutLinks,
  renderBadgeHtml,
} from '../src/modules/walkthrough/walkthroughCard.ts';

describe('walkthroughCard helpers', () => {
  it('escapes HTML special characters safely', () => {
    assert.equal(escapeHtml('Map<K, V> & "quotes"'), 'Map&lt;K, V&gt; &amp; &quot;quotes&quot;');
  });

  it('renders typed badges with theme-safe colors and codicons', () => {
    const html = renderBadgeHtml('breaking');
    assert.match(html, /\$\(flame\)/);
    assert.match(html, /<b>BREAKING<\/b>/);
    assert.match(html, /background-color:rgba\(/);

    const concept = renderBadgeHtml('concept');
    assert.match(concept, /\$\(book\)/);
    assert.match(concept, /<b>CONCEPT<\/b>/);
  });

  it('expands [[callout-id]], [[label]], and [[index]] references into clickable focus links', () => {
    const callouts = [
      { id: 'tax-round', startLine: 132, endLine: 138, style: 'warning', label: 'Banker rounding' },
      { id: 'skip-lock', startLine: 164, style: 'info', label: 'Skip inventory lock' },
    ];
    const text = 'Watch [[tax-round]], check [[skip inventory lock]], and see [[2]] plus [[missing]].';
    const expanded = expandCalloutLinks(text, callouts);

    assert.match(
      expanded,
      /\[\$\(warning\) Banker rounding \(L132–138\)\]\(command:vsAgent\.walkthrough\.focusCallout\?%5B0%5D\)/
    );
    assert.match(
      expanded,
      /\[\$\(info\) Skip inventory lock \(L164\)\]\(command:vsAgent\.walkthrough\.focusCallout\?%5B1%5D\)/
    );
    assert.match(expanded, /\[\[missing\]\]/);
  });

  it('builds rich step card with badge, stale banner, key spots, clickable calls, and collapsible details for large payloads', () => {
    const md = buildStepCardMarkdown({
      step: {
        title: 'Process Map<string, Order> & validate',
        badge: 'warning',
        filePath: 'src/orders.ts',
        startLine: 100,
        endLine: 190,
        explanation: 'Handles full order flow; pay attention to [[tax-round]].',
        callouts: [
          {
            id: 'tax-round',
            startLine: 132,
            endLine: 138,
            style: 'warning',
            label: 'Banker rounding',
            note: 'Matches VB6 Round() semantics.',
          },
        ],
        calls: ['OrderRepo.save', 'publishEvent'],
        variables: [
          { name: 'count', value: '3', note: 'Active items' },
          {
            name: 'payload',
            value: '{\n  "id": "ord-123",\n  "items": [{"sku": "A1", "qty": 2}],\n  "total": 99.50\n}',
            note: 'Serialized request body',
          },
        ],
        diff: { gitRef: 'HEAD', summary: 'Migrated rounding logic.' },
      },
      scenario: 'Large order <demo>',
      isStale: true,
    });

    assert.match(md, /<b>WARNING<\/b>/);
    assert.match(md, /Process Map&lt;string, Order&gt; &amp; validate/);
    assert.match(md, /File modified since this walkthrough was created/);
    assert.match(md, /\n---\n/);
    assert.match(md, /\*\*Key spots:\*\*/);
    assert.match(md, /\*\*Flow \/ Calls:\*\*/);
    assert.match(md, new RegExp(buildCommandUri('vsAgent.walkthrough.navigateCall', ['OrderRepo.save']).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(md, /- `count`: `3` — Active items/);
    assert.match(
      md,
      /\[\$\(open-preview\) View\]\(command:vsAgent\.walkthrough\.inspectVariable\?%5B1%5D\)/
    );
    assert.match(md, /\[\$\(copy\)\]\(command:vsAgent\.walkthrough\.copyVariable\?%5B1%5D\)/);
    assert.match(md, /\*\*Change summary:\*\* Migrated rounding logic\./);

    const diffVarMd = buildStepCardMarkdown({
      step: {
        title: 'Diff var test',
        filePath: 'src/orders.ts',
        startLine: 1,
        explanation: 'Check before/after action link',
        variables: [
          {
            name: 'payload',
            previousValue: '{"status":"draft"}\nline2',
            value: '{"status":"paid"}',
          },
        ],
      },
      isStale: false,
    });

    assert.match(
      diffVarMd,
      /\[\$\(diff\) View Diff\]\(command:vsAgent\.walkthrough\.inspectVariable\?%5B0%5D\)/
    );
    assert.equal(detectVirtualExtension('{"a": 1}'), '.json');
    assert.equal(detectVirtualExtension('plain text'), '.txt');
  });

  it('builds focused callout card with back-to-step link', () => {
    const md = buildCalloutCardMarkdown(
      {
        startLine: 40,
        endLine: 52,
        style: 'added',
        label: 'New fallback branch',
        note: 'Handles **missing** git refs cleanly.',
      },
      'DiffService.openDiff'
    );

    assert.match(md, /<b>NEW<\/b>/);
    assert.match(md, /New fallback branch `L40–52`/);
    assert.match(md, /Handles \*\*missing\*\* git refs cleanly\./);
    assert.match(md, /\$\(arrow-down\) Back to step:/);
    assert.match(md, /command:vsAgent\.walkthrough\.focusStepCard/);

    const contrastMd = buildCalloutCardMarkdown(
      { startLine: 40, style: 'focus', label: 'Hub selection' },
      'Assign slots',
      'callout-contrast'
    );
    assert.match(contrastMd, /#f43f5e/);
    assert.match(contrastMd, /<b>KEY SPOT<\/b>/);
  });

  it('renders stage header, active pane badge, and illustrative variable note', () => {
    const md = buildStepCardMarkdown({
      step: {
        title: 'Tax parity check',
        badge: 'concept',
        filePath: 'java/TaxService.java',
        startLine: 10,
        explanation: 'Compares rounding semantics.',
        variables: [{ name: 'rate', value: '0.19' }],
      },
      isStale: false,
      stage: {
        title: 'Tax Engine',
        summary: 'Maps VB6 tax flags to Java enums.',
        stageNumber: 2,
        totalStages: 3,
        isFirstStepOfStage: true,
      },
      activePane: { label: 'Java New', colorIndex: 1 },
    });

    assert.match(md, /> \*\*Stage 2\/3: Tax Engine\*\* — Maps VB6 tax flags to Java enums\./);
    assert.match(md, /<b>Java New<\/b>/);
    assert.match(md, /<b>CONCEPT<\/b>/);
    assert.match(md, /\*\*Live Example Data\*\* \*\(illustrative\)\*:/);
  });
});
