const SYMBOLS: readonly (readonly [RegExp, string])[] = [
  [/⌴\s*/g, 'counterbore '],
  [/⌵\s*/g, 'countersink '],
  [/↧\s*/g, 'depth '],
  [/⌖\s*/g, 'position '],
  [/⌓\s*/g, 'profile '],
  [/⏥\s*/g, 'flatness '],
  [/⊥\s*/g, 'perpendicularity '],
  [/∥\s*|\/\/\s*/g, 'parallelism '],
  [/\s*Ⓜ/g, ' at maximum material'],
  [/\s*Ⓛ/g, ' at least material'],
  [/\s*Ⓣ/g, ' tangent plane'],
];

const READER_WORDS: readonly (readonly [RegExp, string])[] = [
  [/\btightestToleranceMm\b/g, 'The tightest tolerance'],
  [/\s*\(null\)/g, ''],
  [/\b(is|are) (left|set to|given as) (null|0)\b/g, '$1 left out'],
  [/\b(left|set to|given as) (null|0)\b/g, 'left out'],
  [/\bis null\b/g, 'is not given'],
];

export function plainNote(note: string): string {
  let text = note;
  for (const [from, to] of [...READER_WORDS, ...SYMBOLS]) text = text.replace(from, to);
  return text.replace(/\s{2,}/g, ' ').trim();
}

const MISSING =
  /\b(not (given|stated|listed|shown|dimensioned|usable|clear|on any)|no ([a-z-]+ ){0,3}(is |are )?(given|stated|shown)|no (depth|length|hole diameter|size|material)|unknown|unclear|garbled|left out|not given|could not|cannot)\b/i;

export function noteGroups(notes: readonly string[]): {
  missing: string[];
  assumed: string[];
} {
  const plain = notes.map(plainNote);
  return {
    missing: plain.filter((note) => MISSING.test(note)),
    assumed: plain.filter((note) => !MISSING.test(note)),
  };
}
