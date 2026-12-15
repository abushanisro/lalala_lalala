/**
 * Limits on the text read from a drawing PDF before it is matched against dimension patterns. A dimension callout is a few characters;
 * some of the patterns split a run of digits in more than one way, so an unlimited run of digits would make a match take very long.
 */
export const MAX_DIMENSION_TEXT_CHARS = 64;
/** Most text items read near one balloon. */
export const MAX_ITEMS_PER_BALLOON = 20;

/** The text of one item as it is matched: trimmed, and cut to the limit. */
export function boundDimensionText(text: string): string {
  return text.trim().slice(0, MAX_DIMENSION_TEXT_CHARS);
}
