import { BadRequestException } from '@nestjs/common';

import { ToolingCostSnapshotService } from '../../../../modules/bom-items/services/tooling-cost-snapshot.service';

const mold = {
  moldClass: 'Class104',
  moldCostUsd: 9808.59,
  moldCostPerPartUsd: 1.9617,
  annualVolume: 1000,
  productionLifeYears: 5,
  moldsRequired: 1,
};
const OWNED = 'auto_fill_from_scenario:mold';

function build(records: object[]) {
  const tooling = {
    findAll: jest.fn().mockResolvedValue({ records }),
    remove: jest.fn().mockResolvedValue(undefined),
    create: jest.fn().mockResolvedValue({}),
  };
  const svc = new ToolingCostSnapshotService(tooling as never);
  const run = (summary: object) =>
    svc.ensure({
      bomItemId: 'i1',
      summary: { family: 'plastic_molded', ...summary } as never,
      userId: 'u',
      organizationId: 'o',
      token: 't',
    });
  return { tooling, run };
}
const current = {
  id: 'r1',
  description: 'Injection mold (SPI Class104)',
  unitCost: 9808.59,
  amortizationParts: 5000,
  notes: OWNED,
  costCurrencyBasis: 'local',
  manufacturingProcess: 'injection_molding',
  catalogSource: null,
};

