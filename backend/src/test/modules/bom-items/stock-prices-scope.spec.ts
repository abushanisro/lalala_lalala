import { MaterialResolutionService } from '../../../modules/bom-items/services/material-resolution.service';

const token = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`;

const clientOf = (name: string, reads: { n: number }, error: object | null = null) =>
  ({
    from: () => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        not: () => chain,
        then: (resolve: (r: unknown) => unknown) => {
          reads.n++;
          return Promise.resolve({
            data: error ? null : [{ raw_material_name: name }],
            error,
          }).then(resolve);
        },
      };
      return chain;
    },
  }) as never;

describe('stock prices of a location', () => {
  const svc = new MaterialResolutionService({} as never) as any;

  it('are kept per caller, never one result for everyone', async () => {
    const reads = { n: 0 };
    const a = await svc.loadStockPrices(token('user-a'), clientOf('A', reads), 'India');
    const b = await svc.loadStockPrices(token('user-b'), clientOf('B', reads), 'India');
    const a2 = await svc.loadStockPrices(
      token('user-a'),
      clientOf('changed', reads),
      'India',
    );
    expect(a[0].raw_material_name).toBe('A');
    expect(b[0].raw_material_name).toBe('B');
    expect(a2[0].raw_material_name).toBe('A');
    expect(reads.n).toBe(2);
  });

  it('hold a bounded number of entries however many location spellings are sent', async () => {
    const reads = { n: 0 };
    for (let i = 0; i < 600; i++)
      await svc.loadStockPrices(token('user-c'), clientOf('T', reads), `place ${i}`);
    expect((svc.stockPrices as any).entries.size).toBeLessThanOrEqual(200);
  });

  it('do not keep a failed read', async () => {
    const reads = { n: 0 };
    expect(
      await svc.loadStockPrices(
        token('user-d'),
        clientOf('x', reads, { message: 'no table' }),
        'India',
      ),
    ).toEqual([]);
    const ok = await svc.loadStockPrices(token('user-d'), clientOf('x', reads), 'India');
    expect(ok).toHaveLength(1);
  });
});
