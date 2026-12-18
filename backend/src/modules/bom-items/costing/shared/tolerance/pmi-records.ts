import type { FeatureInstance } from './feature-tolerances';

export type PmiValidationStatus =
  'verified' | 'decoded_cross_checked' | 'decoded_unverified' | 'conflict' | 'unresolved';

export interface PmiLimits {
  lowerMm: number;
  upperMm: number;
  minMm: number;
  maxMm: number;
}

export type PmiReviewState =
  | 'verified'
  | 'awaiting_review'
  | 'approved'
  | 'rejected'
  | 'stale'
  | 'conflict'
  | 'unresolved';
export type PmiReviewScope = 'record' | 'datum_refs';
export const PMI_REVIEW_BASES = [
  'engineering_drawing',
  'cad_model_pmi',
  'customer_specification',
  'other',
] as const;
export type PmiReviewBasis = (typeof PMI_REVIEW_BASES)[number];

export interface PmiReviewRow {
  recordKey: string;
  scope: PmiReviewScope;
  decision: 'approved' | 'rejected';
  recordFingerprint: string;
  fileSha256: string;
  reviewerId: string;
  reviewerEmail: string | null;
  reviewedAt: string;
  approvedValues: Record<string, unknown>;
  decodedStatus: string;
  basis: PmiReviewBasis | string;
  notes: string | null;
  supersededAt: string | null;
}

export function pmiReviewRowOf(r: any): PmiReviewRow {
  return {
    recordKey: r.record_key,
    scope: r.scope,
    decision: r.decision,
    recordFingerprint: r.record_fingerprint,
    fileSha256: r.file_sha256,
    reviewerId: r.reviewer_id,
    reviewerEmail: r.reviewer_email ?? null,
    reviewedAt: r.reviewed_at,
    approvedValues: r.approved_values ?? {},
    decodedStatus: r.decoded_status,
    basis: r.basis,
    notes: r.notes ?? null,
    supersededAt: r.superseded_at ?? null,
  };
}

export function canReviewPmi(role: string | null | undefined): boolean {
  return role === 'owner';
}

export interface PmiRecord {
  id: string;
  annotationRef: string;
  recordType: 'dimension' | 'gdt' | 'datum';
  dimensionType: string | null;
  characteristic: string | null;
  nominalMm: number | null;
  limits: PmiLimits | null;
  basic: boolean;
  zoneMm: number | null;
  modifiers: string[];
  datumRefs: string[] | null;
  datumRefsSource: string | null;
  datumLetter: string | null;
  source: 'native_pmi' | 'decoded_graphics' | 'callout_label';
  status: PmiValidationStatus;
  automationReady: boolean;
  automationBasis: 'native_pmi' | 'engineer_approved' | null;
  requiresReview: boolean;
  fingerprint: string | null;
  datumRefsFingerprint: string | null;
  reviewState: PmiReviewState;
  review: PmiReviewRow | null;
  datumRefsReviewState: PmiReviewState | null;
  datumRefsReview: PmiReviewRow | null;
  datumRefsAutomationReady: boolean;
  checks: string[];
  reasons: string[];
  cadFeature: string | null;
  unit: string;
  decodedText: string | null;
  glyphMatch: {
    minIou: number | null;
    minMargin: number | null;
    ignoredGlyphs: number;
    ambiguousOrientation: boolean;
  } | null;
  faceIds: number[];
  association: string;
}

const STATUSES: ReadonlySet<string> = new Set([
  'verified',
  'decoded_cross_checked',
  'decoded_unverified',
  'conflict',
  'unresolved',
]);
const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

function limits(raw: any): PmiLimits | null {
  const [lower, upper, min, max] = [
    num(raw?.lower_mm),
    num(raw?.upper_mm),
    num(raw?.min_mm),
    num(raw?.max_mm),
  ];
  return lower != null && upper != null && min != null && max != null && min <= max
    ? { lowerMm: lower, upperMm: upper, minMm: min, maxMm: max }
    : null;
}

const DECODED = new Set(['decoded_cross_checked', 'decoded_unverified']);

function stateOf(
  status: PmiValidationStatus,
  fingerprint: string | null,
  row: PmiReviewRow | undefined,
  fileSha256: string | null,
): PmiReviewState {
  if (status === 'verified') return 'verified';
  if (status === 'conflict') return 'conflict';
  if (status === 'unresolved') return 'unresolved';
  if (!row) return 'awaiting_review';
  const current =
    fingerprint !== null &&
    fileSha256 !== null &&
    row.recordFingerprint === fingerprint &&
    row.fileSha256 === fileSha256;
  return current ? row.decision : 'stale';
}

