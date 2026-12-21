import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { RawMaterialEditForm } from '@/components/features/raw-materials/RawMaterialEditForm';
import type { RawMaterialEditorData } from '@/lib/api/hooks/useRawMaterials';
import type { CostRegion } from '@/lib/raw-materials/price-display';

const ID = '521440ae-24bd-471a-9ea0-2a1c59827552';
const FORMS = ['round_bar', 'hex_bar', 'sheet'];
const SHARED_REASON =
  "This is a shared catalog material: every organization's costs use it, so it cannot be edited. Use Add Material to create your own.";

const stock = (stockForm: string, location: string, pricePerKg: number) => ({
  stockForm,
  location,
  pricePerKg,
  currencyCode: 'USD',
  source: location === 'India' ? 'India price index' : 'eMithran Baseline',
  priceAsOf: '2026-11-01',
  staleSince: null,
});

const editorOf = (editable: boolean): RawMaterialEditorData => ({
  material: {
    id: ID,
    materialGroup: 'Ferrous & Non-Ferrous',
    material: 'Generic Aluminum, ANSI 6061',
    materialGrade: 'Aluminum, ANSI 6061',
    materialType: 'Aluminum',
    costUsa: 5.875,
    costIndia: 4.6392,
    costIndiaKind: 'estimated_regional',
    costIndiaConfidence: 'derived',
    costIndiaAsOf: '2026-11-01',
    userId: 'u',
    createdAt: new Date(0),
    updatedAt: new Date(0),
  },
  properties: [
    {
      propertyKey: 'density_kg_m3',
      valueNum: 2700,
      valueText: null,
      unit: 'kg/m3',
      sourceVersion: '2026-SMUsa',
    },
  ],
  stockPrices: [
    stock('round_bar', 'India', 4.095),
    stock('hex_bar', 'India', 4.627),
    stock('round_bar', 'USA', 5.875),
    stock('hex_bar', 'USA', 6.639),
    stock('sheet', 'USA', 6.472),
  ],
  stockForms: FORMS,
  editable,
  readOnlyReason: editable ? null : SHARED_REASON,
});

const html = (editor: RawMaterialEditorData, region: CostRegion) => {
  const client = new QueryClient();
  client.setQueryData(['raw-materials', 'editor', ID], editor);
  client.setQueryData(['raw-materials', 'stock-prices', ID], editor.stockPrices);
  client.setQueryData(['raw-materials', 'stock-forms'], { forms: FORMS });
  client.setQueryData(['raw-materials', 'filter-options'], {
    materialGroups: ['Ferrous & Non-Ferrous'],
    materialTypes: ['Aluminum'],
  });
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(RawMaterialEditForm, {
        materialId: ID,
        onClose: () => undefined,
        region,
        inrPerUsd: 93.93,
      }),
    ),
  );
};

const inputs = (markup: string) => markup.match(/<input[^>]*>/g) ?? [];
const isDisabled = (element: string) => element.includes(' disabled=""');
const buttonNamed = (markup: string, name: string) =>
  (markup.match(/<button[^>]*>.*?<\/button>/g) ?? []).find((b) => b.includes(name)) ?? '';

describe('the Edit Material form on the Raw Materials page', () => {
  it('shows the price and stock prices of the cost region the page is set to', () => {
    const markup = html(editorOf(false), 'india');
    expect(markup).toContain('Cost per kg (India)');
    expect(markup).toContain('₹435.76');
    expect(markup).toContain('Estimated regional price · Nov 2026');
    expect(markup).toContain('Stock prices (India');
    expect(markup).toContain('₹384.64');
    expect(markup).not.toContain('Stock prices (USA');
    expect(markup).not.toContain('value="5.875"');
  });

  it('opens a shared catalog material read-only and says why', () => {
    const markup = html(editorOf(false), 'india');
    expect(markup).toContain(SHARED_REASON.replace(/'/g, '&#x27;'));
    expect(inputs(markup).every(isDisabled)).toBe(true);
    expect(isDisabled(buttonNamed(markup, 'Save changes'))).toBe(true);
  });

  it("keeps the organization's own material editable", () => {
    const markup = html(editorOf(true), 'usa');
    expect(markup).not.toContain(SHARED_REASON.replace(/'/g, '&#x27;'));
    const editable = inputs(markup).filter((input) => !isDisabled(input));
    expect(
      editable.some((input) => input.includes('value="Generic Aluminum, ANSI 6061"')),
    ).toBe(true);
    expect(editable.some((input) => input.includes('value="5.875"'))).toBe(true);
    expect(editable.some((input) => input.includes('value="2700"'))).toBe(true);
  });

  it('shows stock prices as figures, since they are shared by every row of the alloy', () => {
    const markup = html(editorOf(true), 'usa');
    expect(markup).toContain('Stock prices (USA');
    expect(markup).toContain('$6.639');
    expect(inputs(markup).some((input) => input.includes('value="6.639"'))).toBe(false);
  });
});
