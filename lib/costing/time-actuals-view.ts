export const TIME_SOURCES = [
  'time_study',
  'machine_log',
  'operator_report',
  'cam_simulation',
] as const;
export type TimeSource = (typeof TIME_SOURCES)[number];

export const TIME_SOURCE_LABELS: Record<TimeSource, string> = {
  time_study: 'Time study',
  machine_log: "Machine's own log",
  operator_report: "Operator's report",
  cam_simulation: 'CAM simulation',
};

export interface MeasuredTime {
  id: string;
  operation: string;
  machineClass: string | null;
  machineName: string | null;
  estimatedSec: number;
  actualSec: number;
  deviationPct: number;
  source: TimeSource;
  partsMeasured: number | null;
  measuredOn: string;
  shopMachine: string | null;
  note: string | null;
  location: string | null;
  batchSize: number | null;
  createdAt: string;
}

export interface LineTimes {
  operation: string;
  machineClass: string | null;
  machineName: string | null;
  estimatedSec: number;
  measured: MeasuredTime | null;
  deviationPct: number | null;
  measurements: number;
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

export interface TimeAccuracyGroup extends TimeAccuracy {
  key: string;
}

export interface ItemTimeActuals {
  lines: LineTimes[];
  measurements: MeasuredTime[];
  accuracy: TimeAccuracy | null;
}

export interface TimeAccuracyReport {
  overall: TimeAccuracy | null;
  byMachineClass: TimeAccuracyGroup[];
  byOperation: TimeAccuracyGroup[];
  parts: number;
}

export interface RecordTimeActual {
  operation: string;
  machineClass?: string;
  actualCycleSec: number;
  source: TimeSource;
  measuredOn: string;
  partsMeasured?: number;
  shopMachine?: string;
  note?: string;
}

const trim = (value: number, digits: number) =>
  String(Math.round(value * 10 ** digits) / 10 ** digits);

export function fmtCycle(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'Not set';
  if (seconds < 120) return `${trim(seconds, 1)} s`;
  const whole = Math.round(seconds);
  const minutes = Math.floor(whole / 60),
    rest = whole % 60;
  return rest === 0
    ? `${String(minutes)} min`
    : `${String(minutes)} min ${String(rest)} s`;
}

export interface DeviationLabel {
  text: string;
  meaning: string;
  band: 'close' | 'near' | 'far';
}

export function deviationLabel(pct: number | null | undefined): DeviationLabel | null {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return null;
  const rounded = Math.round(pct * 10) / 10;
  const size = Math.abs(rounded);
  return {
    text: rounded === 0 ? '0%' : `${rounded > 0 ? '+' : '-'}${trim(size, 1)}%`,
    meaning:
      rounded === 0
        ? 'The estimate equals the measured time'
        : rounded > 0
          ? 'The estimate is longer than the measured time'
          : 'The part took longer than estimated',
    band: size <= 10 ? 'close' : size <= 20 ? 'near' : 'far',
  };
}

export function accuracySentence(
  accuracy: TimeAccuracy | null | undefined,
  parts?: number,
): string | null {
  if (!accuracy || accuracy.measurements === 0) return null;
  const n = accuracy.measurements;
  const lean =
    Math.abs(accuracy.meanDeviationPct) < 0.05
      ? 'the estimates lean neither way'
      : `the estimates run ${trim(Math.abs(accuracy.meanDeviationPct), 1)}% ${accuracy.meanDeviationPct > 0 ? 'long' : 'short'} on average`;
  const over =
    parts !== undefined && parts > 0
      ? ` on ${String(parts)} part${parts === 1 ? '' : 's'}`
      : '';
  return `${String(n)} measurement${n === 1 ? '' : 's'}${over}: ${lean}, a single estimate is ${trim(accuracy.meanAbsDeviationPct, 1)}% off on average, and ${String(accuracy.within20Pct)} of ${String(n)} ${accuracy.within20Pct === 1 && n === 1 ? 'is' : 'are'} within 20%.`;
}

export const machineClassLabel = (key: string) => key.replace(/_/g, ' ');

export type TimeUnit = 's' | 'min';

export function readMeasuredTime(
  text: string,
  unit: TimeUnit,
): { seconds: number } | { error: string } {
  const value = Number(text.trim().replace(',', '.'));
  if (text.trim() === '' || !Number.isFinite(value))
    return { error: 'Enter the measured time as a number.' };
  if (value <= 0) return { error: 'The measured time must be above zero.' };
  const seconds = Math.round((unit === 'min' ? value * 60 : value) * 10_000) / 10_000;
  if (seconds > 604_800)
    return { error: 'That is more than a week for one part: check the unit.' };
  return { seconds };
}

export function todayIso(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
