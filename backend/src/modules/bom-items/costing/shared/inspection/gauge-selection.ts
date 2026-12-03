// Which measuring instrument checks a tolerance. Pure.
//
// Data (staged by migration 1204, never constants here):
//   inspection_instruments   what each instrument measures, the accuracy its maker publishes as A + B x L micrometres over a size
//                            of L mm, the sizes that figure holds for, its order of choice, and the source;
//   inspection_gauge_rule    how fine an instrument must be for the tolerance it checks: the tolerance over the instrument's
//                            accuracy must reach 10 to be recommended, 4 to be used with a gauge study.
//
// The tolerance an instrument is held against:
//   tolerance, diamTolerance       a +/- value: the band is twice it;
//   every geometric tolerance      the zone's width, as on a feature control frame;
//   roughness (Ra, Rz)             the value itself, in micrometres.
// The simplest instrument that is fine enough is chosen (the lowest Rank), so a caliper checks a loose size and a coordinate
// measuring machine is kept for what needs one. Where none is fine enough the plan says so, with the finest it has: it never
// names an instrument that cannot tell a good part from a bad one.

import type { GtolCategory } from '../tolerance/process-capability';

/** What an instrument measures, and what a requirement asks to be measured. */
export const MEASURE_KINDS = ['outside_size', 'inside_size', 'length', 'position_form', 'roundness', 'roughness'] as const;
export type MeasureKind = (typeof MEASURE_KINDS)[number];

export interface Instrument {
  name: string;
  measures: MeasureKind[];
  /** Accuracy = a + b x L micrometres, L the measured size in mm. */
  accuracyAUm: number;
  accuracyBUmPerMm: number;
  /** The sizes the figure holds for (mm); null: not limited by the source. */
  fromMm: number | null;
  upToMm: number | null;
  /** Order of choice: the simpler instrument has the lower rank. */
  rank: number;
  basis: string;
  source: string | null;
}

/** The ratios of the rule: tolerance over accuracy, to recommend an instrument and to accept it with a gauge study. */
export interface GaugeRule { recommended: number; review: number; basis: { recommended: string; review: string } }

const num = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const isKind = (value: unknown): value is MeasureKind => (MEASURE_KINDS as readonly unknown[]).includes(value);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** A staged inspection_instruments row, as the migration writes it. */
export interface InstrumentRow {
  Instrument?: unknown; Measures?: unknown; 'Accuracy A (um)'?: unknown; 'Accuracy B (um/mm)'?: unknown; 'From (mm)'?: unknown; 'Up To (mm)'?: unknown;
  Rank?: unknown; Basis?: unknown; Source?: unknown;
}
/** A staged inspection_gauge_rule row. */
export interface GaugeRuleRow { Verdict?: unknown; 'Tolerance To Accuracy'?: unknown; Basis?: unknown; Source?: unknown }

/** Staged inspection_instruments rows to the typed catalogue. A row with no name, no accuracy or nothing it measures is dropped. */
export function resolveInstruments(rows: readonly InstrumentRow[] | null | undefined): Instrument[] {
  return (rows ?? []).flatMap((row) => {
    const name = text(row.Instrument).trim();
    const a = num(row['Accuracy A (um)']);
    const measures = Array.isArray(row.Measures) ? row.Measures.filter(isKind) : [];
    if (name === '' || a === null || a <= 0 || measures.length === 0) return [];
    return [{
      name, measures, accuracyAUm: a, accuracyBUmPerMm: num(row['Accuracy B (um/mm)']) ?? 0, fromMm: num(row['From (mm)']), upToMm: num(row['Up To (mm)']),
      rank: num(row.Rank) ?? 99, basis: text(row.Basis), source: typeof row.Source === 'string' ? row.Source : null,
    }];
  });
}

/** Staged inspection_gauge_rule rows to the two ratios; null when either is missing (no instrument is then recommended on a guess). */
export function resolveGaugeRule(rows: readonly GaugeRuleRow[] | null | undefined): GaugeRule | null {
  const of = (verdict: string) => (rows ?? []).find((row) => row.Verdict === verdict);
  const [recommended, review] = [of('recommended'), of('review')];
  const [high, low] = [num(recommended?.['Tolerance To Accuracy']), num(review?.['Tolerance To Accuracy'])];
  if (high === null || low === null || high <= 0 || low <= 0 || low > high) return null;
  return { recommended: high, review: low, basis: { recommended: text(recommended?.Basis), review: text(review?.Basis) } };
}

/** Feature types whose size is measured from inside: a hole, a bore, a pocket, a slot. Every other feature's size is measured from outside. */
const INSIDE_FEATURES: ReadonlySet<string> = new Set(['SimpleHole', 'MultiStepHole', 'PocketV2', 'Slot', 'Keyway', 'Cutout']);

/** What a requirement asks to be measured; null for a kind of requirement the catalogue has no instrument for (a bend angle). */
export function measureKindOf(category: GtolCategory, featureType: string): MeasureKind | null {
  switch (category) {
    case 'diamTolerance': return INSIDE_FEATURES.has(featureType) ? 'inside_size' : 'outside_size';
    case 'tolerance': return 'length';
    case 'roughness': case 'roughnessRz': return 'roughness';
    case 'circularity': case 'cylindricity': case 'runout': case 'totalRunout': return 'roundness';
    case 'bendAngleTolerance': return null;
    default: return 'position_form';
  }
}

