export const VACUUM_CASTING_SOURCE_VERSION = '2026-VacuumCasting';
export const VACUUM_CASTING_DOMAIN = 'vacuum_casting';

const FIGURE_KEYS = {
  mouldTempC: 'vcMouldTempC',
  thinWallMm: 'vcThinWallMm',
  degasMin: 'vcDegasMin',
  mixMin: 'vcMixMin',
  siliconeDensityKgM3: 'vcSiliconeDensityKgM3',
  siliconeCureHr: 'vcSiliconeCureHr',
  maxMouldLengthMm: 'vcMaxMouldLengthMm',
  maxCastingKg: 'vcMaxCastingKg',
  minWallMm: 'vcMinWallMm',
  toleranceMm: 'vcToleranceMm',
} as const;
type FigureName = keyof typeof FIGURE_KEYS;
const SILICONE_PRICE_KEY = 'vcSiliconePricePerKg';

export const VACUUM_CASTING_VARIABLE_KEYS: readonly string[] = [
  ...Object.values(FIGURE_KEYS),
  SILICONE_PRICE_KEY,
];
export const VACUUM_CASTING_LOOKUP_KEYS = [
  'vcMouldLife',
  'vcResinForThermoplastic',
  'vcPublishedRanges',
] as const;
export const VACUUM_CASTING_ESTIMATE_KEYS = [
  'vcMouldMarginMm',
  'vcMouldFrameMin',
  'vcMouldPourMin',
  'vcMouldOpenMin',
  'vcMouldPrepMin',
  'vcPourMin',
  'vcDemouldMin',
  'vcTrimMin',
  'vcGateCupPct',
  'vcMixLossPct',
  'vcOvenFillFraction',
  'vcMasterFinishMinPerDm2',
] as const;
export const VACUUM_CASTING_REGIONS = ['USA', 'India'] as const;
export type VacuumCastingRegion = (typeof VACUUM_CASTING_REGIONS)[number];

export interface SourcedFigure {
  value: number;
  unit: string;
  source: string;
  sourceUrl: string;
}
export interface SourcedPrice extends SourcedFigure {
  currency: string;
}

export const MOULD_COMPLEXITIES = ['Simple', 'Average', 'Complex'] as const;
export type MouldComplexity = (typeof MOULD_COMPLEXITIES)[number];
export interface MouldLife {
  castings: number;
  low: number;
  high: number;
  appliesTo: string;
  source: string;
  sourceUrl: string;
}
export interface ResinMapping {
  materialType: string;
  flameRating: string | null;
  resin: string;
  basis: string;
}
export interface PublishedRange {
  what: string;
  low: number;
  high: number;
  unit: string;
  source: string;
  sourceUrl: string;
}

export interface VacuumCastingReference {
  figures: Record<FigureName, SourcedFigure>;
  siliconePricePerKg: Record<VacuumCastingRegion, SourcedPrice>;
  mouldLife: Record<MouldComplexity, MouldLife>;
  resinFor: ResinMapping[];
  publishedRanges: PublishedRange[];
}

export interface ReferenceRow {
  key: string;
  source_region: string;
  value: string | null;
  unit_type: string | null;
  raw: unknown;
}

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const positive = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : Number(text(value) || NaN);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const rowsOf = (raw: unknown): Row[] =>
  isRow(raw) && Array.isArray(raw.rows) ? raw.rows.filter(isRow) : [];

function figureFrom(row: ReferenceRow | undefined): SourcedFigure | null {
  const value = positive(row?.value),
    raw = isRow(row?.raw) ? row.raw : {};
  const source = text(raw.source),
    sourceUrl = text(raw.sourceUrl);
  return value !== null && source !== '' && /^https?:\/\//.test(sourceUrl)
    ? { value, unit: text(row?.unit_type), source, sourceUrl }
    : null;
}

