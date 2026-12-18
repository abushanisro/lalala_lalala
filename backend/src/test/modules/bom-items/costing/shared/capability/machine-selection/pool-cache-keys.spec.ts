import {
  getCachedMachinePool,
  invalidateMachinePools,
  setCachedMachinePool,
} from '../../../../../../../modules/bom-items/costing/shared/capability/machine-selection/pool-cache';

const machine = (id: string) => ({ machineId: id }) as never;

describe('machine pool cache keys', () => {
  beforeEach(() => invalidateMachinePools());

  it('keeps a pool under the location exactly as it was read, so "usa " cannot fill the place "USA" reads from', () => {
    setCachedMachinePool('usa ', [machine('a')]);
    expect(getCachedMachinePool('USA')).toBeNull();
    expect(getCachedMachinePool('usa ')).toHaveLength(1);
  });

  it('does not keep an empty pool (an unknown location reads none)', () => {
    setCachedMachinePool('Nowhere', []);
    expect(getCachedMachinePool('Nowhere')).toBeNull();
  });

  it('holds at most 32 pools', () => {
    for (let i = 0; i < 100; i++) setCachedMachinePool(`loc-${i}`, [machine(String(i))]);
    const kept = Array.from({ length: 100 }, (_, i) =>
      getCachedMachinePool(`loc-${i}`),
    ).filter(Boolean);
    expect(kept.length).toBeLessThanOrEqual(32);
    expect(getCachedMachinePool('loc-99')).not.toBeNull();
  });
});
