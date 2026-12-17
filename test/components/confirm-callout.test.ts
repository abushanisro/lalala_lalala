import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ConfirmCallout } from '@/components/features/manufacturing-intelligence/GcdToleranceTab';
import type { DetectedTolerance, FeatureInstance } from '@/lib/api/hooks/useFeatureTolerances';

const callout = (over: Partial<DetectedTolerance> = {}): DetectedTolerance => ({
  recordId: 'reading:1', annotationRef: 'drawing reading', origin: 'drawing', characteristic: 'size', category: 'tolerance', value: 0.0762, stated: '.130 ±.003',
  basis: null, featureKeys: [], labels: [], association: '', status: 'review', reviewCode: 'uncertain_reading', reason: '', ...over,
});
const slot = { key: 'Slot:dovetail:5', label: 'Slot:5' } as FeatureInstance;
const html = (props: { callout: DetectedTolerance; feature: FeatureInstance | null }) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(ConfirmCallout, { itemId: 'item', ...props })));

// The owner's rule of 2026-12-16: a flagged callout is confirmed once, on the feature it is on, at the value read or corrected.
describe('confirming a flagged callout of the drawing', () => {
  it('starts from the value that was read, in the unit of what it is a tolerance of, and names the feature it is confirmed on', () => {
    const markup = html({ callout: callout(), feature: slot });
    expect(markup).toContain('value="0.0762"');
    expect(markup).toContain('± mm');
    expect(markup).toContain('Confirm on Slot:5');
    expect(markup).not.toContain('<select');
  });

  it('asks what a callout is a tolerance of when the reading does not say, and waits for it', () => {
    const markup = html({ callout: callout({ category: null, stated: '⌓ .004 A', value: 0.1016 }), feature: slot });
    expect(markup).toContain('<select');
    expect(markup).toContain('aria-label="What ⌓ .004 A is a tolerance of"');
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*Confirm on Slot:5/);
  });

  it('cannot be confirmed with no feature selected, and says what to do', () => {
    const markup = html({ callout: callout(), feature: null });
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*Select a feature to confirm it on/);
  });
});
