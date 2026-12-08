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