export function resolveVacuumCastingReference(
  variables: readonly ReferenceRow[],
  lookups: readonly Pick<ReferenceRow, 'key' | 'raw'>[],
): { reference: VacuumCastingReference | null; missing: string[] } {
  const missing: string[] = [];
  const variable = (key: string, region: string): ReferenceRow | undefined =>
    variables.find((row) => row.key === key && row.source_region === region);

  const figures = {} as Record<FigureName, SourcedFigure>;
  for (const name of Object.keys(FIGURE_KEYS) as FigureName[]) {
    const figure = figureFrom(variable(FIGURE_KEYS[name], 'USA'));
    if (figure) figures[name] = figure;
    else missing.push(FIGURE_KEYS[name]);
  }

  const siliconePricePerKg = {} as Record<VacuumCastingRegion, SourcedPrice>;
  for (const region of VACUUM_CASTING_REGIONS) {
    const figure = figureFrom(variable(SILICONE_PRICE_KEY, region));
    const currency = /^([A-Z]{3})\/kg$/.exec(figure?.unit ?? '')?.[1];
    if (figure && currency) siliconePricePerKg[region] = { ...figure, currency };
    else missing.push(`${SILICONE_PRICE_KEY} (${region})`);
  }

  const table = (key: string): Row[] =>
    rowsOf(lookups.find((row) => row.key === key)?.raw);
  const mouldLife = {} as Record<MouldComplexity, MouldLife>;
  for (const complexity of MOULD_COMPLEXITIES) {
    const row = table('vcMouldLife').find(
      (entry) => text(entry.Complexity) === complexity,
    );
    const castings = positive(row?.['Castings Per Mould']),
      low = positive(row?.Low),
      high = positive(row?.High);
    if (
      row &&
      castings !== null &&
      low !== null &&
      high !== null &&
      low <= castings &&
      castings <= high &&
      text(row.source) !== ''
    ) {
      mouldLife[complexity] = {
        castings,
        low,
        high,
        appliesTo: text(row['Applies To']),
        source: text(row.source),
        sourceUrl: text(row.sourceUrl),
      };
    } else missing.push(`vcMouldLife (${complexity})`);
  }

  const resinFor = table('vcResinForThermoplastic').flatMap((row): ResinMapping[] => {
    const materialType = text(row['Material Type']),
      resin = text(row.Resin);
    return materialType !== '' && resin !== ''
      ? [
          {
            materialType,
            flameRating: text(row['Flame Rating']) || null,
            resin,
            basis: text(row.basis),
          },
        ]
      : [];
  });
  if (resinFor.length === 0) missing.push('vcResinForThermoplastic');

  const publishedRanges = table('vcPublishedRanges').flatMap((row): PublishedRange[] => {
    const what = text(row.What),
      low = positive(row.Low),
      high = positive(row.High);
    return what !== '' && low !== null && high !== null && low <= high
      ? [
          {
            what,
            low,
            high,
            unit: text(row.Unit),
            source: text(row.source),
            sourceUrl: text(row.sourceUrl),
          },
        ]
      : [];
  });
  if (publishedRanges.length === 0) missing.push('vcPublishedRanges');

  return missing.length > 0
    ? { reference: null, missing }
    : {
        reference: { figures, siliconePricePerKg, mouldLife, resinFor, publishedRanges },
        missing,
      };
}

export function publishedFigure(
  reference: Pick<VacuumCastingReference, 'figures'>,
  key: string,
): SourcedFigure | null {
  const name = (Object.keys(FIGURE_KEYS) as FigureName[]).find(
    (figure) => FIGURE_KEYS[figure] === key,
  );
  return name ? reference.figures[name] : null;
}

const typeKey = (materialType: string): string =>
  (materialType.split(/\s+-\s*|\s*-\s+|,/)[0] ?? '').trim().toLowerCase();

export function asksForV0(flameRating: string | null | undefined): boolean {
  return /\bv[\s-]?0\b/i.test(flameRating ?? '');
}

export function resinFor(
  reference: Pick<VacuumCastingReference, 'resinFor'>,
  materialType: string | null | undefined,
  flameRating?: string | null,
): ResinMapping | null {
  if (asksForV0(flameRating)) {
    const rated = reference.resinFor.find(
      (row) => row.materialType === '*' && asksForV0(row.flameRating),
    );
    if (rated) return rated;
  }
  const wanted = typeKey(materialType ?? '');
  return wanted === ''
    ? null
    : (reference.resinFor.find(
        (row) => row.materialType !== '*' && typeKey(row.materialType) === wanted,
      ) ?? null);
}

export interface CastingResin {
  product: string | null;
  imitates: string | null;
  demouldMin: number | null;
  demouldThinWallMin: number | null;
  potLifeMin: number | null;
  maxCastingThicknessMm: number | null;
  flameRating: string | null;
  dataSource: string | null;
}

export function parseCastingResin(
  rows: readonly {
    property_key: string;
    value_num: number | string | null;
    value_text: string | null;
  }[],
): CastingResin {
  const of = (key: string) => rows.find((row) => row.property_key === key);
  const number = (key: string): number | null => positive(of(key)?.value_num);
  const words = (key: string): string | null => text(of(key)?.value_text) || null;
  return {
    product: words('vacuum_casting_product'),
    imitates: words('vacuum_casting_imitates'),
    demouldMin: number('vacuum_casting_demould_min'),
    demouldThinWallMin: number('vacuum_casting_demould_thin_wall_min'),
    potLifeMin: number('vacuum_casting_pot_life_min'),
    maxCastingThicknessMm: number('vacuum_casting_max_casting_thickness_mm'),
    flameRating: words('vacuum_casting_flame_rating'),
    dataSource: words('vacuum_casting_data_source'),
  };
}

export function timeInMouldMin(
  resin: Pick<CastingResin, 'demouldMin' | 'demouldThinWallMin'>,
  wallMm: number | null,
  thinWallMm: number,
): number | null {
  if (wallMm !== null && wallMm < thinWallMm && resin.demouldThinWallMin !== null)
    return resin.demouldThinWallMin;
  return resin.demouldMin;
}

export function mouldsFor(
  quantity: number,
  castingsPerMould: number,
  cavities: number,
): number {
  if (!(quantity > 0) || !(castingsPerMould > 0) || !(cavities > 0)) return 0;
  return Math.ceil(quantity / (castingsPerMould * Math.floor(cavities)));
}
