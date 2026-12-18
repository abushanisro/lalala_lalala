interface OccurrenceLike {
  tapped?: boolean | null;
  spec?: string | null;
}
interface FeatureLike {
  id: string;
  occurrences: readonly unknown[];
}

export interface ThreadedOccurrenceRef {
  featureId: string;
  occurrenceIndex: number;
}

const compact = (text: string): string => text.replace(/\s+/g, '').toUpperCase();

export function specIsThreadSize(spec: string | null | undefined, size: string): boolean {
  const s = compact(spec ?? '');
  const z = compact(size);
  if (!s || !z) return false;
  return s === z || (s.startsWith(z) && /^[×X*]/.test(s.slice(z.length)));
}

export function tappedHolesOfThread(
  features: readonly FeatureLike[],
  size: string,
): ThreadedOccurrenceRef[] {
  const refs: ThreadedOccurrenceRef[] = [];
  for (const feature of features) {
    feature.occurrences.forEach((occurrence, occurrenceIndex) => {
      const o = occurrence as OccurrenceLike;
      if (o.tapped === true && specIsThreadSize(o.spec, size))
        refs.push({ featureId: feature.id, occurrenceIndex });
    });
  }
  return refs;
}

export function threadInModelText(holes: number): string {
  if (holes === 0)
    return 'No tapped hole of this thread in the 3D model: nothing is costed for it';
  return `${holes} tapped hole${holes === 1 ? '' : 's'}`;
}
