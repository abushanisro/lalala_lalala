import { invalidateMachinePools } from '../../../../modules/bom-items/costing/shared/capability/machine-selection/pool-cache';
import { RateResolutionService } from '../../../../modules/bom-items/services/rate-resolution.service';

const RUPEES_PER_DOLLAR = 93.93;

const machine = (over: Record<string, unknown>) => ({
  commodity_code: null,
  process_group: 'Machining',
  total_machine_hour_rate: 3,
  currency: 'USD',
  operators: 1,
  setup_time_hr: null,
  ...over,
});

const cmm = machine({
  id: 'cmm',
  machine_name: 'Axiom Too 900',
  machine_class: 'cmm',
  usd_lhr_total: 0.9981,
});
const inspection = machine({
  id: 'inspection',
  machine_name: 'Default',
  machine_class: 'machining_inspection',
  total_machine_hour_rate: 0.16,
  usd_lhr_total: 1.1261,
});

const serviceOver = (rows: Record<string, unknown>[]) => {
  const page = (kindRows: unknown[]) => ({
    order: () => ({
      range: (from: number) =>
        Promise.resolve({ data: from === 0 ? kindRows : [], error: null }),
    }),
  });
  const client = {
    from: () => ({
      select: () => ({
        eq: () => ({ not: () => page([]), is: () => page(rows) }),
      }),
    }),
  };
  const noPolicy = { getMachineSelectionVariables: () => Promise.resolve([]) };
  return new RateResolutionService(
    { getClient: () => client } as never,
    null as never,
    noPolicy as never,
    noPolicy as never,
  );
};

const rates = {
  convertStrict: (from: string, to: string) =>
    from === 'USD' && to === 'INR' ? RUPEES_PER_DOLLAR : 1,
} as never;

describe("the QA inspector's hourly rate of a sheet-metal part", () => {
  beforeEach(() => {
    invalidateMachinePools();
  });

  it('is the labour of the Inspection machine (wage grade 4), not of the CMM operator (wage grade 2)', async () => {
    const resolved = await serviceOver([cmm, inspection]).resolveMHRRates(
      'token',
      'India',
      undefined,
      rates,
    );
    expect(resolved.inspection.machineName).toBe('Axiom Too 900');
    expect(resolved.qaInspectorRate).toBeCloseTo(1.1261 * RUPEES_PER_DOLLAR, 6);
  });

  it('is no rate when the location has no Inspection machine, so the quote says inspection labour is missing', async () => {
    const resolved = await serviceOver([cmm]).resolveMHRRates(
      'token',
      'USA',
      undefined,
      rates,
    );
    expect(resolved.qaInspectorRate).toBeNull();
  });
});