/** Categories entered as a +/- value: the band an instrument is held against is twice the value. */
const SYMMETRIC: ReadonlySet<GtolCategory> = new Set(['tolerance', 'diamTolerance']);
/** Categories stated in micrometres. */
const IN_UM: ReadonlySet<GtolCategory> = new Set(['roughness', 'roughnessRz']);

/** The tolerance an instrument is held against, in micrometres: twice a +/- value, a zone's width, or a roughness as it is. */
export function toleranceUm(category: GtolCategory, value: number): number {
  if (IN_UM.has(category)) return value;
  return (SYMMETRIC.has(category) ? 2 * value : value) * 1000;
}

export type GaugeVerdict = 'recommended' | 'review' | 'none' | 'not_covered';

export interface GaugeChoice {
  verdict: GaugeVerdict;
  /** The instrument chosen: the simplest that is fine enough; with none fine enough, the finest the catalogue has. Null when nothing measures this. */
  instrument: string | null;
  /** Its accuracy at the feature's size, micrometres. */
  accuracyUm: number | null;
  /** The tolerance over that accuracy: 10 and above is the rule, 4 and above needs a gauge study. */
  ratio: number | null;
  /** Why, in words a quality engineer reads. */
  reason: string;
  basis: string | null;
  source: string | null;
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;
const um = (value: number) => `${String(round(value, value < 1 ? 2 : 1))} um`;

/** An instrument's accuracy at a size, micrometres. With no size on file only the fixed part is taken. */
export const accuracyAt = (instrument: Instrument, sizeMm: number | null): number => instrument.accuracyAUm + instrument.accuracyBUmPerMm * (sizeMm ?? 0);

/**
 * The instrument that checks a tolerance of `toleranceUmValue` on a feature of `sizeMm`, of the kind `kind`. Among the instruments
 * that measure the kind and take the size, the simplest whose accuracy is a tenth of the tolerance or better is recommended; failing
 * that the simplest at a quarter or better, to be proven by a gauge study; failing that none, with the finest named and how short it is.
 */
export function selectGauge(instruments: readonly Instrument[], rule: GaugeRule, need: { kind: MeasureKind | null; toleranceUm: number; sizeMm: number | null }): GaugeChoice {
  const none = (reason: string): GaugeChoice => ({ verdict: 'not_covered', instrument: null, accuracyUm: null, ratio: null, reason, basis: null, source: null });
  if (need.kind === null) return none('No instrument on file measures this kind of requirement.');
  if (!(need.toleranceUm > 0)) return none('The requirement has no value to hold an instrument against.');
  const size = need.sizeMm;
  const takes = (i: Instrument) => size === null || ((i.fromMm === null || size >= i.fromMm) && (i.upToMm === null || size <= i.upToMm));
  const kind = need.kind;
  const candidates = instruments.filter((i) => i.measures.includes(kind) && takes(i))
    .map((i) => { const accuracyUm = accuracyAt(i, size); return { i, accuracyUm, ratio: need.toleranceUm / accuracyUm }; });
  if (candidates.length === 0) {
    return none(size === null ? 'No instrument on file measures this kind of requirement.' : `No instrument on file measures this at a size of ${String(round(size, 2))} mm.`);
  }
  // The simplest first; of two as simple, the finer.
  const simplest = (list: typeof candidates) => [...list].sort((a, b) => a.i.rank - b.i.rank || a.accuracyUm - b.accuracyUm).at(0);
  const said = (c: (typeof candidates)[number]) => `${c.i.name} is accurate to ${um(c.accuracyUm)}${size === null && c.i.accuracyBUmPerMm > 0 ? ' (the feature has no size on file: its fixed part alone)' : ''}, the tolerance is ${um(need.toleranceUm)}: ${String(round(c.ratio, 1))} to 1`;
  const chosen = (c: (typeof candidates)[number], verdict: GaugeVerdict, reason: string): GaugeChoice =>
    ({ verdict, instrument: c.i.name, accuracyUm: round(c.accuracyUm, 3), ratio: round(c.ratio, 1), reason, basis: c.i.basis, source: c.i.source });

  const fine = simplest(candidates.filter((c) => c.ratio >= rule.recommended));
  if (fine) return chosen(fine, 'recommended', `${said(fine)}. The rule asks ${String(rule.recommended)} to 1.`);
  const usable = simplest(candidates.filter((c) => c.ratio >= rule.review));
  if (usable) return chosen(usable, 'review', `${said(usable)}. That is under the ${String(rule.recommended)} to 1 the rule asks and at least ${String(rule.review)} to 1: prove the gauge with a repeatability and reproducibility study before relying on it.`);
  const finest = [...candidates].sort((a, b) => a.accuracyUm - b.accuracyUm).at(0);
  return finest
    ? chosen(finest, 'none', `No instrument on file is fine enough. The finest, ${said(finest)}, under the ${String(rule.review)} to 1 a gauge must reach. This tolerance needs an instrument that is not in the catalogue.`)
    : none('No instrument on file measures this kind of requirement.');
}
