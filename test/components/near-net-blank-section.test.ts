import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { NearNetBlankSection } from '@/components/features/manufacturing-intelligence/NearNetBlankSection';
import type {
  BlankCostComparison,
  BlankModelView,
  StartingPieceQuote,
} from '@/lib/costing/near-net-blank-view';

const side = (over: Partial<StartingPieceQuote>): StartingPieceQuote => ({
  startsFrom: null,
  boughtKg: null,
  materialCost: 0,
  removedKg: null,
  processCost: 0,
  cycleTimeMin: 0,
  setups: null,
  totalCost: 0,
  ...over,
});
const COST: BlankCostComparison = {
  currency: 'USD',
  currencySymbol: '$',
  blank: { priceBasis: "The blank is priced as its own mass of the part's material." },
  fromStock: side({
    startsFrom: '90 mm round bar',
    boughtKg: 0.5,
    materialCost: 2,
    removedKg: 0.4,
    processCost: 20,
    cycleTimeMin: 36,
    setups: 2,
    totalCost: 22,
  }),
  fromBlank: side({
    startsFrom: 'near-net blank (ring.step)',
    boughtKg: 0.2,
    materialCost: 0.8,
    removedKg: 0.1,
    processCost: 14,
    cycleTimeMin: 28.5,
    setups: 2,
    totalCost: 14.8,
  }),
  saving: {
    totalCost: 7.2,
    materialCost: 1.2,
    processCost: 6,
    cycleTimeMin: 7.5,
    removedKg: 0.3,
  },
};
const VIEW: BlankModelView = {
  fileName: 'ring.step',
  comparedAt: null,
  faces: { asSupplied: 0, allowance: 1, cutFromSolid: 0, notRead: 0 },
  comparison: {
    comparison_version: 'near-net-2',
    aligned: true,
    misalignment: null,
    target_volume_mm3: 37000,
    source_volume_mm3: 74000,
    removed_volume_mm3: 37000,
    faces: [],
  },
};

const state = vi.hoisted((): { view: unknown; cost: unknown } => ({
  view: null,
  cost: null,
}));
vi.mock('@/lib/api/hooks/useBlankModel', () => ({
  useBlankModel: () => ({ data: state.view }),
  useAttachBlankModel: () => ({ isPending: false, mutate: vi.fn() }),
  useRemoveBlankModel: () => ({ isPending: false, mutate: vi.fn() }),
  useBlankCostComparison: () => ({ data: state.cost, isLoading: false, error: null }),
}));

const html = (view: BlankModelView | null, cost: BlankCostComparison | null) => {
  state.view = view;
  state.cost = cost;
  return renderToStaticMarkup(
    createElement(NearNetBlankSection, {
      itemId: 'item',
      hasStepModel: true,
      batchSize: 100,
      factory: 'USA',
    }),
  );
};
const text = (markup: string) => markup.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

describe('the near-net blank section: the part from its blank beside the same part from stock', () => {
  it('states the material utilization of each starting piece, between what is machined off and the machining time', () => {
    const out = text(html(VIEW, COST));
    expect(out).toContain(
      '|Machined off|0.4 kg|0.1 kg|Material utilization|20%|50%|Machining time|36 min|28.5 min|',
    );
  });

  it('says how much less metal the blank needs, under the cost saving', () => {
    const out = text(html(VIEW, COST));
    const saving = out.indexOf(
      'From the blank: $7.20 less a part (32.7%) and 7.5 min less machining.',
    );
    const metal = out.indexOf(
      'The blank needs 60% less metal than the stock: 0.2 kg against 0.5 kg a part.',
    );
    expect(saving).toBeGreaterThan(-1);
    expect(metal).toBeGreaterThan(saving);
  });

  it('says nothing of metal when a mass is not known, and shows a dash for the utilization', () => {
    const out = text(
      html(VIEW, { ...COST, fromStock: { ...COST.fromStock, boughtKg: null } }),
    );
    expect(out).not.toContain('The blank needs');
    expect(out).toContain('|Material utilization|Not set|50%|');
  });

  it('a part with no blank shows the upload prompt and no comparison', () => {
    const out = text(
      html({ fileName: null, comparedAt: null, comparison: null, faces: null }, null),
    );
    expect(out).toContain('Upload blank model');
    expect(out).not.toContain('Material utilization');
  });
});
