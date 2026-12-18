export type AllowanceStatus =
  | 'specified'
  | 'standard_derived'
  | 'foundry_profile_derived'
  | 'estimated'
  | 'requires_review';
export type MouldingMethod = 'hand' | 'machine' | 'no_bake';
type DecisionBasis =
  | 'engineering_drawing'
  | 'cad_model_pmi'
  | 'customer_specification'
  | 'engineering_estimate'
  | 'not_machined';

export interface AllowanceFeature {
  featureKey: string;
  featureType: string;
  label: string;
  faceIds: number[];
  featureId: string | null;
  occurrenceIndex: number;
  sizeMm: number | null;
  verdict: 'as_primary' | 'needs_machining' | 'undecided';
}

export interface AllowanceDecision {
  id: string;
  featureKey: string;
  machined: boolean;
  allowanceMm: number | null;
  sides: 1 | 2 | null;
  basis: DecisionBasis;
  reason: string;
  geometryHash: string;
  setByEmail: string | null;
  setAt: string;
}

export interface AllowanceDataset {
  id: string;
  standard: string;
  edition: string;
  licenceReference: string;
  importedAt: string;
  values: Array<{
    rmag: string;
    sizeOverMm: number;
    sizeUptoMm: number;
    allowanceMm: number;
  }>;
}

export interface AllowanceProfile {
  id: string;
  name: string;
  kind: 'foundry' | 'customer';
  version: number;
  basis: string;
  reviewedAt: string | null;
  values: Array<{
    materialFamily: string | null;
    mouldingMethod: MouldingMethod | null;
    sizeOverMm: number;
    sizeUptoMm: number;
    allowanceMm: number;
  }>;
}

export interface DrawingAllowance {
  text: string;
  allowanceMm: number | null;
  rmag: string | null;
  ref: string;
}

export interface AllowanceSource {
  level: 1 | 2 | 3 | 4 | 5;
  kind: 'decision' | 'drawing' | 'dataset' | 'profile' | 'none';
  id: string | null;
  ref: string | null;
  basis?: DecisionBasis;
  reason?: string;
  setBy?: string | null;
  setAt?: string;
}

export interface FeatureAllowance {
  featureKey: string;
  featureType: string;
  label: string;
  faceIds: number[];
  featureId: string | null;
  occurrenceIndex: number;
  status: AllowanceStatus;
  allowanceMm: number | null;
  sides: 1 | 2 | null;
  unit: 'mm';
  source: AllowanceSource;
  asCast: {
    rule: 'internal' | 'planar' | 'external';
    finishedMm: number | null;
    asCastMm: number | null;
    detail: string;
  } | null;
  notes: string[];
}

export interface MachiningAllowanceResult {
  features: FeatureAllowance[];
  notMachined: Array<{
    featureKey: string;
    label: string;
    reason: string;
    setBy: string | null;
  }>;
  costed: false;
}

const SPECIFIED: ReadonlySet<DecisionBasis> = new Set([
  'engineering_drawing',
  'cad_model_pmi',
  'customer_specification',
]);
const INTERNAL = new Set(['SimpleHole', 'MultiStepHole', 'Void']);
const PLANAR = new Set(['PlanarFace']);

export function drawingAllowanceOf(
  drawingIntelligence: unknown,
): DrawingAllowance | null {
  const di = drawingIntelligence as Record<string, unknown> | null | undefined;
  const ma = di?.machining_allowance as Record<string, unknown> | null | undefined;
  const text = typeof ma?.text === 'string' ? ma.text.trim() : '';
  if (!text) return null;
  const mm = ma!.allowance_mm;
  const grade = ma!.rmag;
  const field = (k: string) =>
    typeof di?.[k] === 'string' ? (di[k] as string).trim() : '';
  const no = field('drawing_number');
  const rev = field('drawing_revision');
  return {
    text,
    allowanceMm: typeof mm === 'number' && Number.isFinite(mm) && mm > 0 ? mm : null,
    rmag: typeof grade === 'string' && /^[A-K]$/.test(grade) ? grade : null,
    ref: no ? `drawing ${no}${rev ? ` rev ${rev}` : ''}` : 'the drawing',
  };
}

export function mouldingMethodOf(
  process: string | null | undefined,
): MouldingMethod | null {
  if (!process) return null;
  if (/automatic/i.test(process)) return 'machine';
  if (/^manual\b/i.test(process)) return 'hand';
  return null;
}

const inBand = (size: number, v: { sizeOverMm: number; sizeUptoMm: number }) =>
  size > v.sizeOverMm && size <= v.sizeUptoMm;
const fmt = (n: number) => String(Math.round(n * 1000) / 1000);

