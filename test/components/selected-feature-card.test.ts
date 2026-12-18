import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { SelectedFacesList } from '@/components/features/manufacturing-intelligence/SelectedFacesList';
import { SelectedFeatureCard } from '@/components/features/manufacturing-intelligence/SelectedFeatureCard';
import { SelectionPmiList } from '@/components/features/manufacturing-intelligence/SelectionPmiList';
import type { SelectedFeatureCard as Card } from '@/lib/features/selected-feature-card';

const card: Card = {
  title: 'Edges',
  variant: 'countersink',
  count: 2,
  faceCount: 2,
  facts: [
    { label: 'Removed', value: '258.4 mm³' },
    { label: 'Total removed', value: '516.8 mm³' },
  ],
  operations: ['Countersinking'],
  cost: null,
};
const line = (id: string, text: string, state: string, needsReview: boolean) => ({
  id,
  text,
  state,
  needsReview,
});

describe('the card beside a selection on the model', () => {
  it('shows the instances together with their total, and offers the rest of the feature', () => {
    const out = renderToStaticMarkup(
      createElement(SelectedFeatureCard, {
        card,
        currencySymbol: '₹',
        action: {
          label: 'Select all 3',
          title: 'Select every instance of this feature together',
          onClick: () => undefined,
        },
      }),
    );
    expect(out).toContain('2 instances · 2 faces');
    expect(out).toContain('Total removed');
    expect(out).toContain('516.8 mm³');
    expect(out).toContain('Select all 3');
    expect(out).not.toContain('selected-feature-pmi');
  });

  it('lists the PMI on the selected faces, and says where the rest is when there are many', () => {
    const lines = Array.from({ length: 7 }, (_, i) =>
      line(
        `r${String(i)}`,
        `Diameter ${String(i + 1)} ±0.1 mm`,
        i === 0 ? 'review' : 'native',
        i === 0,
      ),
    );
    const out = renderToStaticMarkup(
      createElement(SelectedFeatureCard, {
        card: { ...card, pmi: { lines, partRecords: 9 } },
        currencySymbol: '₹',
      }),
    );
    expect(out).toContain('PMI on these faces (7)');
    expect(out).toContain('Diameter 5 ±0.1 mm');
    expect(out).not.toContain('Diameter 6 ±0.1 mm');
    expect(out).toContain('+2 more in the Selected tab');
  });

  it('holds figures only: no PMI section when the faces carry none, and no closing line', () => {
    const none = renderToStaticMarkup(
      createElement(SelectedFeatureCard, {
        card: { ...card, pmi: { lines: [], partRecords: 0 } },
        currencySymbol: '₹',
      }),
    );
    expect(none).not.toContain('selected-feature-pmi');
    expect(none).not.toContain('No PMI');
    expect(none).not.toContain('Measured from the CAD model');
    expect(none).toContain('516.8 mm³');
  });

  it('the Selected tab still says why a selection has no PMI', () => {
    const none = renderToStaticMarkup(
      createElement(SelectionPmiList, { pmi: { lines: [], partRecords: 0 } }),
    );
    expect(none).toContain('No PMI was read for this part');
    const elsewhere = renderToStaticMarkup(
      createElement(SelectionPmiList, { pmi: { lines: [], partRecords: 4 } }),
    );
    expect(elsewhere).toContain(
      'None of the part&#x27;s 4 PMI records name these faces.',
    );
  });
});

describe('the Selected tab for faces in no feature', () => {
  it('counts the faces, adds their area up and lists each one', () => {
    const out = renderToStaticMarkup(
      createElement(SelectedFacesList, {
        rows: [
          { faceId: 20, surface: 'Flat', areaMm2: 66.2, direction: '+Y' },
          {
            faceId: 23,
            surface: 'Cylindrical',
            areaMm2: 90,
            diameterMm: 8,
            direction: 'axis +Z',
          },
        ],
      }),
    );
    expect(out).toContain('Flat, Cylindrical faces');
    expect(out).toContain('156.2 mm²');
    expect(out).toContain('Ø8.00');
    expect(out).toContain('these faces');
  });

  it('is nothing when no such face is selected', () => {
    expect(renderToStaticMarkup(createElement(SelectedFacesList, { rows: [] }))).toBe('');
  });
});
