import {
  measureKindOf,
  selectGauge,
  toleranceUm,
  type GaugeChoice,
  type GaugeRule,
  type Instrument,
  type MeasureKind,
} from './gauge-selection';
import {
  PMI_CATEGORY,
  type FeatureInstance,
  type ResolvedRequirement,
} from '../tolerance/feature-tolerances';

export interface CheckTime {
  instrument: string;
  seconds: number;
  status: 'published' | 'estimate';
  basis: string;
  source: string | null;
}

export interface CheckTimeRow {
  Instrument?: unknown;
  'Seconds Per Check'?: unknown;
  Status?: unknown;
  Basis?: unknown;
  Source?: unknown;
}

export function resolveCheckTimes(
  rows: readonly CheckTimeRow[] | null | undefined,
): CheckTime[] {
  return (rows ?? []).flatMap((row) => {
    const instrument = typeof row.Instrument === 'string' ? row.Instrument.trim() : '';
    const seconds = Number(row['Seconds Per Check']);
    if (!instrument || !Number.isFinite(seconds) || seconds <= 0) return [];
    return [
      {
        instrument,
        seconds,
        status:
          row.Status === 'published' ? ('published' as const) : ('estimate' as const),
        basis: typeof row.Basis === 'string' ? row.Basis : '',
        source: typeof row.Source === 'string' ? row.Source : null,
      },
    ];
  });
}

export function gaugeFor(
  instance: Pick<FeatureInstance, 'featureType' | 'sizeMm'>,
  requirement: Pick<ResolvedRequirement, 'category' | 'value'>,
  instruments: readonly Instrument[],
  rule: GaugeRule,
): GaugeChoice {
  return selectGauge(instruments, rule, {
    kind: measureKindOf(requirement.category, instance.featureType),
    toleranceUm: toleranceUm(requirement.category, requirement.value),
    sizeMm: instance.sizeMm,
  });
}

export interface CharacteristicCheck {
  instrument: string | null;
  label: string;
  featureId: string | null;
  occurrenceIndex: number;
}

export function characteristicChecks(
  instances: readonly {
    instance: FeatureInstance;
    requirements: readonly ResolvedRequirement[];
  }[],
  instruments: readonly Instrument[],
  rule: GaugeRule,
): CharacteristicCheck[] {
  const notes = new Set<string>();
  return instances.flatMap(({ instance, requirements }) =>
    requirements.flatMap((requirement) => {
      if (requirement.origin?.basis === 'drawing_note') {
        const note = `${requirement.category}|${requirement.origin.stated}`;
        if (notes.has(note)) return [];
        notes.add(note);
      }
      const gauge = gaugeFor(instance, requirement, instruments, rule);
      const usable = gauge.verdict === 'recommended' || gauge.verdict === 'review';
      return [
        {
          instrument: usable ? gauge.instrument : null,
          label: instance.label,
          featureId: instance.featureId,
          occurrenceIndex: instance.occurrenceIndex,
        },
      ];
    }),
  );
}

export interface StatedTolerance {
  kind: 'size' | 'geometric';
  stated: string;
  characteristic: string | null;
  nominalMm: number | null;
  diameter: boolean;
  bandMm: number | null;
  count: number;
}

export function drawingOnlyChecks(
  stated: readonly StatedTolerance[],
  resolved: readonly {
    instance: FeatureInstance;
    requirements: readonly ResolvedRequirement[];
  }[],
  instruments: readonly Instrument[],
  rule: GaugeRule,
): CharacteristicCheck[] {
  const onModel = new Map<string, number>();
  for (const { requirements } of resolved) {
    for (const requirement of requirements) {
      if (requirement.origin?.basis === 'drawing_reading')
        onModel.set(
          requirement.origin.stated,
          (onModel.get(requirement.origin.stated) ?? 0) + 1,
        );
    }
  }
  const rankOf = new Map(
    instruments.map((instrument) => [instrument.name, instrument.rank]),
  );
  const pick = (
    kind: MeasureKind,
    toleranceUmHeld: number,
    sizeMm: number | null,
  ): string | null => {
    const gauge = selectGauge(instruments, rule, {
      kind,
      toleranceUm: toleranceUmHeld,
      sizeMm,
    });
    return gauge.verdict === 'recommended' || gauge.verdict === 'review'
      ? gauge.instrument
      : null;
  };
  return stated.flatMap((tolerance) => {
    const left = Math.max(
      Math.round(tolerance.count) - (onModel.get(tolerance.stated) ?? 0),
      0,
    );
    if (left === 0) return [];
    let instrument: string | null = null;
    if (tolerance.bandMm != null && tolerance.bandMm > 0) {
      const held = tolerance.bandMm * 1000;
      if (tolerance.kind === 'geometric') {
        const category = tolerance.characteristic
          ? (PMI_CATEGORY[tolerance.characteristic] ?? null)
          : null;
        const kind = category ? measureKindOf(category, '') : 'position_form';
        instrument = kind ? pick(kind, held, tolerance.nominalMm) : null;
      } else if (!tolerance.diameter) {
        instrument = pick('length', held, tolerance.nominalMm);
      } else {
        const sides = [
          pick('outside_size', held, tolerance.nominalMm),
          pick('inside_size', held, tolerance.nominalMm),
        ].filter((name): name is string => name != null);
        instrument =
          sides.sort((x, y) => (rankOf.get(y) ?? 0) - (rankOf.get(x) ?? 0))[0] ?? null;
      }
    }
    return Array.from({ length: left }, () => ({
      instrument,
      label: tolerance.stated,
      featureId: null,
      occurrenceIndex: 0,
    }));
  });
}

