import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ProcessReviewCard } from '@/components/features/intake/ProcessReviewCard';
import type { ProcessReview, ProcessSuggestion } from '@/lib/api/drawing-readings';

const suggestion = (part: string, groups: string[]): ProcessSuggestion => ({
  part,
  refs: [`${part}.pdf`],
  understood: `${part} is a turned part.`,
  options: groups.map((processGroup) => ({
    processGroup,
    why: `${processGroup} fits.`,
    available: true,
  })),
});
const COSTED = [
  'Stock Machining',
  'Multi-Spindle Machining',
  'Sheet Metal',
  'Plastic Molding',
];
const html = (review: ProcessReview, groups: readonly string[] = COSTED) =>
  renderToStaticMarkup(
    createElement(ProcessReviewCard, {
      review,
      groups,
      from: 'build',
      busy: false,
      onApprove: () => Promise.resolve(null),
    }),
  );
const text = (markup: string) => markup.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

describe('the process review of a part', () => {
  it('lets the person search every process costed here, beside the suggested ones', () => {
    const markup = html({
      suggestions: [
        suggestion('Spacer', ['Stock Machining', 'Multi-Spindle Machining']),
      ],
      sources: [],
    });
    expect(markup).toContain('aria-label="Search processes for Spacer"');
    expect(text(markup)).toContain('|Search processes|');
    expect(text(markup)).toContain('|1|Stock Machining|Recommended|');
  });

  it('has no search when every process costed here is already suggested', () => {
    const markup = html(
      { suggestions: [suggestion('Spacer', ['Stock Machining'])], sources: [] },
      ['Stock Machining'],
    );
    expect(markup).not.toContain('Search processes for');
  });

  it('offers Remove all on a review of several parts, and nothing to put back yet', () => {
    const markup = html({
      suggestions: [
        suggestion('Spacer', ['Stock Machining']),
        suggestion('Bracket', ['Sheet Metal']),
      ],
      sources: [],
    });
    expect(text(markup)).toContain('Remove all');
    expect(text(markup)).not.toContain('Put all back');
  });

  it('offers no Remove all for a single part, which is the whole review', () => {
    const markup = html({
      suggestions: [suggestion('Spacer', ['Stock Machining'])],
      sources: [],
    });
    expect(text(markup)).not.toContain('Remove all');
  });
});
