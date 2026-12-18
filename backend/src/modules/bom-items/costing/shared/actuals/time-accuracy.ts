export const TIME_SOURCES = [
  'time_study',
  'machine_log',
  'operator_report',
  'cam_simulation',
] as const;
export type TimeSource = (typeof TIME_SOURCES)[number];

export interface TimeMeasurement {
  operation: string;
  machineClass: string | null;
  estimatedSec: number;
  actualSec: number;
}

export function deviationPct(estimatedSec: number, actualSec: number): number {
  return ((estimatedSec - actualSec) / actualSec) * 100;
}

export interface TimeAccuracy {
  measurements: number;
  meanDeviationPct: number;
  meanAbsDeviationPct: number;
  within10Pct: number;
  within20Pct: number;
  estimatedSec: number;
  actualSec: number;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

export function accuracyOf(rows: readonly TimeMeasurement[]): TimeAccuracy | null {
  const valid = rows.filter((r) => r.estimatedSec > 0 && r.actualSec > 0);
  if (valid.length === 0) return null;
  const deviations = valid.map((r) => deviationPct(r.estimatedSec, r.actualSec));
  const sum = (values: readonly number[]) =>
    values.reduce((total, value) => total + value, 0);
  return {
    measurements: valid.length,
    meanDeviationPct: round1(sum(deviations) / valid.length),
    meanAbsDeviationPct: round1(sum(deviations.map(Math.abs)) / valid.length),
    within10Pct: deviations.filter((d) => Math.abs(d) <= 10).length,
    within20Pct: deviations.filter((d) => Math.abs(d) <= 20).length,
    estimatedSec: round1(sum(valid.map((r) => r.estimatedSec))),
    actualSec: round1(sum(valid.map((r) => r.actualSec))),
  };
}

export interface TimeAccuracyGroup extends TimeAccuracy {
  key: string;
}

export function accuracyBy(
  rows: readonly TimeMeasurement[],
  keyOf: (row: TimeMeasurement) => string | null,
): TimeAccuracyGroup[] {
  const groups = new Map<string, TimeMeasurement[]>();
  for (const row of rows) {
    const key = keyOf(row);
    if (key === null || key === '') continue;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.entries()]
    .flatMap(([key, of]) => {
      const accuracy = accuracyOf(of);
      return accuracy ? [{ key, ...accuracy }] : [];
    })
    .sort((a, b) => b.measurements - a.measurements || a.key.localeCompare(b.key));
}

export interface TimeAccuracyStudy {
  overall: TimeAccuracy | null;
  byMachineClass: TimeAccuracyGroup[];
  byOperation: TimeAccuracyGroup[];
}

export function accuracyStudy(rows: readonly TimeMeasurement[]): TimeAccuracyStudy {
  return {
    overall: accuracyOf(rows),
    byMachineClass: accuracyBy(rows, (row) => row.machineClass),
    byOperation: accuracyBy(rows, (row) => row.operation),
  };
}

export interface AppliedLine {
  operation: string;
  machineClass: string | null;
  machineName: string | null;
  cycleSec: number;
  location: string | null;
  batchSize: number | null;
}

export function appliedLineOf(
  lines: readonly AppliedLine[],
  operation: string,
  machineClass: string | null,
): AppliedLine | null {
  const wanted = operation.trim().toLowerCase();
  const of = lines.filter(
    (line) =>
      line.operation.trim().toLowerCase() === wanted &&
      (machineClass === null || line.machineClass === machineClass) &&
      line.cycleSec > 0,
  );
  const first = of.at(0);
  if (!first) return null;
  if (new Set(of.map((line) => line.machineClass)).size > 1) return null;
  return { ...first, cycleSec: of.reduce((total, line) => total + line.cycleSec, 0) };
}