export function generalInstrument(instruments: readonly Instrument[]): Instrument | null {
  return (
    [...instruments]
      .filter((instrument) => instrument.measures.includes('length'))
      .sort(
        (a, b) =>
          a.rank - b.rank ||
          b.measures.length - a.measures.length ||
          a.name.localeCompare(b.name),
      )[0] ?? null
  );
}

export interface InspectionWork {
  drawingDimensions: number | null;
  checks: readonly CharacteristicCheck[];
  times: readonly CheckTime[];
  general: string | null;
}

export interface InstrumentChecks {
  instrument: string;
  checks: number;
  time: CheckTime | null;
  occurrences: { featureId: string; occurrenceIndex: number }[];
}

export interface InspectionTime {
  dimensions: number;
  dimensionsCounted: boolean;
  characteristics: number;
  generalCheck: CheckTime | null;
  characteristicsSec: number;
  byInstrument: InstrumentChecks[];
  notTimed: string[];
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function inspectionTime(work: InspectionWork): InspectionTime {
  const timeOf = new Map(work.times.map((time) => [time.instrument, time]));
  const grouped = new Map<string, InstrumentChecks>();
  let noInstrument = 0;
  for (const check of work.checks) {
    if (!check.instrument) {
      noInstrument += 1;
      continue;
    }
    const row = grouped.get(check.instrument) ?? {
      instrument: check.instrument,
      checks: 0,
      time: timeOf.get(check.instrument) ?? null,
      occurrences: [],
    };
    row.checks += 1;
    if (check.featureId)
      row.occurrences.push({
        featureId: check.featureId,
        occurrenceIndex: check.occurrenceIndex,
      });
    grouped.set(check.instrument, row);
  }
  const byInstrument = [...grouped.values()].sort(
    (a, b) => b.checks - a.checks || a.instrument.localeCompare(b.instrument),
  );
  const characteristics = work.checks.length;
  const counted = work.drawingDimensions != null && work.drawingDimensions > 0;
  const dimensions = counted
    ? Math.max(Math.round(work.drawingDimensions ?? 0), characteristics)
    : characteristics;
  const generalCheck = work.general ? (timeOf.get(work.general) ?? null) : null;

  const notTimed: string[] = [];
  for (const row of byInstrument) {
    if (!row.time)
      notTimed.push(
        `${plural(row.checks, 'check', 'checks')} with the ${row.instrument} (no check time on file for it)`,
      );
  }
  if (noInstrument > 0)
    notTimed.push(
      `${plural(noInstrument, 'tolerance', 'tolerances')} no instrument on file is fine enough for`,
    );
  const untoleranced = dimensions - characteristics;
  if (untoleranced > 0 && !generalCheck) {
    notTimed.push(
      `${plural(untoleranced, 'dimension', 'dimensions')} with no tolerance of ${untoleranced === 1 ? 'its' : 'their'} own (${work.general ? `no check time on file for the ${work.general}` : 'no instrument on file measures a length'})`,
    );
  }
  return {
    dimensions,
    dimensionsCounted: counted,
    characteristics,
    generalCheck,
    characteristicsSec: byInstrument.reduce(
      (sum, row) => sum + (row.time ? row.checks * row.time.seconds : 0),
      0,
    ),
    byInstrument,
    notTimed,
  };
}
