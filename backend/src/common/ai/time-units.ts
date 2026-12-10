/**
 * How the AI writes a time, in every chat (the chat beside a part, the Manufacturing Intelligence copilot, the New page's Ask and Plan):
 * user rule 2026-12-08, the same as the pages' own formatDuration (lib/costing/format-cycle.ts). Seconds under a minute, minutes from a
 * minute to under an hour, hours from an hour up. A tool gives a time in seconds or minutes; writing it in another of these units is a
 * change of unit, not a new figure, so it is the one conversion the prompts' "never convert" rules allow.
 */
export const TIME_UNITS_RULE =
  '- Times: write a time under 60 seconds in seconds (45 s, 8.4 s), from 60 seconds to under 60 minutes in minutes (12.5 min), and from 60 minutes up in hours (2.89 h), ' +
  'whatever unit the tool gave it in. Changing a time to that unit is allowed and is not a new figure: keep its value exactly (seconds / 60 = minutes, minutes / 60 = hours), to one decimal for seconds and minutes and two for hours.';

/** A time in that rule's unit, for a figure a tool hands the AI already written: "45 s", "12.5 min", "2.89 h". */
export function timeInWords(seconds: number): string {
  const shown = (value: number, digits: number): string => String(Math.round(value * 10 ** digits) / 10 ** digits);
  if (Math.round(seconds * 10) / 10 < 60) return `${shown(seconds, 1)} s`;
  const min = seconds / 60;
  if (Math.round(min * 10) / 10 < 60) return `${shown(min, 1)} min`;
  return `${shown(seconds / 3600, 2)} h`;
}

const UNIT_SECONDS: Record<string, number> = { second: 1, sec: 1, minute: 60, min: 60, hour: 3600, hr: 3600 };
/** A key that names a time and its unit: `cycleSeconds`, `estimatedSecondsInAll`, `setupTimeMin`, `savedCycleSec`, `seconds`. */
const TIME_KEY = /^(.*?)(Seconds?|Secs?|Minutes?|Mins?|Hours?|Hrs?)(InAll)?$/;
const BARE_TIME_KEY = /^(seconds?|minutes?|hours?)$/;
/** A short unit (Sec, Min, Hr) alone is not enough: `thicknessMin` is a minimum. It names a time only after one of these words. */
const TIME_WORD = /(time|cycle|setup|run|load|handling|idle|labou?r|machine|process|cut|dwell|cure|cool)$/i;
/** A rate is per a time, not a time: `machineRatePerHr`, `costPerMinute`. */
const RATE = /(per|rate)/i;

function timeKey(key: string): { key: string; seconds: number } | null {
  const bare = BARE_TIME_KEY.exec(key);
  if (bare) return { key: 'time', seconds: UNIT_SECONDS[bare[1].replace(/s$/, '')] };
  const named = TIME_KEY.exec(key);
  if (!named?.[1] || !/[a-z]$/i.test(named[1]) || RATE.test(key)) return null;
  const [, before, unitWord, inAll = ''] = named;
  const unit = unitWord.toLowerCase().replace(/s$/, '');
  if (!['second', 'minute', 'hour'].includes(unit) && !TIME_WORD.test(before)) return null;
  return { key: `${before}${inAll}`, seconds: UNIT_SECONDS[unit] };
}

/**
 * A tool result with every time already written by the rule: `{ cycleSeconds: 2058.7 }` becomes `{ cycle: '34.3 min' }`.
 * The prompts' rule alone did not hold: a model handed `54254.1` under a key that says seconds writes "54254.1 seconds".
 * Given a time already written, it writes it as given. A key that would land on one the result already has keeps its own name.
 */
export function timesInWords(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(timesInWords);
  if (!value || typeof value !== 'object' || value instanceof Date) return value;
  const entries = Object.entries(value as Record<string, unknown>);
  const taken = new Set(entries.map(([k]) => k));
  return Object.fromEntries(entries.map(([k, v]) => {
    const time = typeof v === 'number' && Number.isFinite(v) ? timeKey(k) : null;
    if (!time) return [k, timesInWords(v)];
    return [time.key !== k && taken.has(time.key) ? k : time.key, timeInWords((v as number) * time.seconds)];
  }));
}
