export const NOTE_LEAD_MAX = 140;

const ABBREVIATION = /\b(?:e\.g|i\.e|etc|vs|approx|incl|no|min|max)$/i;

function firstSentence(t: string): string {
  for (const m of t.matchAll(/[.!?](?=\s+["(]?[A-Z])/g)) {
    if (!ABBREVIATION.test(t.slice(0, m.index))) return t.slice(0, m.index + 1);
  }
  return t;
}

export function splitNote(
  text: string,
  max = NOTE_LEAD_MAX,
): { lead: string; rest: string | null } {
  const t = text.trim();
  const sentence = firstSentence(t);
  if (sentence.length <= max) {
    const rest = t.slice(sentence.length).trim();
    return { lead: sentence, rest: rest || null };
  }
  const cut = sentence.lastIndexOf(' ', max);
  const at = cut > max / 2 ? cut : max;
  return {
    lead: `${sentence.slice(0, at).replace(/[,;:\s]+$/, '')}…`,
    rest: t.slice(at).trim(),
  };
}
