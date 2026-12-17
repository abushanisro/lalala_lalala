/**
 * How long a part's inspection takes, from what there is to measure on it.
 *
 * Two inspections, kept apart because they are different things:
 *   - the first article: every dimension the drawing shows is measured once on the first part of a batch (the practice AS9102 sets
 *     out for a first article: every design characteristic is accounted for);
 *   - the sampled parts of the batch: each is checked on the characteristics the inspection plan lists, which are the toleranced
 *     dimensions and the geometric tolerances. How many parts are sampled is the calculator's own rule, not this module's.
 *
 * A check takes the time of the instrument it is made with (inspection_check_times, migration 1269). An instrument with no time
 * on file, and a tolerance no instrument is fine enough for, are named as not timed: neither is given another instrument's figure.
 */
import { measureKindOf, selectGauge, toleranceUm, type GaugeChoice, type GaugeRule, type Instrument, type MeasureKind } from './gauge-selection';
import { PMI_CATEGORY, type FeatureInstance, type ResolvedRequirement } from '../tolerance/feature-tolerances';

/** The time of one check with an instrument. `status`: a published work-measurement value, or an engineering estimate. */
export interface CheckTime {
  instrument: string;
  seconds: number;
  status: 'published' | 'estimate';
  basis: string;
  source: string | null;
}

export interface CheckTimeRow { Instrument?: unknown; 'Seconds Per Check'?: unknown; Status?: unknown; Basis?: unknown; Source?: unknown }

/** The staged rows as check times: a row with no instrument or no positive time is left out. */
export function resolveCheckTimes(rows: readonly CheckTimeRow[] | null | undefined): CheckTime[] {
  return (rows ?? []).flatMap((row) => {
    const instrument = typeof row.Instrument === 'string' ? row.Instrument.trim() : '';
    const seconds = Number(row['Seconds Per Check']);
    if (!instrument || !Number.isFinite(seconds) || seconds <= 0) return [];
    return [{
      instrument, seconds,
      status: row.Status === 'published' ? 'published' as const : 'estimate' as const,
      basis: typeof row.Basis === 'string' ? row.Basis : '',
      source: typeof row.Source === 'string' ? row.Source : null,
    }];
  });
}

/** The instrument that checks one tolerance of one feature, chosen from the catalogue by the staged rule. */
export function gaugeFor(instance: Pick<FeatureInstance, 'featureType' | 'sizeMm'>, requirement: Pick<ResolvedRequirement, 'category' | 'value'>, instruments: readonly Instrument[], rule: GaugeRule): GaugeChoice {
  return selectGauge(instruments, rule, {
    kind: measureKindOf(requirement.category, instance.featureType),
    toleranceUm: toleranceUm(requirement.category, requirement.value),
    sizeMm: instance.sizeMm,
  });
}

/** One toleranced characteristic of the part: the feature it is on and the instrument that checks it (null: none is fine enough, or none of its kind). */
export interface CharacteristicCheck {
  instrument: string | null;
  label: string;
  featureId: string | null;
  occurrenceIndex: number;
}

/**
 * Every toleranced characteristic of a part with its instrument: what the inspection plan lists, one check a tolerance. A requirement
 * the drawing states of every machined surface in one note (a general surface finish) is one characteristic, checked once, however
 * many features it reaches: it is not measured feature by feature.
 */
export function characteristicChecks(
  instances: readonly { instance: FeatureInstance; requirements: readonly ResolvedRequirement[] }[],
  instruments: readonly Instrument[],
  rule: GaugeRule,
): CharacteristicCheck[] {
  const notes = new Set<string>();
  return instances.flatMap(({ instance, requirements }) => requirements.flatMap((requirement) => {
    if (requirement.origin?.basis === 'drawing_note') {
      const note = `${requirement.category}|${requirement.origin.stated}`;
      if (notes.has(note)) return [];
      notes.add(note);
    }
    const gauge = gaugeFor(instance, requirement, instruments, rule);
    const usable = gauge.verdict === 'recommended' || gauge.verdict === 'review';
    return [{ instrument: usable ? gauge.instrument : null, label: instance.label, featureId: instance.featureId, occurrenceIndex: instance.occurrenceIndex }];
  }));
}

/** A tolerance as the drawing's reading states it (auto-detect.ts ReadTolerance): what an unmatched one is checked from. */
export interface StatedTolerance {
  kind: 'size' | 'geometric';
  stated: string;
  characteristic: string | null;
  nominalMm: number | null;
  diameter: boolean;
  bandMm: number | null;
  count: number;
}

/**
 * The checks of the tolerances the drawing states that no feature of the model carries: a drawing's toleranced dimension is measured
 * whether or not the model's feature for it was found. Each is one check for every feature the callout counts, less those already on
 * the model's features (`resolved`: the requirements read from the same callout). The instrument is chosen as a feature's is, by the
 * tolerance's width and size; a diameter whose side (a bore or a boss) the model does not show takes the more capable of the two
 * instruments. A tolerance with no stated width (a fit class alone) has no instrument here.
 */
