/**
 * A cycle time as text: hours and minutes from an hour up (18 h 09 min), minutes from a minute up, seconds below, and two significant figures under a tenth of a second, so a casting's
 * few-millisecond share of a furnace reads "0.0041 s", not "0.0 s". Nothing resolved reads "0.0 min".
 */
export function formatCycleMin(min: number | null | undefined): string {
  if (min == null || !Number.isFinite(min) || min <= 0) return '0.0 min';
  if (min >= 60) {
    const whole = Math.round(min);
    return `${Math.floor(whole / 60).toString()} h ${String(whole % 60).padStart(2, '0')} min`;
  }
  if (min >= 1) return `${min.toFixed(1)} min`;
  const sec = min * 60;
  if (sec >= 0.1) return `${sec.toFixed(1)} s`;
  return `${sec.toLocaleString('en-US', { maximumSignificantDigits: 2, useGrouping: false })} s`;
}

/**
 * A cycle in seconds for the route table: whole seconds from a second up, two significant figures below (0.2 s, 0.0041 s), never "0 sec".
 * From a minute up it is minutes, and from an hour up hours (formatDuration, user rule 2026-12-08), never "370 sec".
 */
export function formatCycleSec(sec: number): string {
  if (Number.isFinite(sec) && cycleUnitFor(sec) !== 's') return formatDuration(sec);
  if (sec >= 1 || sec <= 0) return `${sec.toFixed(0)} sec`;
  return `${sec.toLocaleString('en-US', { maximumSignificantDigits: 2, useGrouping: false })} sec`;
}

/**
 * A cycle in seconds as process_cost_records.cycle_time holds it: NUMERIC(12,4), the same rounding as the backend's persistableCycleSec
 * (engine-kernel.ts). Two decimals turned a casting's 0.0041 s share of a furnace into 0, which then read as "no cycle time" and costed nothing.
 */
export function storableCycleSec(sec: number): number {
  return Math.round(sec * 10000) / 10000;
}

/** A cycle in seconds with the precision it is stored at: "0.0041 sec", "19.2 sec", never "0.0 sec" for a real time; "6.2 min" or "1.03 h" from a minute up. */
export function formatStoredCycleSec(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0 sec';
  if (cycleUnitFor(sec) !== 's') return formatDuration(sec);
  return `${storableCycleSec(sec).toLocaleString('en-US', { maximumFractionDigits: 4, useGrouping: false })} sec`;
}

/**
 * A time as the chat and the New page say it (user rule 2026-12-08): seconds under a minute ("45 s", "8.4 s"), minutes from a minute
 * to under an hour ("12.5 min"), hours from an hour up ("2.89 h"). The unit is chosen on the value as it is shown, so 59.97 s reads
 * "1 min", never "60 s". The same rule is given to the AI (TIME_UNITS_RULE in the backend).
 */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const shown = (value: number, digits: number) => value.toLocaleString('en-US', { maximumFractionDigits: digits });
  if (Math.round(seconds * 10) / 10 < 60) return `${shown(seconds, 1)} s`;
  const min = seconds / 60;
  if (Math.round(min * 10) / 10 < 60) return `${shown(min, 1)} min`;
  return `${shown(seconds / 3600, 2)} h`;
}

/** The unit a time in seconds is shown in, by the same rule as formatDuration: seconds under a minute, minutes under an hour, else hours. */
export type CycleUnit = 's' | 'min' | 'h';
export const CYCLE_UNIT_SECONDS: Readonly<Record<CycleUnit, number>> = { s: 1, min: 60, h: 3600 };
export function cycleUnitFor(seconds: number): CycleUnit {
  if (!Number.isFinite(seconds) || seconds <= 0 || Math.round(seconds * 10) / 10 < 60) return 's';
  return Math.round((seconds / 60) * 10) / 10 < 60 ? 'min' : 'h';
}

/** A time in seconds as a number typed in `unit`: up to four decimals, no trailing zeros ("6.1667" min for 370 s). */
export function secondsIn(seconds: number, unit: CycleUnit): string {
  return String(Math.round((seconds / CYCLE_UNIT_SECONDS[unit]) * 10000) / 10000);
}
