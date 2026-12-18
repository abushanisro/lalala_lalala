export const PROMPT_LEAD = 'Say what this is, for example: ';

export const PROMPT_EXAMPLES: readonly string[] = [
  'brackets for the pump frame',
  'a gearbox housing, rev B',
  'sheet metal cabinet covers',
  'conveyor drive shafts',
  'cooling line flanges',
];

export const STILL_PLACEHOLDER = `${PROMPT_LEAD}${PROMPT_EXAMPLES[0] ?? ''}`;

export const TYPING = { tickMs: 55, hold: 36, gap: 8, deletedPerTick: 2 } as const;

const CARET = '_';

export function placeholderAt(
  tick: number,
  examples: readonly string[] = PROMPT_EXAMPLES,
  lead: string = PROMPT_LEAD,
): string {
  const ticksOf = (example: string) =>
    example.length +
    TYPING.hold +
    Math.ceil(example.length / TYPING.deletedPerTick) +
    TYPING.gap;
  const cycle = examples.reduce((sum, example) => sum + ticksOf(example), 0);
  if (cycle === 0) return lead;
  let t = ((Math.floor(tick) % cycle) + cycle) % cycle;
  for (const example of examples) {
    const ticks = ticksOf(example);
    if (t >= ticks) {
      t -= ticks;
      continue;
    }
    if (t < example.length) return `${lead}${example.slice(0, t + 1)}${CARET}`;
    if (t < example.length + TYPING.hold) return `${lead}${example}`;
    const taken = (t - example.length - TYPING.hold + 1) * TYPING.deletedPerTick;
    return taken < example.length
      ? `${lead}${example.slice(0, example.length - taken)}${CARET}`
      : lead;
  }
  return lead;
}

export const FIRST_HELD_TICK = (PROMPT_EXAMPLES[0] ?? '').length;
