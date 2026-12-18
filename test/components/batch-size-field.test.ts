import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { BatchSizeField } from '@/components/features/intake/BatchSizeField';

const shown = (batchSize: number | null, annualVolume: number | null) =>
  / value="([^"]*)"/.exec(
    renderToStaticMarkup(
      createElement(BatchSizeField, { batchSize, annualVolume, onType: () => undefined }),
    ),
  )?.[1];

describe("a plan's batch size field", () => {
  it('is never blank: with none set it shows the batch the cost will use', () => {
    expect(shown(null, 10)).toBe('3');
    expect(shown(null, 5000)).toBe('1250');
    expect(shown(null, null)).toBe('1');
  });

  it('shows the batch the person set, whatever the yearly quantity', () => {
    expect(shown(25, 10)).toBe('25');
  });
});
