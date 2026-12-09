// The PMI (dimensions with their limits, geometric tolerances, datums) the part's model or drawing states on the faces that are
// selected, as text: shown with the selection's measurements on the viewer's card and in the Selected tab. Pure. It reads the records
// the PMI review already loads (GET /bom-items/:id/pmi-records); a record belongs to a selection when it names one of its faces.
import type { ReviewablePmiRecord } from '@/lib/api/hooks/usePmiReview';

import { rowState, SHORT_STATE } from './pmi-review-ui';

export interface SelectionPmiLine {
  id: string;
  /** "Diameter 15.2 +0.1/−0.05 mm (15.15 – 15.3)", "Position 0.15 | A-B-C", "Datum A". */
  text: string;
  /** "native", "review", "approved", "conflict"…: how far the value can be trusted (pmi-review-ui SHORT_STATE). */
  state: string;
  /** Not a native value and not approved by an engineer: shown, never to be taken as authoritative. */
  needsReview: boolean;
}

export interface SelectionPmi {
  lines: SelectionPmiLine[];
  /** How many PMI records the part has in all: tells "none on these faces" from "the part has none". */
  partRecords: number;
}

const trim = (n: number) => String(Number(n.toFixed(4)));
const words = (s: string) => {
  const t = s.replace(/_/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** What one record states, in words. */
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
  const tolerance = Math.abs(l.upperMm + l.lowerMm) < 1e-9 ? `±${trim(l.upperMm)}` : `+${trim(l.upperMm)}/−${trim(Math.abs(l.lowerMm))}`;
  return `${kind} ${trim(r.nominalMm)} ${tolerance} mm (${trim(l.minMm)} – ${trim(l.maxMm)})`;
}

const ORDER: Record<ReviewablePmiRecord['recordType'], number> = { dimension: 0, gdt: 1, datum: 2 };

/** The records that name any of the given faces: dimensions first, then geometric tolerances, then datums. */
export function pmiOfFaces(records: readonly ReviewablePmiRecord[], faceIds: Iterable<number>): SelectionPmi {
  const faces = new Set(faceIds);
  const lines = records
    .filter((r) => r.faceIds.some((f) => faces.has(f)))
    .sort((a, b) => ORDER[a.recordType] - ORDER[b.recordType])
    .map((r) => {
      const state = rowState(r);
      return { id: r.id, text: describePmiRecord(r), state: SHORT_STATE[state], needsReview: state !== 'verified' && state !== 'approved' };
    });
  return { lines, partRecords: records.length };
}

/** The one sentence shown when no record names the selected faces: never a blank where the PMI would be. */
export function noPmiReason(pmi: SelectionPmi): string {
  return pmi.partRecords > 0
    ? `None of the part's ${String(pmi.partRecords)} PMI ${pmi.partRecords === 1 ? 'record names' : 'records name'} these faces.`
    : 'No PMI was read for this part: its model carries none and no drawing callout is linked to it.';
}