describe('ToolingCostSnapshotService', () => {
  it('writes the mold as a tooling item, in USD, spread over the job', async () => {
    const { tooling, run } = build([]);
    expect(await run({ tooling: mold })).toEqual({
      action: 'replaced',
      items: ['Injection mold (SPI Class104)'],
    });
    expect(tooling.create).toHaveBeenCalledWith(
      expect.objectContaining({
        bomItemId: 'i1',
        unitCost: 9808.59,
        quantity: 1,
        amortizationParts: 5000,
        usagePercentage: 100,
        notes: OWNED,
      }),
      'u',
      't',
      'o',
      { currency: 'USD' },
    );
  });

  it('writes again a record of its own that is right in every figure but was stored with no declared currency', async () => {
    for (const costCurrencyBasis of ['legacy_unverified', undefined]) {
      const { tooling, run } = build([{ ...current, costCurrencyBasis }]);
      expect(await run({ tooling: mold })).toMatchObject({ action: 'replaced' });
      expect(tooling.remove).toHaveBeenCalledWith('r1', 'u', 't');
      expect(tooling.create).toHaveBeenCalledWith(
        expect.objectContaining({ unitCost: 9808.59, notes: OWNED }),
        'u',
        't',
        'o',
        { currency: 'USD' },
      );
    }
    const converted = build([{ ...current, costCurrencyBasis: 'converted' }]);
    expect(await converted.run({ tooling: mold })).toMatchObject({ action: 'kept' });
  });

  it('keeps a record that is already right, so applying again changes nothing', async () => {
    const { tooling, run } = build([current]);
    expect(await run({ tooling: mold })).toMatchObject({ action: 'kept' });
    expect(tooling.create).not.toHaveBeenCalled();
    expect(tooling.remove).not.toHaveBeenCalled();
  });

  it('replaces a stale one (the volume changed) instead of adding a second', async () => {
    const { tooling, run } = build([{ ...current, amortizationParts: 3000 }]);
    await run({ tooling: mold });
    expect(tooling.remove).toHaveBeenCalledWith('r1', 'u', 't');
    expect(tooling.create).toHaveBeenCalledTimes(1);
  });

  it('removes the mold when the route no longer needs one, and never touches a tool the user added', async () => {
    const byHand = {
      id: 'r2',
      description: 'Fixture',
      unitCost: 500,
      amortizationParts: 1000,
      notes: 'my own',
    };
    const { tooling, run } = build([current, byHand]);
    expect(await run({})).toEqual({ action: 'none', items: [] });
    expect(tooling.remove).toHaveBeenCalledTimes(1);
    expect(tooling.remove).toHaveBeenCalledWith('r1', 'u', 't');
  });

  const jaws = {
    key: 'soft-jaws-setup-1',
    description: 'Vise soft jaws (setup 1)',
    detail: 'One set of 2',
    costUsd: 26,
    perPartUsd: 0.00104,
    amortizationParts: 25000,
    catalogSource: '2026-03:tblWorkholdingItemPrices:8',
  };
  const JAWS_NOTE = 'auto_fill_from_scenario:machining-soft-jaws-setup-1';
  const jawsRecord = {
    id: 'r3',
    description: 'Vise soft jaws (setup 1)',
    unitCost: 26,
    amortizationParts: 25000,
    notes: JAWS_NOTE,
    costCurrencyBasis: 'local',
    manufacturingProcess: 'machining',
    catalogSource: '2026-03:tblWorkholdingItemPrices:8',
  };

  it('writes a tool the engine priced from a catalog row as that catalog item of its process, not as a custom item', async () => {
    const { tooling, run } = build([]);
    await run({ family: 'milled', machiningTooling: [jaws] });
    expect(tooling.create).toHaveBeenCalledWith(
      expect.objectContaining({
        description: 'Vise soft jaws (setup 1)',
        unitCost: 26,
        manufacturingProcess: 'machining',
        catalogSource: '2026-03:tblWorkholdingItemPrices:8',
        isCustom: false,
        notes: JAWS_NOTE,
      }),
      'u',
      't',
      'o',
      { currency: 'USD' },
    );
  });

  it('writes a tool the engine worked out itself under its process, with no catalog row', async () => {
    const { tooling, run } = build([]);
    await run({ tooling: mold });
    expect(tooling.create).toHaveBeenCalledWith(
      expect.objectContaining({
        manufacturingProcess: 'injection_molding',
        catalogSource: null,
        isCustom: true,
      }),
      'u',
      't',
      'o',
      { currency: 'USD' },
    );
  });

  it('writes again a record of its own that was stored before its process and its row were (as a custom item with neither)', async () => {
    const before = { ...jawsRecord, manufacturingProcess: null, catalogSource: null };
    const { tooling, run } = build([before]);
    expect(await run({ family: 'milled', machiningTooling: [jaws] })).toMatchObject({
      action: 'replaced',
    });
    expect(tooling.remove).toHaveBeenCalledWith('r3', 'u', 't');
    expect(tooling.create).toHaveBeenCalledWith(
      expect.objectContaining({
        manufacturingProcess: 'machining',
        catalogSource: jaws.catalogSource,
        isCustom: false,
      }),
      'u',
      't',
      'o',
      { currency: 'USD' },
    );
    const kept = build([jawsRecord]);
    expect(await kept.run({ family: 'milled', machiningTooling: [jaws] })).toMatchObject({
      action: 'kept',
    });
  });

  it('still writes the tool when the catalog refuses its row (the staged data moved on): without the row, and the apply goes on', async () => {
    const { tooling, run } = build([]);
    tooling.create.mockRejectedValueOnce(
      new BadRequestException(
        '2026-03:tblWorkholdingItemPrices:8 is not an item of the Machining tooling catalog',
      ),
    );
    expect(await run({ family: 'milled', machiningTooling: [jaws] })).toEqual({
      action: 'replaced',
      items: ['Vise soft jaws (setup 1)'],
    });
    expect(tooling.create).toHaveBeenCalledTimes(2);
    expect(tooling.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        unitCost: 26,
        manufacturingProcess: 'machining',
        catalogSource: null,
        isCustom: true,
        notes: JAWS_NOTE,
      }),
      'u',
      't',
      'o',
      { currency: 'USD' },
    );
    const without = build([{ ...jawsRecord, catalogSource: null }]);
    expect(
      await without.run({ family: 'milled', machiningTooling: [jaws] }),
    ).toMatchObject({ action: 'kept' });
  });

  it('does not hide another failure of the write behind that fallback', async () => {
    const { tooling, run } = build([]);
    tooling.create.mockRejectedValue(new Error('database unavailable'));
    await expect(run({ family: 'milled', machiningTooling: [jaws] })).rejects.toThrow(
      'database unavailable',
    );
    expect(tooling.create).toHaveBeenCalledTimes(1);
  });
});
