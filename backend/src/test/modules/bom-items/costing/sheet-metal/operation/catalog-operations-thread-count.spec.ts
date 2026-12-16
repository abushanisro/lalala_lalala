import { SheetMetalCatalogOperationsService } from '../../../../../../modules/bom-items/costing/sheet-metal/operation/catalog-operations.service';

describe('SheetMetalCatalogOperationsService thread count', () => {
  it('does not build an occurrence per counted thread beyond the limit', async () => {
    const resolveProcessIdentities = jest.fn().mockResolvedValue({});
    const service = new SheetMetalCatalogOperationsService(
      { getClient: jest.fn().mockReturnValue({}) } as never,
      { resolveProcessIdentities } as never,
      {} as never,
    );
    const notes = await service.attach({
      lines: [{ machineClass: 'press', process: 'Punch' }] as never,
      features: [],
      threads: [{ size: 'M6', count: 2_000_000_000 }],
      thicknessMm: 2,
      family: 'sheet_metal',
      accessToken: 't',
    });
    expect(notes).toEqual([]);
    expect(resolveProcessIdentities).toHaveBeenCalled();
  });
});