function toRecord(
  raw: any,
  rows: readonly PmiReviewRow[],
  fileSha256: string | null,
): PmiRecord | null {
  const status = raw?.validation?.status;
  const annotationRef = str(raw?.annotation_ref);
  const recordType = raw?.record_type;
  if (
    !annotationRef ||
    !STATUSES.has(status) ||
    !['dimension', 'gdt', 'datum'].includes(recordType)
  )
    return null;
  const source =
    raw.source === 'native_pmi' ||
    raw.source === 'decoded_graphics' ||
    raw.source === 'callout_label'
      ? raw.source
      : null;
  if (!source) return null;
  const id = str(raw.id) ?? `pmi:${annotationRef}`;
  const fingerprint = str(raw.fingerprint);
  const datumRefsFingerprint = str(raw.datum_refs_fingerprint);
  const review =
    rows.find(
      (r) => r.recordKey === id && r.scope === 'record' && r.supersededAt === null,
    ) ?? null;
  const datumRefsReview =
    rows.find(
      (r) =>
        r.recordKey === `${id}#datum_refs` &&
        r.scope === 'datum_refs' &&
        r.supersededAt === null,
    ) ?? null;
  const reviewState = stateOf(status, fingerprint, review ?? undefined, fileSha256);
  const nativeReady =
    status === 'verified' &&
    source === 'native_pmi' &&
    raw.validation?.automation_ready === true;
  const approved =
    DECODED.has(status) && source !== 'native_pmi' && reviewState === 'approved';
  const automationReady = nativeReady || approved;
  const hasDatumRefs = Array.isArray(raw.datum_refs) && raw.datum_refs_validation != null;
  const datumRefsReviewState: PmiReviewState | null =
    hasDatumRefs && status !== 'conflict' && status !== 'unresolved'
      ? stateOf(
          'decoded_unverified',
          datumRefsFingerprint,
          datumRefsReview ?? undefined,
          fileSha256,
        )
      : null;
  return {
    id,
    annotationRef,
    recordType,
    dimensionType: str(raw.dimension_type),
    characteristic: str(raw.characteristic),
    nominalMm: num(raw.nominal?.value),
    limits: limits(raw.tolerance),
    basic: raw.basic === true,
    zoneMm: num(raw.zone?.value),
    modifiers: Array.isArray(raw.modifiers)
      ? raw.modifiers.filter((m: unknown): m is string => typeof m === 'string' && !!m)
      : [],
    datumRefs: Array.isArray(raw.datum_refs)
      ? raw.datum_refs.filter((d: unknown): d is string => typeof d === 'string')
      : null,
    datumRefsSource: str(raw.datum_refs_source),
    datumLetter: str(raw.letter),
    source,
    status,
    automationReady,
    automationBasis: nativeReady ? 'native_pmi' : approved ? 'engineer_approved' : null,
    requiresReview: !automationReady,
    fingerprint,
    datumRefsFingerprint,
    reviewState,
    review,
    datumRefsReviewState,
    datumRefsReview,
    datumRefsAutomationReady: datumRefsReviewState === 'approved',
    checks: Array.isArray(raw.validation?.checks)
      ? raw.validation.checks.filter((c: unknown): c is string => typeof c === 'string')
      : [],
    reasons: Array.isArray(raw.validation?.reasons)
      ? raw.validation.reasons.filter((c: unknown): c is string => typeof c === 'string')
      : [],
    cadFeature: str(raw.cad_feature),
    unit: str(raw.nominal?.unit) ?? str(raw.zone?.unit) ?? 'mm',
    decodedText: str(raw.provenance?.decode?.text),
    glyphMatch: raw.provenance?.decode
      ? {
          minIou: num(raw.provenance.decode.min_glyph_iou),
          minMargin: num(raw.provenance.decode.min_glyph_margin),
          ignoredGlyphs: num(raw.provenance.decode.ignored_glyphs) ?? 0,
          ambiguousOrientation: raw.provenance.decode.ambiguous_orientation === true,
        }
      : null,
    faceIds: Array.isArray(raw.feature_ref?.face_ids)
      ? raw.feature_ref.face_ids.filter((f: unknown): f is number => Number.isInteger(f))
      : [],
    association: str(raw.feature_ref?.association) ?? '',
  };
}

export function pmiFileSha256(featureGraph: unknown): string | null {
  const v = (featureGraph as { pmi?: { source?: { file_sha256?: unknown } } } | null)?.pmi
    ?.source?.file_sha256;
  return typeof v === 'string' && v ? v : null;
}

