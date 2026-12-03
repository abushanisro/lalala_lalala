// Estimated cycle times against measured ones. Pure.
//
// A measurement is one measured cycle time of one operation of one part, with the estimate it was compared with when it was recorded
// (process_time_actuals, migration 1203). From those rows, and nothing else, this says how far each estimate is from its measurement
// and how close the estimates are over many: by machine class, by operation, and in all. No figure here is a target or a promise: it
// is what the recorded measurements show.

/** How a time was measured. */
export const TIME_SOURCES = ['time_study', 'machine_log', 'operator_report', 'cam_simulation'] as const;
export type TimeSource = (typeof TIME_SOURCES)[number];

/** One measured cycle time with the estimate it is compared with, in seconds for one part. */
export interface TimeMeasurement {
  operation: string;
  machineClass: string | null;
  estimatedSec: number;
  actualSec: number;
}

/**
 * How far an estimate is from its measurement, as a percentage of the measured time: (estimate - measured) / measured x 100.
 * Positive: the estimate is longer than the part really took. Negative: the part took longer than estimated.
 */
export function deviationPct(estimatedSec: number, actualSec: number): number {
  return ((estimatedSec - actualSec) / actualSec) * 100;
}

/** The accuracy of the estimates over a set of measurements. */
export interface TimeAccuracy {
  measurements: number;
  /** The mean of the deviations with their signs: above zero, the estimates run long on the whole; below, short. */
  meanDeviationPct: number;
  /** The mean size of a deviation, whatever its sign: how far a single estimate is from its measurement, typically. */
  meanAbsDeviationPct: number;
  /** How many estimates are within 10% and within 20% of their measurement. */
  within10Pct: number;
  within20Pct: number;
  /** The estimated and the measured time added over the set, in seconds. */
  estimatedSec: number;
  actualSec: number;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

/** The accuracy over `rows`; null with none (nothing is said of estimates nobody has measured). */
export function accuracyOf(rows: readonly TimeMeasurement[]): TimeAccuracy | null {
  const valid = rows.filter((r) => r.estimatedSec > 0 && r.actualSec > 0);
  if (valid.length === 0) return null;
  const deviations = valid.map((r) => deviationPct(r.estimatedSec, r.actualSec));
  const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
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

export interface TimeAccuracyGroup extends TimeAccuracy { key: string }

/** The accuracy of each group of `rows` (by machine class, by operation), the group with the most measurements first. */
export function accuracyBy(rows: readonly TimeMeasurement[], keyOf: (row: TimeMeasurement) => string | null): TimeAccuracyGroup[] {
  const groups = new Map<string, TimeMeasurement[]>();
  for (const row of rows) {
    const key = keyOf(row);
    if (key === null || key === '') continue;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.entries()]
    .flatMap(([key, of]) => { const accuracy = accuracyOf(of); return accuracy ? [{ key, ...accuracy }] : []; })
    .sort((a, b) => b.measurements - a.measurements || a.key.localeCompare(b.key));
}

/** The study of an organization's measurements: in all, by machine class and by operation. */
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

/** One applied cost line of a part as a measurement is recorded against it: its name, its machine, its estimated seconds. */
export interface AppliedLine { operation: string; machineClass: string | null; machineName: string | null; cycleSec: number; location: string | null; batchSize: number | null }

/**
 * The applied line a measurement belongs to: the part's line of that operation, on that machine class when one is named. An
 * operation applied as several rows on one machine (one per feature) is one line, its times added. Null when the part has no such
 * line with a time: a measurement is compared with an estimate, and there is none.
 */
export function appliedLineOf(lines: readonly AppliedLine[], operation: string, machineClass: string | null): AppliedLine | null {
  const wanted = operation.trim().toLowerCase();
  const of = lines.filter((line) => line.operation.trim().toLowerCase() === wanted && (machineClass === null || line.machineClass === machineClass) && line.cycleSec > 0);
  const first = of.at(0);
  if (!first) return null;
  // The same operation on two machines (a route made on two mills) is two lines: the machine must be named to tell them apart.
  if (new Set(of.map((line) => line.machineClass)).size > 1) return null;
  return { ...first, cycleSec: of.reduce((total, line) => total + line.cycleSec, 0) };
}
