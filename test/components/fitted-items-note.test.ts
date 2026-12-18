import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  FittedItemsNote,
  fittedItemsOf,
} from '@/components/features/workspace/FittedItemsNote';

const graph = {
  summary: {
    fittedItems: {
      model: 'u/p/1_housing.stp',
      part: 'HOUSING',
      items: [
        { name: 'INSERT 8-32', quantity: 38 },
        { name: 'PIN DOWEL', quantity: 5 },
      ],
    },
  },
};

describe('the items fitted to a part in its model file', () => {
  it('are read from the analysis, and are none for a part whose file was the part alone', () => {
    expect(fittedItemsOf(graph)?.items).toHaveLength(2);
    expect(fittedItemsOf({ summary: {} })).toBeNull();
    expect(fittedItemsOf(null)).toBeNull();
    expect(fittedItemsOf({ summary: { fittedItems: { items: [] } } })).toBeNull();
  });

  it('are said over the viewer with how many are not in the cost, the list folded', () => {
    const markup = renderToStaticMarkup(
      createElement(FittedItemsNote, { featureGraph: graph }),
    );
    expect(markup).toContain('Assembly file: costed as its own part.');
    expect(markup).toContain('43 fitted items are not in this cost');
    expect(markup).toContain('<details');
    expect(markup).not.toContain('open=""');
    expect(markup).toContain('INSERT 8-32');
    expect(markup).toContain('× 38');
  });

  it('say nothing for a part with none', () => {
    expect(
      renderToStaticMarkup(
        createElement(FittedItemsNote, { featureGraph: { summary: {} } }),
      ),
    ).toBe('');
  });
});
