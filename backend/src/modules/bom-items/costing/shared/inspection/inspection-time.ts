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
import { measureKindOf, selectGauge, toleranceUm, type GaugeChoice, type GaugeRule, type Instrument } from './gauge-selection';

import type { FeatureInstance, ResolvedRequirement } from '../tolerance/feature-tolerances';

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

/** Every toleranced characteristic of a part with its instrument: what the inspection plan lists, one check a tolerance. */
export function characteristicChecks(
  instances: readonly { instance: FeatureInstance; requirements: readonly ResolvedRequirement[] }[],
  instruments: readonly Instrument[],
  rule: GaugeRule,
): CharacteristicCheck[] {
  return instances.flatMap(({ instance, requirements }) => requirements.map((requirement) => {
    const gauge = gaugeFor(instance, requirement, instruments, rule);
    const usable = gauge.verdict === 'recommended' || gauge.verdict === 'review';
    return { instrument: usable ? gauge.instrument : null, label: instance.label, featureId: instance.featureId, occurrenceIndex: instance.occurrenceIndex };
  }));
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