export function resolvePmiRecords(
  featureGraph: unknown,
  reviews: readonly PmiReviewRow[] = [],
): PmiRecord[] {
  const raw = (featureGraph as { pmi?: { records?: unknown } } | null)?.pmi?.records;
  const file = pmiFileSha256(featureGraph);
  return Array.isArray(raw)
    ? raw.map((r) => toRecord(r, reviews, file)).filter((r): r is PmiRecord => r !== null)
    : [];
}

export function automationReadyRecords(records: readonly PmiRecord[]): PmiRecord[] {
  return records.filter((r) => r.automationReady);
}

export const nativeVerifiedRecords = (records: readonly PmiRecord[]) =>
  records.filter((r) => r.automationBasis === 'native_pmi');
export const engineerApprovedRecords = (records: readonly PmiRecord[]) =>
  records.filter((r) => r.automationBasis === 'engineer_approved');
export const recordsAwaitingReview = (records: readonly PmiRecord[]) =>
  records.filter((r) => r.reviewState === 'awaiting_review');
export const recordsRejectedOrStale = (records: readonly PmiRecord[]) =>
  records.filter((r) => r.reviewState === 'rejected' || r.reviewState === 'stale');
export const recordsConflictingOrUnresolved = (records: readonly PmiRecord[]) =>
  records.filter((r) => r.reviewState === 'conflict' || r.reviewState === 'unresolved');

export type PmiReviewTarget =
  | {
      ok: true;
      record: PmiRecord;
      scope: PmiReviewScope;
      recordKey: string;
      fingerprint: string;
    }
  | {
      ok: false;
      code: 'not_found' | 'not_reviewable' | 'no_source_fingerprint';
      reason: string;
    };

export function reviewTargetOf(
  featureGraph: unknown,
  recordKey: string,
  scope: PmiReviewScope,
): PmiReviewTarget {
  const id = scope === 'datum_refs' ? recordKey.replace(/#datum_refs$/, '') : recordKey;
  const record = resolvePmiRecords(featureGraph).find((r) => r.id === id);
  if (!record)
    return {
      ok: false,
      code: 'not_found',
      reason: `no PMI record ${id} on this part (re-analysed since?)`,
    };
  if (pmiFileSha256(featureGraph) === null) {
    return {
      ok: false,
      code: 'no_source_fingerprint',
      reason:
        'this analysis carries no source fingerprint: re-analyse the part before reviewing',
    };
  }
  if (scope === 'record') {
    if (!DECODED.has(record.status)) {
      return {
        ok: false,
        code: 'not_reviewable',
        reason:
          record.status === 'verified'
            ? 'a native verified record needs no review'
            : `a ${record.status} record cannot be approved: ${record.status === 'conflict' ? 'resolve the conflict first' : 'read the drawing and re-analyse first'}`,
      };
    }
    if (!record.fingerprint)
      return {
        ok: false,
        code: 'not_reviewable',
        reason: 'the record has no content fingerprint: re-analyse the part',
      };
    return {
      ok: true,
      record,
      scope,
      recordKey: record.id,
      fingerprint: record.fingerprint,
    };
  }
  if (record.datumRefsReviewState === null || !record.datumRefsFingerprint) {
    return {
      ok: false,
      code: 'not_reviewable',
      reason: 'this record has no datum references to review',
    };
  }
  return {
    ok: true,
    record,
    scope,
    recordKey: `${record.id}#datum_refs`,
    fingerprint: record.datumRefsFingerprint,
  };
}

export function pmiRecordsForInstance(
  records: readonly PmiRecord[],
  instance: Pick<FeatureInstance, 'faceIds'>,
  options: { automationOnly?: boolean } = {},
): PmiRecord[] {
  const automationOnly = options.automationOnly ?? true;
  const faces = new Set(instance.faceIds);
  return records.filter(
    (r) => (!automationOnly || r.automationReady) && r.faceIds.some((f) => faces.has(f)),
  );
}

export function pmiLimitsForInstance(
  records: readonly PmiRecord[],
  instance: Pick<FeatureInstance, 'faceIds'>,
  options: { automationOnly?: boolean } = {},
): PmiLimits | null {
  const withLimits = pmiRecordsForInstance(records, instance, options).filter(
    (r) => r.limits !== null && r.recordType === 'dimension',
  );
  if (withLimits.length === 0) return null;
  return withLimits.reduce<PmiLimits>(
    (acc, r) => ({
      lowerMm: Math.max(acc.lowerMm, r.limits!.lowerMm),
      upperMm: Math.min(acc.upperMm, r.limits!.upperMm),
      minMm: Math.max(acc.minMm, r.limits!.minMm),
      maxMm: Math.min(acc.maxMm, r.limits!.maxMm),
    }),
    withLimits[0]!.limits!,
  );
}
