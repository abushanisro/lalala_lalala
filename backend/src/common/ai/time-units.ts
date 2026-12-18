export const TIME_UNITS_RULE =
  '- Times: write a time under 60 seconds in seconds (45 s, 8.4 s), from 60 seconds to under 60 minutes in minutes (12.5 min), and from 60 minutes up in hours (2.89 h), ' +
  'whatever unit the tool gave it in. Changing a time to that unit is allowed and is not a new figure: keep its value exactly (seconds / 60 = minutes, minutes / 60 = hours), to one decimal for seconds and minutes and two for hours.';

export function timeInWords(seconds: number): string {
  const shown = (value: number, digits: number): string =>
    String(Math.round(value * 10 ** digits) / 10 ** digits);
  if (Math.round(seconds * 10) / 10 < 60) return `${shown(seconds, 1)} s`;
  const min = seconds / 60;
  if (Math.round(min * 10) / 10 < 60) return `${shown(min, 1)} min`;
  return `${shown(seconds / 3600, 2)} h`;
}

const UNIT_SECONDS: Record<string, number> = {
  second: 1,
  sec: 1,
  minute: 60,
  min: 60,
  hour: 3600,
  hr: 3600,
};
const TIME_KEY = /^(.*?)(Seconds?|Secs?|Minutes?|Mins?|Hours?|Hrs?)(InAll)?$/;
const BARE_TIME_KEY = /^(seconds?|minutes?|hours?)$/;
const TIME_WORD =
  /(time|cycle|setup|run|load|handling|idle|labou?r|machine|process|cut|dwell|cure|cool)$/i;
const RATE = /(per|rate)/i;

function timeKey(key: string): { key: string; seconds: number } | null {
  const bare = BARE_TIME_KEY.exec(key);
  if (bare) return { key: 'time', seconds: UNIT_SECONDS[bare[1].replace(/s$/, '')] };
  const named = TIME_KEY.exec(key);
  if (!named?.[1] || !/[a-z]$/i.test(named[1]) || RATE.test(key)) return null;
  const [, before, unitWord, inAll = ''] = named;
  const unit = unitWord.toLowerCase().replace(/s$/, '');
  if (!['second', 'minute', 'hour'].includes(unit) && !TIME_WORD.test(before))
    return null;
  return { key: `${before}${inAll}`, seconds: UNIT_SECONDS[unit] };
}

export function timesInWords(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(timesInWords);
  if (!value || typeof value !== 'object' || value instanceof Date) return value;
  const entries = Object.entries(value as Record<string, unknown>);
  const taken = new Set(entries.map(([k]) => k));
  return Object.fromEntries(
    entries.map(([k, v]) => {
      const time = typeof v === 'number' && Number.isFinite(v) ? timeKey(k) : null;
      if (!time) return [k, timesInWords(v)];
      return [
        time.key !== k && taken.has(time.key) ? k : time.key,
        timeInWords((v as number) * time.seconds),
      ];
    }),
  );
}