function fromDatasets(
  datasets: readonly AllowanceDataset[],
  rmag: string | null,
  size: number | null,
  notes: string[],
) {
  if (datasets.length === 0) return null;
  if (!rmag) {
    notes.push('a licensed dataset is on file but no RMAG grade is set for the part');
    return null;
  }
  if (size == null) {
    notes.push(
      "the casting's largest dimension is not measured: the dataset size band cannot be chosen",
    );
    return null;
  }
  const hits = datasets.flatMap((d) =>
    d.values.filter((v) => v.rmag === rmag && inBand(size, v)).map((v) => ({ d, v })),
  );
  if (hits.length === 0) {
    notes.push(
      `no value for RMAG ${rmag} at ${fmt(size)} mm in the licensed dataset${datasets.length > 1 ? 's' : ''}`,
    );
    return null;
  }
  if (new Set(hits.map((h) => h.v.allowanceMm)).size > 1) {
    notes.push(
      `the licensed datasets disagree (${hits.map((h) => `${h.d.standard} ${h.d.edition}: ${h.v.allowanceMm} mm`).join('; ')}): choose one`,
    );
    return 'conflict' as const;
  }
  const { d, v } = hits[0]!;
  return {
    value: v.allowanceMm,
    source: {
      level: 2,
      kind: 'dataset',
      id: d.id,
      ref: `${d.standard} ${d.edition}, RMAG ${rmag}, licence ${d.licenceReference}`,
    } as AllowanceSource,
  };
}

function fromProfiles(
  profiles: readonly AllowanceProfile[],
  family: string | null,
  method: MouldingMethod | null,
  size: number | null,
  notes: string[],
) {
  if (profiles.length === 0) return null;
  if (size == null) {
    notes.push(
      "the casting's largest dimension is not measured: a profile size band cannot be chosen",
    );
    return null;
  }
  const hits = profiles.flatMap((p) => {
    const fits = p.values
      .filter(
        (v) =>
          inBand(size, v) &&
          (v.materialFamily == null || v.materialFamily === family) &&
          (v.mouldingMethod == null || v.mouldingMethod === method),
      )
      .sort(
        (a, b) =>
          Number(b.materialFamily != null) * 2 +
          Number(b.mouldingMethod != null) -
          (Number(a.materialFamily != null) * 2 + Number(a.mouldingMethod != null)),
      );
    return fits[0] ? [{ p, v: fits[0] }] : [];
  });
  if (hits.length === 0) {
    notes.push(
      `no approved profile has a value at ${fmt(size)} mm for ${family ?? 'this material'}`,
    );
    return null;
  }
  if (new Set(hits.map((h) => h.v.allowanceMm)).size > 1) {
    notes.push(
      `the approved profiles disagree (${hits.map((h) => `${h.p.name} v${h.p.version}: ${h.v.allowanceMm} mm`).join('; ')}): choose one`,
    );
    return 'conflict' as const;
  }
  const { p, v } = hits[0]!;
  const scope = [v.materialFamily, v.mouldingMethod && `${v.mouldingMethod} moulding`]
    .filter(Boolean)
    .join(', ');
  return {
    value: v.allowanceMm,
    source: {
      level: 3,
      kind: 'profile',
      id: p.id,
      ref: `${p.name} v${p.version} (${p.kind}; ${p.basis})${scope ? `, ${scope}` : ''}`,
    } as AllowanceSource,
  };
}

function asCastOf(
  f: AllowanceFeature,
  a: number,
  sides: 1 | 2,
): FeatureAllowance['asCast'] {
  if (INTERNAL.has(f.featureType)) {
    const asCastMm = f.sizeMm != null ? f.sizeMm - 2 * a : null;
    return {
      rule: 'internal',
      finishedMm: f.sizeMm,
      asCastMm,
      detail:
        f.sizeMm != null
          ? `cast at Ø${fmt(asCastMm!)} mm, machined to Ø${fmt(f.sizeMm)} mm (- 2 × ${fmt(a)} mm)`
          : `cast ${fmt(2 * a)} mm smaller across (size not measured)`,
    };
  }
  if (PLANAR.has(f.featureType))
    return {
      rule: 'planar',
      finishedMm: null,
      asCastMm: null,
      detail: `face offset ${fmt(a)} mm along its normal`,
    };
  return {
    rule: 'external',
    finishedMm: f.sizeMm,
    asCastMm: f.sizeMm != null ? f.sizeMm + sides * a : null,
    detail: `+${fmt(sides * a)} mm (${sides} side${sides === 2 ? 's' : ''})`,
  };
}