export function drawingOnlyChecks(
  stated: readonly StatedTolerance[],
  resolved: readonly { instance: FeatureInstance; requirements: readonly ResolvedRequirement[] }[],
  instruments: readonly Instrument[],
  rule: GaugeRule,
): CharacteristicCheck[] {
  const onModel = new Map<string, number>();
  for (const { requirements } of resolved) {
    for (const requirement of requirements) {
      if (requirement.origin?.basis === 'drawing_reading') onModel.set(requirement.origin.stated, (onModel.get(requirement.origin.stated) ?? 0) + 1);
    }
  }
  const rankOf = new Map(instruments.map((instrument) => [instrument.name, instrument.rank]));
  const pick = (kind: MeasureKind, toleranceUmHeld: number, sizeMm: number | null): string | null => {
    const gauge = selectGauge(instruments, rule, { kind, toleranceUm: toleranceUmHeld, sizeMm });
    return gauge.verdict === 'recommended' || gauge.verdict === 'review' ? gauge.instrument : null;
  };
  return stated.flatMap((tolerance) => {
    const left = Math.max(Math.round(tolerance.count) - (onModel.get(tolerance.stated) ?? 0), 0);
    if (left === 0) return [];
    let instrument: string | null = null;
    if (tolerance.bandMm != null && tolerance.bandMm > 0) {
      const held = tolerance.bandMm * 1000;
      if (tolerance.kind === 'geometric') {
        const category = tolerance.characteristic ? PMI_CATEGORY[tolerance.characteristic] ?? null : null;
        const kind = category ? measureKindOf(category, '') : 'position_form';
        instrument = kind ? pick(kind, held, tolerance.nominalMm) : null;
      } else if (!tolerance.diameter) {
        instrument = pick('length', held, tolerance.nominalMm);
      } else {
        const sides = [pick('outside_size', held, tolerance.nominalMm), pick('inside_size', held, tolerance.nominalMm)].filter((name): name is string => name != null);
        instrument = sides.sort((x, y) => (rankOf.get(y) ?? 0) - (rankOf.get(x) ?? 0))[0] ?? null;
      }
    }
    return Array.from({ length: left }, () => ({ instrument, label: tolerance.stated, featureId: null, occurrenceIndex: 0 }));
  });
}

/**
 * The instrument a dimension with no tolerance of its own is measured with: the simplest in the catalogue that measures a length
 * (the lowest rank; of those, the one that measures the most kinds of dimension, so one instrument serves them all).
 */
export function generalInstrument(instruments: readonly Instrument[]): Instrument | null {
  return [...instruments]
    .filter((instrument) => instrument.measures.includes('length'))
    .sort((a, b) => a.rank - b.rank || b.measures.length - a.measures.length || a.name.localeCompare(b.name))[0] ?? null;
}

export interface InspectionWork {
  /** Every dimension the drawing shows, as its reading counted them. null: there is no drawing, or its dimensions were not counted. */
  drawingDimensions: number | null;
  checks: readonly CharacteristicCheck[];
  times: readonly CheckTime[];
  /** The name of the instrument an untoleranced dimension is measured with (generalInstrument). */
  general: string | null;
}

/** The checks made with one instrument, and their time each (null: no time on file). */
export interface InstrumentChecks {
  instrument: string;
  checks: number;
  time: CheckTime | null;
  occurrences: { featureId: string; occurrenceIndex: number }[];
}

export interface InspectionTime {
  /** The dimensions measured on the first article: the drawing's, or the toleranced characteristics alone where the drawing's were not counted. */
  dimensions: number;
  dimensionsCounted: boolean;
  /** The toleranced characteristics: the checks of a sampled part. */
  characteristics: number;
  /** One check of a dimension with no tolerance of its own. null: no instrument for it, or no time on file for that instrument. */
  generalCheck: CheckTime | null;
  /** The toleranced checks of one part that have a time, added up. */
  characteristicsSec: number;
  byInstrument: InstrumentChecks[];
  /** What the times leave out, in words; empty when every check is timed. */
  notTimed: string[];
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function inspectionTime(work: InspectionWork): InspectionTime {
  const timeOf = new Map(work.times.map((time) => [time.instrument, time]));
  const grouped = new Map<string, InstrumentChecks>();
  let noInstrument = 0;
  for (const check of work.checks) {
    if (!check.instrument) { noInstrument += 1; continue; }
    const row = grouped.get(check.instrument) ?? { instrument: check.instrument, checks: 0, time: timeOf.get(check.instrument) ?? null, occurrences: [] };
    row.checks += 1;
    if (check.featureId) row.occurrences.push({ featureId: check.featureId, occurrenceIndex: check.occurrenceIndex });
    grouped.set(check.instrument, row);
  }
  const byInstrument = [...grouped.values()].sort((a, b) => b.checks - a.checks || a.instrument.localeCompare(b.instrument));
  const characteristics = work.checks.length;
  const counted = work.drawingDimensions != null && work.drawingDimensions > 0;
  // A drawing shows at least the dimensions its tolerances are on: a count below them is a miscount, and the toleranced are still measured.
  const dimensions = counted ? Math.max(Math.round(work.drawingDimensions ?? 0), characteristics) : characteristics;
  const generalCheck = work.general ? timeOf.get(work.general) ?? null : null;

  const notTimed: string[] = [];
  for (const row of byInstrument) {
    if (!row.time) notTimed.push(`${plural(row.checks, 'check', 'checks')} with the ${row.instrument} (no check time on file for it)`);
  }
  if (noInstrument > 0) notTimed.push(`${plural(noInstrument, 'tolerance', 'tolerances')} no instrument on file is fine enough for`);
  const untoleranced = dimensions - characteristics;
  if (untoleranced > 0 && !generalCheck) {
    notTimed.push(`${plural(untoleranced, 'dimension', 'dimensions')} with no tolerance of ${untoleranced === 1 ? 'its' : 'their'} own (${work.general ? `no check time on file for the ${work.general}` : 'no instrument on file measures a length'})`);
  }
  return {
    dimensions, dimensionsCounted: counted, characteristics, generalCheck,
    characteristicsSec: byInstrument.reduce((sum, row) => sum + (row.time ? row.checks * row.time.seconds : 0), 0),
    byInstrument, notTimed,
  };
}
