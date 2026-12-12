// How the chat lays out what was read off a drawing. Display only: it splits the texts the reading already produced
// (conversation.ts narrative and narrativePoints) into labelled sections and bullets. Nothing is read, worked out or changed here. Pure.

/** The short form: the part on its first line, then its two or three points ("- " lines). */
export interface PointsView { title: string; bullets: string[] }

export function pointsView(points: string): PointsView {
  const lines = points.split("\n").map(line => line.trim()).filter(Boolean);
  const [first = "", ...rest] = lines;
  return { title: first.replace(/^- /, ""), bullets: rest.map(line => line.replace(/^- /, "")) };
}

/** The whole reading, in the sections a person scans it by. A section the reading does not hold is empty. */
export interface ReadingSections {
  /** What the part is and how it is made, as sentences. */
  summary: string[];
  material: string | null;
  size: string | null;
  /** Each tolerance as the drawing writes it. */
  tolerances: string[];
  general: string | null;
  /** Tolerances that could not be read clearly. */
  toCheck: string[];
  /** What the reader was not sure of, one sentence each. */
  unclear: string[];
}

const MARKERS = [" Material on the drawing: ", " It names no material.", " Overall: ", " It gives no overall size.", " Tolerances: ", " Not clear to me: "] as const;

/** Sentences of a text, split where one ends and the next starts with a capital, a digit-led symbol or a bracket. */
export function sentences(text: string): string[] {
  return text.split(/(?<=[.?!;])\s+(?=[A-Z(Ø⌓⊕⌴])/).map(s => s.trim()).filter(Boolean);
}

/** The part of `text` that follows `marker`, up to the next marker; null when the marker is not in it. */
function after(text: string, marker: string): string | null {
  const at = text.indexOf(marker);
  if (at < 0) return null;
  const start = at + marker.length;
  const ends = MARKERS.map(m => text.indexOf(m, start)).filter(i => i >= 0);
  return text.slice(start, ends.length > 0 ? Math.min(...ends) : undefined).trim();
}

const trimStop = (s: string): string => s.trim().replace(/\.$/, "").trim();

export function readingSections(full: string): ReadingSections {
  const text = ` ${full.trim()}`;
  const firstMarker = Math.min(...MARKERS.map(m => text.indexOf(m)).filter(i => i >= 0), text.length);
  const summary = sentences(text.slice(0, firstMarker).trim());

  const material = after(text, " Material on the drawing: ");
  const size = after(text, " Overall: ");

  const stated = after(text, " Tolerances: ") ?? "";
  const checkAt = stated.indexOf(". To check: ");
  const listed = checkAt >= 0 ? stated.slice(0, checkAt) : stated.replace(/\.$/, "");
  const toCheckText = checkAt >= 0 ? stated.slice(checkAt + ". To check: ".length) : "";
  const generalAt = listed.indexOf("; general ");
  const tolerancesText = generalAt >= 0 ? listed.slice(0, generalAt) : listed.startsWith("general ") ? "" : listed;
  const general = generalAt >= 0 ? listed.slice(generalAt + "; general ".length) : listed.startsWith("general ") ? listed.slice("general ".length) : null;

  const unclearText = after(text, " Not clear to me: ");
  return {
    summary,
    material: material ? trimStop(material) : null,
    size: size ? trimStop(size) : null,
    tolerances: tolerancesText.split(", ").map(t => t.trim()).filter(Boolean),
    general: general ? trimStop(general) : null,
    toCheck: toCheckText.split(", ").map(trimStop).filter(Boolean),
    unclear: unclearText ? sentences(unclearText) : [],
  };
}
