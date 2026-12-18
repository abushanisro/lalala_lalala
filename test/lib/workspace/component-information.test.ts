import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { PartSummaryView } from '@/components/features/manufacturing-intelligence/PartSummaryTab';
import type { PartSummary } from '@/lib/api/hooks/useBOMItems';
import { NO_FIGURE, componentInformation } from '@/lib/workspace/component-information';

const BRACKET: PartSummary['component'] = {
  roughMassKg: 1.51,
  finishMassKg: 0.11,
  lengthMm: 83,
  widthMm: 66,
  heightMm: 65,
  surfaceAreaMm2: 19464.77,
  volumeMm3: 38354.17,
};

describe("the part's Component Information beside the chat", () => {
  it('names the seven figures and writes each to two decimals, thousands separated', () => {
    expect(componentInformation(BRACKET)).toEqual([
      { label: 'Rough Mass (kg)', value: '1.51' },
      { label: 'Finish Mass (kg)', value: '0.11' },
      { label: 'Length (mm)', value: '83.00' },
      { label: 'Width (mm)', value: '66.00' },
      { label: 'Height (mm)', value: '65.00' },
      { label: 'Surface Area (mm^2)', value: '19,464.77' },
      { label: 'Volume (mm^3)', value: '38,354.17' },
    ]);
  });

  it('writes a dash for a figure the part summary does not hold, never a zero', () => {
    const none = componentInformation({
      roughMassKg: null,
      finishMassKg: Number.NaN,
      lengthMm: null,
      widthMm: null,
      heightMm: null,
      surfaceAreaMm2: null,
      volumeMm3: null,
    });
    expect(none.map((figure) => figure.value)).toEqual(
      Array.from({ length: 7 }, () => NO_FIGURE),
    );
    expect(componentInformation({ ...BRACKET, roughMassKg: 0 })[0]).toEqual({
      label: 'Rough Mass (kg)',
      value: '0.00',
    });
  });

  it('reads the same as the Summary tab of the full page: every name and every value is in its Component Information', () => {
    const summary: PartSummary = {
      currency: 'USD',
      basis: 'applied',
      component: {
        roughMassKg: 0.0296,
        finishMassKg: 0.0266,
        lengthMm: 170.5171,
        widthMm: 95.0861,
        heightMm: 51.8351,
        surfaceAreaMm2: 25695.5501,
        volumeMm3: 18844.74,
      },
      production: {
        digitalFactory: { primary: 'USA', secondary: null, toolshop: null },
        annualVolume: 1000,
        batchSize: 250,
        productionLifeYears: 5,
        lifetimeVolume: 5000,
      },
      material: {
        catalog: null,
        name: null,
        stock: null,
        composition: null,
        utilizationPct: null,
        unitCostUsdPerKg: null,
      },
      costByCategory: [],
      costByProcess: [],
      costs: {
        piecePartCostUsd: null,
        fullyBurdenedCostUsd: null,
        totalCapitalInvestmentsUsd: null,
        targetCostUsd: null,
        varianceToTargetCostPct: null,
        targetMassKg: null,
        varianceToTargetMassPct: null,
      },
      notModelled: {},
      uncosted: [],
    };
    const page = renderToStaticMarkup(createElement(PartSummaryView, { summary }))
      .replace(/<[^>]+>/g, '|')
      .replace(/\|+/g, '|');
    const panel = page.slice(
      page.indexOf('Component Information'),
      page.indexOf('Production Information'),
    );
    for (const figure of componentInformation(summary.component))
      expect(panel).toContain(`|${figure.label}|${figure.value}|`);
  });
});
