import { MaterialResolutionService } from '../../../modules/bom-items/services/material-resolution.service';

const token = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`;
const rows = [{ raw_material_name: 'Grade X' }] as never;

const clientOf = (materialType: string, reads: { n: number }) =>
  ({
    from: () => {
      const chain: any = {
        select: () => chain,
        in: () => chain,
        order: () => chain,
        then: (resolve: (r: unknown) => unknown) => {
          reads.n++;
          return Promise.resolve({
            data: [
              {
                grade: 'Grade X',
                material_type: materialType,
                density_kg_m3: 7800,
                cost_india: 1,
              },
            ],
            error: null,
          }).then(resolve);
        },
      };
      return chain;
    },
  }) as never;

describe('stock price materials', () => {
  const svc = new MaterialResolutionService({} as never) as any;

  it("are kept per caller: a second user does not get what the first user's organization holds", async () => {
    const reads = { n: 0 };
    const a = await svc.loadStockPriceMaterials(
      token('user-a'),
      clientOf('Private A', reads),
      'India',
      rows,
    );
    const b = await svc.loadStockPriceMaterials(
      token('user-b'),
      clientOf('Private B', reads),
      'India',
      rows,
    );
    const a2 = await svc.loadStockPriceMaterials(
      token('user-a'),
      clientOf('changed', reads),
      'India',
      rows,
    );
    expect(a.get('grade x').materialType).toBe('Private A');
    expect(b.get('grade x').materialType).toBe('Private B');
    expect(a2.get('grade x').materialType).toBe('Private A');
    expect(reads.n).toBe(2);
  });

  it('holds a bounded number of entries however many locations are sent', async () => {
    const reads = { n: 0 };
    for (let i = 0; i < 600; i++)
      await svc.loadStockPriceMaterials(
        token('user-c'),
        clientOf('T', reads),
        `place ${i}`,
        rows,
      );
    expect((svc.stockPriceMaterials as any).entries.size).toBeLessThanOrEqual(200);
  });
});
