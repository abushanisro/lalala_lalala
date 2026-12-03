/**
 * The holes of the 3D model a thread called out on the drawing is cut in.
 *
 * The drawing says "M10 x 1.5"; the model's analysis lists its tapped holes, each with the thread it was read as ("M10×1.5"). The
 * Manufacturing Process tree shows the drawing's callouts as rows: with the holes found here a row lights them on the model and says how
 * many there are, and a callout the model has no hole for says so (it is in no operation, so nothing is costed for it).
 *
 * Pure: read from the stored analysis alone (feature_graph_v2 occurrences: `tapped`, `spec`). Nothing is guessed from a diameter here;
 * whether a hole is tapped, and with which thread, is the analysis's own reading.
 */

interface OccurrenceLike { tapped?: boolean | null; spec?: string | null }
interface FeatureLike { id: string; occurrences: readonly unknown[] }

export interface ThreadedOccurrenceRef { featureId: string; occurrenceIndex: number }

/** "M10 x 1.5", "m10×1.5", "M10": the thread's size as written at the start of a spec, upper case and without spaces. */
const compact = (text: string): string => text.replace(/\s+/g, '').toUpperCase();

/**
 * True when a hole's thread spec is the callout's size: the same text, or the size followed by its pitch ("M10" in "M10×1.5").
 * "M2" is not "M2.5×0.45" and "M1" is not "M10×1.5": what follows the size must be the pitch separator.
 */
export function specIsThreadSize(spec: string | null | undefined, size: string): boolean {
  const s = compact(spec ?? '');
  const z = compact(size);
  if (!s || !z) return false;
  return s === z || (s.startsWith(z) && /^[×X*]/.test(s.slice(z.length)));
}

/** The model's tapped hole occurrences of a callout's thread size, in the order the analysis lists them. */
export function tappedHolesOfThread(features: readonly FeatureLike[], size: string): ThreadedOccurrenceRef[] {
  const refs: ThreadedOccurrenceRef[] = [];
  for (const feature of features) {
    feature.occurrences.forEach((occurrence, occurrenceIndex) => {
      const o = occurrence as OccurrenceLike;
      if (o.tapped === true && specIsThreadSize(o.spec, size)) refs.push({ featureId: feature.id, occurrenceIndex });
    });
  }
  return refs;
}

/** What a callout's row says of the model: how many tapped holes carry its thread, or that none does. */
export function threadInModelText(holes: number): string {
  if (holes === 0) return 'No tapped hole of this thread in the 3D model: nothing is costed for it';
  return `${holes} tapped hole${holes === 1 ? '' : 's'}`;
}
