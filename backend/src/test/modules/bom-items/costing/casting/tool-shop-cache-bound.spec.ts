import {
  CastingReferenceService,
  MAX_TOOL_SHOP_ENTRIES,
  toolShopCacheKey,
} from '../../../../../modules/bom-items/costing/casting/casting-reference.service';

function service() {
  let reads = 0;
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    then: (resolve: (r: unknown) => unknown) => {
      reads++;
      return Promise.resolve({
        data: [
          {
            key: 'digital_factory_settings_usa',
            raw: {
              rows: [
                {
                  name: 'Default',
                  design_usd_per_hr: 1,
                  machining_usd_per_hr: 1,
                  assembly_usd_per_hr: 1,
                  tryout_usd_per_hr: 1,
                },
              ],
            },
          },
          {
            key: 'digital_factory_tool_materials_usa',
            raw: { rows: [{ name: 'Steel', usd_per_kg: 1 }] },
          },
        ],
        error: null,
      }).then(resolve);
    },
  };
  const svc = new CastingReferenceService({
    getPrivilegedClient: () => ({ from: () => chain }),
  } as never);
  return { svc, reads: () => reads };
}

describe('tool shop cache', () => {
  it('names a location by its slug, so spelling and case variants are one entry', () => {
    expect(toolShopCacheKey('W. Europe')).toBe(toolShopCacheKey(' w.  europe '));
    expect(toolShopCacheKey(null)).toBe('usa');
  });

  it('holds at most MAX_TOOL_SHOP_ENTRIES shops however many location strings are sent', async () => {
    const { svc } = service();
    for (let i = 0; i < MAX_TOOL_SHOP_ENTRIES * 3; i++)
      await svc.getToolShop(`place ${i}`);
    expect((svc as any).cachedToolShop.size).toBeLessThanOrEqual(MAX_TOOL_SHOP_ENTRIES);
  });
});
