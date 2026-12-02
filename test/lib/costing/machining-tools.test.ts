// How a machining line's cutting tools read on the page: the figures are the engine's own (backend MachiningToolUse), only worded here.
// The turning insert and the bulk milling run are as the engine returned them for a real saved part.
import { describe, expect, it } from 'vitest';

import type { MachiningToolUse } from '@/lib/api/hooks/useBOMItems';
import { priceBasisLabel, toolCostUsd, toolFigure, toolName, toolSummary, toolTotals } from '@/lib/costing/machining-tools';

const insert: MachiningToolUse = {
  operation: 'Rough Turning', label: 'Ring Ø130 x 28.1 mm', featureIds: [], toolType: 'Turning Insert', toolSeries: 'Virtual Turning Insert',
  construction: null, diameterMm: null, toolMaterial: 'Carbide', holder: null, minutesInCut: 2.726233775718143, toolLifeMin: 35, toolLifeCostUsd: 6,
  priceBasis: 'reference', priceSource: 'tblGeneralTurning: cut code 15.22', livesPerPart: 0.07789239359194695, wearCostUsd: 0.46735436155168175,
  changeSecPerPart: 4.6735436155168175, changeCostUsd: 0.03094924438720026, notes: [], ref: null, calculationTrace: [],
};
const endMill: MachiningToolUse = {
  ...insert, operation: 'Rough Milling', label: null, toolType: 'End Mill', toolSeries: 'Solid Carbide End Mill', construction: 'solid', diameterMm: 10,
  holder: { type: 'Collet Chuck', diameterMm: 10 }, minutesInCut: 0.5, toolLifeMin: 83, toolLifeCostUsd: 28.53, priceBasis: 'regional',
  livesPerPart: 0.5 / 83, wearCostUsd: 0.1719, changeSecPerPart: 0.36, changeCostUsd: 0.008,
};
const bulk: MachiningToolUse = {
  ...insert, operation: 'Bulk Milling', label: 'Bulk Milling', toolType: null, toolSeries: null, toolMaterial: null, minutesInCut: null, toolLifeMin: null,
  toolLifeCostUsd: null, priceBasis: null, priceSource: null, livesPerPart: 0, wearCostUsd: 0, changeSecPerPart: 0, changeCostUsd: 0,
  notCosted: 'Not costed: bulk milling is timed by a material removal rate, which names no cutter to price.',
};

describe('the name of a tool', () => {
  it('is its size, how it is made, its material and its kind, as far as the engine names them', () => {
    expect(toolName(insert)).toBe('Carbide Turning Insert');
    expect(toolName(endMill)).toBe('Ø10 mm solid Carbide End Mill');
    expect(toolName({ ...endMill, diameterMm: 6.35 })).toBe('Ø6.35 mm solid Carbide End Mill');
  });

  it('falls back to the series, and says so when the engine names no tool', () => {
    expect(toolName({ ...insert, toolType: null })).toBe('Carbide Virtual Turning Insert');
    expect(toolName(bulk)).toBe('No cutting tool named');
  });
});

describe('what a tool adds to the part', () => {
  it('is its wear plus the machine time of changing it when worn', () => {
    expect(toolCostUsd(insert)).toBeCloseTo(0.46735436 + 0.03094924, 6);
  });

  it('adds up over a line, with the tools that have no cost counted apart', () => {
    const totals = toolTotals([insert, endMill, bulk]);
    expect(totals.costed).toBe(2);
    expect(totals.notCosted).toBe(1);
    expect(totals.wearUsd).toBeCloseTo(0.46735436 + 0.1719, 6);
    expect(totals.changeUsd).toBeCloseTo(0.03094924 + 0.008, 6);
    expect(toolTotals([])).toEqual({ costed: 0, notCosted: 0, wearUsd: 0, changeUsd: 0 });
  });
});

describe('the words beside the figures', () => {
  it('a closed tool says what it is and how long it cuts; one with no cost says why', () => {
    expect(toolSummary(insert)).toBe('Carbide Turning Insert · 2.73 min in cut');
    expect(toolSummary(bulk)).toBe('Not costed: bulk milling is timed by a material removal rate, which names no cutter to price.');
  });

  it('says where the cost of one tool life was read', () => {
    expect(priceBasisLabel('reference')).toBe('the reference table');
    expect(priceBasisLabel('regional')).toBe('the price on file for this location');
    expect(priceBasisLabel('reference_converted')).toBe('the USA price, as this location has none on file');
    expect(priceBasisLabel(null)).toBeNull();
  });

  it('writes small figures with enough digits to tell them apart', () => {
    expect(toolFigure(0.07789239359194695)).toBe('0.0779');
    expect(toolFigure(4.6735436155168175)).toBe('4.67');
    expect(toolFigure(35)).toBe('35');
    expect(toolFigure(1234.56)).toBe('1234.6');
    expect(toolFigure(0)).toBe('0');
  });
});
