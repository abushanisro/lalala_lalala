import { describe, expect, it } from 'vitest';

import { standing } from '@/components/features/intake/ImportedPartsCard';

describe("where an imported part stands, in the chat's box", () => {
  it('is its cost once the cost engines have one, in its own currency', () => {
    expect(
      standing(
        { computedCost: 41.7, computedCostCurrency: 'USD', file3dPath: 'x.step' },
        true,
      ),
    ).toEqual({ text: '$41.70', busy: false });
    expect(
      standing(
        { computedCost: 1250, computedCostCurrency: 'INR', file3dPath: 'x.step' },
        false,
      ).text,
    ).toContain('1,250.00');
  });

  it('is what is being done with it while the work goes on, and what is missing once it stopped', () => {
    expect(standing({ file3dPath: undefined }, true)).toEqual({
      text: 'Importing',
      busy: true,
    });
    expect(standing({ file3dPath: 'x.step' }, true)).toEqual({
      text: 'Costing',
      busy: true,
    });
    expect(standing({ file3dPath: 'x.step', computedCost: 0 }, false)).toEqual({
      text: 'Not costed',
      busy: false,
    });
    expect(standing({ file3dPath: undefined }, false)).toEqual({
      text: 'No 3D model',
      busy: false,
    });
  });

  it('is costed or being costed for a part with only its 2D drawing: it is costed from the drawing', () => {
    expect(
      standing(
        { file2dPath: 'ring.pdf', computedCost: 921.9, computedCostCurrency: 'INR' },
        false,
      ).text,
    ).toContain('921.90');
    expect(standing({ file2dPath: 'ring.pdf' }, true)).toEqual({
      text: 'Costing',
      busy: true,
    });
    expect(standing({ file2dPath: 'ring.pdf' }, false)).toEqual({
      text: 'Not costed',
      busy: false,
    });
  });
});
