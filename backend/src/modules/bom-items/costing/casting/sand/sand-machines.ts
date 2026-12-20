import type { FinishingMachine } from '../casting-finishing';

export type RateSource = 'stored' | 'engine';

export interface SandMachine {
  id: string;
  name: string;
  machineClass: string;
  machineRatePerHr: number | null;
  rateSource: RateSource;
  assumedDefaults: string[];
  labourRatePerHr: number | null;
  operators: number | null;
  setupTimeHr: number | null;
  preferred: boolean;
  virtual: boolean;
  generic?: boolean;
  powerKw: number | null;
  specs: Readonly<Record<string, unknown>>;
  location: string | null;
}

const num = (v: unknown): number | null =>
  v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
const specFlag = (v: unknown): boolean =>
  v === true ||
  v === 1 ||
  ['true', '1'].includes(
    String(v ?? '')
      .trim()
      .toLowerCase(),
  );

export function sandMachineFromRow(
  row: Record<string, any>,
  engineRate: (
    row: Record<string, any>,
  ) => { ratePerHr: number; assumedDefaults: string[] } | null,
  typedColumns: readonly string[] = [],
): SandMachine {
  const stored = num(row.mhr_usd_per_hour);
  const engine = stored != null && stored > 0 ? null : engineRate(row);
  const derived = engine?.ratePerHr ?? null;
  const typed = Object.fromEntries(
    typedColumns.flatMap((c) => (num(row[c]) == null ? [] : [[c, num(row[c])]])),
  );
  const specs = { ...((row.specs ?? {}) as Record<string, unknown>), ...typed };
  const virtual = specFlag(specs['is_virtual_machine']);
  return {
    id: String(row.id),
    name: String(row.machine_name),
    machineClass: String(row.machine_class),
    machineRatePerHr:
      stored != null && stored > 0
        ? stored
        : derived != null && derived > 0
          ? derived
          : null,
    rateSource: stored != null && stored > 0 ? 'stored' : 'engine',
    assumedDefaults: engine?.assumedDefaults ?? [],
    labourRatePerHr: num(row.usd_labor_rate_per_hr),
    operators: num(row.operators),
    setupTimeHr: num(row.setup_time_hr),
    preferred: specFlag(specs['is_preferred']),
    virtual,
    generic:
      virtual ||
      String(row.manufacturer_country ?? '')
        .trim()
        .toLowerCase() === 'virtual',
    powerKw: num(row.machine_power_kw),
    specs,
    location: row.location == null ? null : String(row.location),
  };
}

export const asFinishingMachine = (m: SandMachine): FinishingMachine => ({
  id: m.id,
  name: m.name,
  machineRatePerHr: m.machineRatePerHr,
  labourRatePerHr: m.labourRatePerHr,
  operators: m.operators,
  setupTimeHr: m.setupTimeHr,
  specs: { ...m.specs },
});

export function machineText(m: SandMachine, key: string): string | null {
  const v = m.specs[key];
  return v == null || String(v).trim() === '' ? null : String(v).trim().toLowerCase();
}

export function machineValue(m: SandMachine, key: string): number | null {
  return key === 'machine_power_kw' ? m.powerKw : num(m.specs[key]);
}
