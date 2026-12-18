import { describe, expect, it } from 'vitest';

import type { CostChangeResult } from '@/lib/api/cost-studio';
import { toleranceCostChange } from '@/lib/features/tolerance-cost-change';

const totals = (total: number) => ({
  total,
  material: null,
  process: null,
  setup: null,
  tooling: null,
  quote: null,
});
const rupees = { symbol: '₹', fromUsd: 90 };
const result = (over: Partial<CostChangeResult>): CostChangeResult => ({
  checkpointId: 'C1',
  bomItemId: 'I1',
  revision: 2,
  before: totals(10),
  after: totals(10.5),
  warnings: [],
  display: { before: rupees, after: rupees },
  ...over,
});

describe('what entering tolerances did to the cost', () => {
  it('gives the cost per part before and after in the currency the part is shown in, and each operation that changed', () => {
    const change = toleranceCostChange(
      result({
        rows: [
          {
            id: 'process:R1',
            name: 'Reaming',
            kind: 'process',
            before: null,
            after: 0.5,
          },
          { id: 'process:D1', name: 'Drilling', kind: 'process', before: 2, after: 2.1 },
          { id: 'process:G1', name: 'Grinding', kind: 'process', before: 1, after: null },
          { id: 'part:I1', name: 'Cover', kind: 'part', before: 10, after: 10.5 },
        ],
      }),
    );
    expect(change).toEqual({
      before: '₹900.00',
      after: '₹945.00',
      moved: true,
      warnings: [],
      rows: [
        { name: 'Reaming', text: 'added, ₹45.00' },
        { name: 'Drilling', text: '₹180.00 to ₹189.00' },
        { name: 'Grinding', text: 'removed, was ₹90.00' },
      ],
    });
  });

  it('says the cost did not move when the process holds what was entered', () => {
    expect(toleranceCostChange(result({ after: totals(10), rows: [] }))).toMatchObject({
      before: '₹900.00',
      after: '₹900.00',
      moved: false,
      rows: [],
    });
  });

  it('shows dollars when the change states no currency, and passes on what the costing warned of', () => {
    expect(
      toleranceCostChange(
        result({ display: undefined, warnings: ['Set the cycle time of: Honing.'] }),
      ),
    ).toMatchObject({
      before: '$10.00',
      after: '$10.50',
      warnings: ['Set the cycle time of: Honing.'],
    });
  });
});
