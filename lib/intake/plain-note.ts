// A note the drawing's reader wrote, made readable where it is shown: the reader's own words for an empty value and the symbols of a
// drawing callout are put in plain words. Display only: the note kept with the part is not changed.

/** The symbols a drawing callout uses (ASME Y14.5), in words. Ø is left: it is read as it is. */
const SYMBOLS: readonly (readonly [RegExp, string])[] = [
  [/⌴\s*/g, "counterbore "], [/⌵\s*/g, "countersink "], [/↧\s*/g, "depth "], [/⌖\s*/g, "position "], [/⌓\s*/g, "profile "], [/⏥\s*/g, "flatness "],
  [/⊥\s*/g, "perpendicularity "], [/∥\s*|\/\/\s*/g, "parallelism "], [/\s*Ⓜ/g, " at maximum material"], [/\s*Ⓛ/g, " at least material"], [/\s*Ⓣ/g, " tangent plane"],
];

/** How the reader names a value it left empty, and the names of its own fields, in the words a person would use. */
const READER_WORDS: readonly (readonly [RegExp, string])[] = [
  [/\btightestToleranceMm\b/g, "The tightest tolerance"],
  [/\s*\(null\)/g, ""],
  [/\b(is|are) (left|set to|given as) (null|0)\b/g, "$1 left out"],
  [/\b(left|set to|given as) (null|0)\b/g, "left out"],
  [/\bis null\b/g, "is not given"],
];

/** A reader's note in plain words. */
export function plainNote(note: string): string {
  let text = note;
  for (const [from, to] of [...READER_WORDS, ...SYMBOLS]) text = text.replace(from, to);
  return text.replace(/\s{2,}/g, " ").trim();
}

/** What a note says the drawing lacks: a size not given, a face not known, a callout that could not be used. */
const MISSING = /\b(not (given|stated|listed|shown|dimensioned|usable|clear|on any)|no ([a-z-]+ ){0,3}(is |are )?(given|stated|shown)|no (depth|length|hole diameter|size|material)|unknown|unclear|garbled|left out|not given|could not|cannot)\b/i;

/**
 * The reader's notes in two lists: what the drawing does not give (a person has to supply or confirm it), and how the reader took
 * what it does give (an assumption to glance over). Each note is in one list, in the order it was written.
 */
export function noteGroups(notes: readonly string[]): { missing: string[]; assumed: string[] } {
  const plain = notes.map(plainNote);
  return { missing: plain.filter(note => MISSING.test(note)), assumed: plain.filter(note => !MISSING.test(note)) };
}