export function resolveMachiningAllowance(input: {
  features: readonly AllowanceFeature[];
  decisions: readonly AllowanceDecision[];
  geometryHash: string | null;
  largestDimensionMm: number | null;
  rmag: string | null;
  materialFamily: string | null;
  mouldingMethod: MouldingMethod | null;
  datasets: readonly AllowanceDataset[];
  profiles: readonly AllowanceProfile[];
  drawing: DrawingAllowance | null;
}): MachiningAllowanceResult {
  const { drawing } = input;
  const rmag = input.rmag ?? drawing?.rmag ?? null;
  const rmagNote =
    input.rmag && drawing?.rmag && drawing.rmag !== input.rmag
      ? `${drawing.ref} gives RMAG ${drawing.rmag}; RMAG ${input.rmag} set for the part is used`
      : null;
  const decisionOf = new Map(input.decisions.map((d) => [d.featureKey, d]));
  const features: FeatureAllowance[] = [];
  const notMachined: MachiningAllowanceResult['notMachined'] = [];

  for (const f of input.features) {
    const notes: string[] = [];
    const raw = decisionOf.get(f.featureKey);
    const fresh =
      raw && input.geometryHash != null && raw.geometryHash === input.geometryHash
        ? raw
        : undefined;
    if (raw && !fresh)
      notes.push(
        `a decision by ${raw.setByEmail ?? 'an engineer'} was made on an earlier file: decide again`,
      );

    if (fresh && !fresh.machined) {
      notMachined.push({
        featureKey: f.featureKey,
        label: f.label,
        reason: fresh.reason,
        setBy: fresh.setByEmail,
      });
      continue;
    }
    if (!fresh && f.verdict === 'as_primary') continue;

    const out = (
      status: AllowanceStatus,
      allowanceMm: number | null,
      sides: 1 | 2 | null,
      source: AllowanceSource,
    ): void => {
      let s = status;
      const asCast =
        allowanceMm != null && sides != null ? asCastOf(f, allowanceMm, sides) : null;
      if (
        asCast?.rule === 'internal' &&
        asCast.asCastMm != null &&
        asCast.asCastMm <= 0
      ) {
        notes.push(
          `the allowance closes the hole (Ø${fmt(f.sizeMm!)} mm - 2 × ${fmt(allowanceMm!)} mm): cast it solid and drill, or reduce the allowance`,
        );
        s = 'requires_review';
      }
      features.push({
        featureKey: f.featureKey,
        featureType: f.featureType,
        label: f.label,
        faceIds: f.faceIds,
        featureId: f.featureId,
        occurrenceIndex: f.occurrenceIndex,
        status: s,
        allowanceMm,
        sides,
        unit: 'mm',
        source,
        asCast,
        notes,
      });
    };
    const fromDecision = (level: 1 | 4, d: AllowanceDecision): AllowanceSource => ({
      level,
      kind: 'decision',
      id: d.id,
      ref: d.basis.replace(/_/g, ' '),
      basis: d.basis,
      reason: d.reason,
      setBy: d.setByEmail,
      setAt: d.setAt,
    });
    const none: AllowanceSource = { level: 5, kind: 'none', id: null, ref: null };

    if (!fresh && f.verdict === 'undecided') {
      notes.push(
        'whether it is machined is undecided (machining need): mark it machined or not',
      );
      out('requires_review', null, null, none);
      continue;
    }
    if (fresh && SPECIFIED.has(fresh.basis)) {
      out('specified', fresh.allowanceMm, fresh.sides, fromDecision(1, fresh));
      continue;
    }
    const sides: 1 | 2 = INTERNAL.has(f.featureType) ? 2 : 1;
    if (drawing?.allowanceMm != null) {
      out('specified', drawing.allowanceMm, sides, {
        level: 1,
        kind: 'drawing',
        id: null,
        ref: `${drawing.ref}: "${drawing.text}"`,
      });
      continue;
    }
    if (drawing)
      notes.push(
        `${drawing.ref} says "${drawing.text}" but gives no single millimetre value`,
      );
    if (rmagNote) notes.push(rmagNote);
    const ds = fromDatasets(input.datasets, rmag, input.largestDimensionMm, notes);
    const pr = ds
      ? null
      : fromProfiles(
          input.profiles,
          input.materialFamily,
          input.mouldingMethod,
          input.largestDimensionMm,
          notes,
        );
    const found = ds && ds !== 'conflict' ? ds : pr && pr !== 'conflict' ? pr : null;
    if (found) {
      if (fresh?.basis === 'engineering_estimate')
        notes.push(
          `an engineer's estimate of ${fmt(fresh.allowanceMm!)} mm is on file; the ${found.source.kind} value comes first`,
        );
      out(
        found.source.level === 2 ? 'standard_derived' : 'foundry_profile_derived',
        found.value,
        sides,
        found.source,
      );
      continue;
    }
    if (ds === 'conflict' || pr === 'conflict') {
      out('requires_review', null, null, none);
      continue;
    }
    if (fresh?.basis === 'engineering_estimate') {
      out('estimated', fresh.allowanceMm, fresh.sides, fromDecision(4, fresh));
      continue;
    }
    if (input.datasets.length === 0 && input.profiles.length === 0)
      notes.push('no drawing value, licensed dataset, approved profile or estimate');
    out('requires_review', null, null, none);
  }
  return { features, notMachined, costed: false };
}
