import type { ReviewablePmiRecord } from '@/lib/api/hooks/usePmiReview';

import { rowState, SHORT_STATE } from './pmi-review-ui';

export interface SelectionPmiLine {
  id: string;
  text: string;
  state: string;
  needsReview: boolean;
}

export interface SelectionPmi {
  lines: SelectionPmiLine[];
  partRecords: number;
}

const trim = (n: number) => String(Number(n.toFixed(4)));
const words = (s: string) => {
  const t = s.replace(/_/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

export function describePmiRecord(r: ReviewablePmiRecord): string {
  if (r.recordType === 'datum') return `Datum ${r.datumLetter ?? '?'}`;
  if (r.recordType === 'gdt') {
    const zone = r.zoneMm != null ? ` ${trim(r.zoneMm)} mm` : '';
    const datums = r.datumRefs?.length ? ` | ${r.datumRefs.join('-')}` : '';
    return `${words(r.characteristic ?? 'geometric tolerance')}${zone}${datums}`;
  }
  const kind = words(r.dimensionType ?? 'dimension');
  if (r.nominalMm == null) return `${kind}: ${r.decodedText ?? 'value not read'}`;
  const l = r.limits;
  if (!l) return `${kind} ${trim(r.nominalMm)} mm (no tolerance read)`;
  const tolerance =
    Math.abs(l.upperMm + l.lowerMm) < 1e-9
      ? `±${trim(l.upperMm)}`
      : `+${trim(l.upperMm)}/−${trim(Math.abs(l.lowerMm))}`;
  return `${kind} ${trim(r.nominalMm)} ${tolerance} mm (${trim(l.minMm)} – ${trim(l.maxMm)})`;
}

const ORDER: Record<ReviewablePmiRecord['recordType'], number> = {
  dimension: 0,
  gdt: 1,
  datum: 2,
};

export function pmiOfFaces(
  records: readonly ReviewablePmiRecord[],
  faceIds: Iterable<number>,
): SelectionPmi {
  const faces = new Set(faceIds);
  const lines = records
    .filter((r) => r.faceIds.some((f) => faces.has(f)))
    .sort((a, b) => ORDER[a.recordType] - ORDER[b.recordType])
    .map((r) => {
      const state = rowState(r);
      return {
        id: r.id,
        text: describePmiRecord(r),
        state: SHORT_STATE[state],
        needsReview: state !== 'verified' && state !== 'approved',
      };
    });
  return { lines, partRecords: records.length };
}

export function noPmiReason(pmi: SelectionPmi): string {
  return pmi.partRecords > 0
    ? `None of the part's ${String(pmi.partRecords)} PMI ${pmi.partRecords === 1 ? 'record names' : 'records name'} these faces.`
    : 'No PMI was read for this part: its model carries none and no drawing callout is linked to it.';
}
