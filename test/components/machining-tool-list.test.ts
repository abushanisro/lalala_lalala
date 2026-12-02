// The cutting tools under a machining line's cost: each with what it cuts and what it adds to the part; one opened shows what that
// figure is made of. A tool that could not be costed stays in the list with its reason.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { MachiningToolDetails, MachiningToolList } from '@/components/costing/MachiningToolList';
import type { MachiningToolUse } from '@/lib/api/hooks/useBOMItems';

const insert: MachiningToolUse = {
  operation: 'Rough Turning', label: 'Ring Ø130 x 28.1 mm', featureIds: [], toolType: 'Turning Insert', toolSeries: 'Virtual Turning Insert',
  construction: null, diameterMm: null, toolMaterial: 'Carbide', holder: null, minutesInCut: 2.726233775718143, toolLifeMin: 35, toolLifeCostUsd: 6,
  priceBasis: 'reference', priceSource: 'tblGeneralTurning: cut code 15.22', livesPerPart: 0.07789239359194695, wearCostUsd: 0.46735436155168175,
  changeSecPerPart: 4.6735436155168175, changeCostUsd: 0.03094924438720026, notes: ['The machine has no time to replace a worn tool on file.'],
  ref: { kind: 'calculation', name: 'Machining - Tool Wear', evidence: null, steps: [] }, calculationTrace: [],
};
const bulk: MachiningToolUse = {
  ...insert, operation: 'Bulk Milling', label: null, toolType: null, toolSeries: null, toolMaterial: null, minutesInCut: null, toolLifeMin: null,
  toolLifeCostUsd: null, priceBasis: null, priceSource: null, livesPerPart: 0, wearCostUsd: 0, changeSecPerPart: 0, changeCostUsd: 0, notes: [], ref: null,
  notCosted: 'Not costed: bulk milling is timed by a material removal rate, which names no cutter to price.',
};
const money = (usd: number) => `$${usd.toFixed(4)}`;
const list = (tools: MachiningToolUse[] | undefined, defaultOpen = true) => renderToStaticMarkup(createElement(MachiningToolList, { tools, money, defaultOpen }));

describe('the cutting tools of a machining line', () => {
  it('shows nothing for a line with no tools', () => {
    expect(list(undefined)).toBe('');
    expect(list([])).toBe('');
  });

  it('lists each tool with what it cuts, the tool and what it adds to the part', () => {
    const out = list([insert, bulk]);
    expect(out).toContain('Cutting tools');
    expect(out).toContain('Ring Ø130 x 28.1 mm');
    expect(out).toContain('Carbide Turning Insert · 2.73 min in cut');
    // wear 0.4674 + changes 0.0309
    expect(out).toContain('$0.4983');
    expect(out).toContain('2 tools: wear $0.4674, changes $0.0309; 1 not costed');
  });

  it('keeps a tool that could not be costed in the list, under its operation, with the reason and no figure', () => {
    const out = list([bulk]);
    expect(out).toContain('Bulk Milling');
    expect(out).toContain('Not costed: bulk milling is timed by a material removal rate, which names no cutter to price.');
    expect(out).toContain('1 tool: wear $0.0000, changes $0.0000; 1 not costed');
    expect(out).not.toContain('$0.4983');
  });

  it('starts closed on the page: one row with the count and what the tools add, the not costed ones counted', () => {
    const out = list([insert, bulk], false);
    expect(out).toContain('Cutting tools');
    expect(out).toContain('2 tools: wear $0.4674, changes $0.0309; 1 not costed');
    expect(out).toContain('aria-expanded="false"');
    expect(out).not.toContain('Ring Ø130 x 28.1 mm');
  });

  it('opened, every tool starts closed', () => {
    const out = list([insert]);
    expect(out).toContain('Ring Ø130 x 28.1 mm');
    expect(out).not.toContain('One tool life');
  });
});

describe('a tool, opened', () => {
  const details = (tool: MachiningToolUse) => renderToStaticMarkup(createElement(MachiningToolDetails, { tool, money }));

  it('shows the tool, its life, what one life costs and where that was read, the time in cut, the wear and the changes', () => {
    const out = details(insert);
    expect(out).toContain('Carbide Turning Insert (Virtual Turning Insert)');
    expect(out).toContain('35 min');
    expect(out).toContain('$6.0000');
    expect(out).toContain('from the reference table: tblGeneralTurning: cut code 15.22');
    expect(out).toContain('2.73 min = 0.0779 of a tool life');
    expect(out).toContain('$0.4674');
    expect(out).toContain('4.67 s a part = $0.0309');
    expect(out).toContain('The machine has no time to replace a worn tool on file.');
    // the eye that opens the Tool Wear calculation
    expect(out).toContain('How it is calculated');
    expect(out).toContain('Where Tool wear comes from');
  });

  it('a tool with no cost shows no wear, no changes and no eye', () => {
    const out = details(bulk);
    expect(out).toContain('No cutting tool named');
    expect(out).not.toContain('Wear');
    expect(out).not.toContain('Worn-tool changes');
    expect(out).not.toContain('How it is calculated');
  });
});
