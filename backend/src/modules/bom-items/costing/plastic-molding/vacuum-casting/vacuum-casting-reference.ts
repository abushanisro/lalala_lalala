/**
 * Vacuum casting's reference data as a cost engine reads it: the rows migration 1179 stages, resolved into named values, each
 * with the source it was read from.
 *
 * Why it exists: the reference export has no vacuum casting data, so every figure here was researched from a published page or
 * data sheet and staged with that source on its row. A value a calculator shows must be able to say where it is from; this is
 * where the row becomes a value that still carries its source. Nothing here is a default: a figure that is not on file is named
 * in `missing`, and the reference is not given at all while any is.
 *
 * Three kinds of row:
 *   - the process figures (machining_reference_data, category `variable`, source version 2026-VacuumCasting): mould temperature,
 *     the wall under which a casting stays longer in the mould, degassing and mixing, the mould silicone, the largest mould;
 *     the silicone's price is one row a region, in that region's currency;
 *   - three lookup tables (category `lookup_table`): the castings a mould gives by complexity, the resin that imitates a
 *     thermoplastic, and the published ranges a result is checked against;
 *   - each casting resin's own figures (raw_material_properties of its raw_materials row): its time in the mould, pot life,
 *     largest casting thickness and flame rating.
 *
 * Pure: no database, no network. The service that loads the rows comes with the engine that reads them.
 */

export const VACUUM_CASTING_SOURCE_VERSION = '2026-VacuumCasting';
/** The reference-data domain its variables and lookup tables are listed under (processes/reference-domains.ts): what an input's eye opens. */
export const VACUUM_CASTING_DOMAIN = 'vacuum_casting';

/** The process figures, by the name the engine uses for each -> the key it is staged under. */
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

export const VACUUM_CASTING_VARIABLE_KEYS: readonly string[] = [...Object.values(FIGURE_KEYS), SILICONE_PRICE_KEY];
export const VACUUM_CASTING_LOOKUP_KEYS = ['vcMouldLife', 'vcResinForThermoplastic', 'vcPublishedRanges'] as const;
/**
 * The time standards and allowances no source publishes (migration 1181): each is an estimate, staged with how it was reached and what
 * its result is checked against, and said to be one wherever a calculation shows it.
 */
export const VACUUM_CASTING_ESTIMATE_KEYS = [
  'vcMouldMarginMm', 'vcMouldFrameMin', 'vcMouldPourMin', 'vcMouldOpenMin', 'vcMouldPrepMin', 'vcPourMin', 'vcDemouldMin', 'vcTrimMin',
  'vcGateCupPct', 'vcMixLossPct', 'vcOvenFillFraction', 'vcMasterFinishMinPerDm2',
] as const;
/** The regions a vacuum casting is costed in: each has its own price of mould silicone. */
export const VACUUM_CASTING_REGIONS = ['USA', 'India'] as const;
export type VacuumCastingRegion = (typeof VACUUM_CASTING_REGIONS)[number];

/** A figure with where it was read: what a calculator input shows when its source is asked for. */
export interface SourcedFigure { value: number; unit: string; source: string; sourceUrl: string }
/** A price in the currency its source states it in. */
export interface SourcedPrice extends SourcedFigure { currency: string }

export const MOULD_COMPLEXITIES = ['Simple', 'Average', 'Complex'] as const;
export type MouldComplexity = (typeof MOULD_COMPLEXITIES)[number];
export interface MouldLife { castings: number; low: number; high: number; appliesTo: string; source: string; sourceUrl: string }
export interface ResinMapping { materialType: string; flameRating: string | null; resin: string; basis: string }
export interface PublishedRange { what: string; low: number; high: number; unit: string; source: string; sourceUrl: string }

export interface VacuumCastingReference {
  figures: Record<FigureName, SourcedFigure>;
  siliconePricePerKg: Record<VacuumCastingRegion, SourcedPrice>;
  mouldLife: Record<MouldComplexity, MouldLife>;
  resinFor: ResinMapping[];
  publishedRanges: PublishedRange[];
}

/** A row of machining_reference_data as it is read. */
export interface ReferenceRow { key: string; source_region: string; value: string | null; unit_type: string | null; raw: unknown }

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const positive = (value: unknown): number | null => { const n = typeof value === 'number' ? value : Number(text(value) || NaN); return Number.isFinite(n) && n > 0 ? n : null; };
const rowsOf = (raw: unknown): Row[] => (isRow(raw) && Array.isArray(raw.rows) ? raw.rows.filter(isRow) : []);

/** A staged figure as a value with its source, or null when its value, its source or its link is not there. */
function figureFrom(row: ReferenceRow | undefined): SourcedFigure | null {
  const value = positive(row?.value), raw = isRow(row?.raw) ? row.raw : {};
  const source = text(raw.source), sourceUrl = text(raw.sourceUrl);
  return value !== null && source !== '' && /^https?:\/\//.test(sourceUrl) ? { value, unit: text(row?.unit_type), source, sourceUrl } : null;
}

/**
 * The rows as the reference, or which of them are not on file. `variables` are the rows of category `variable` and `lookups`
 * those of category `lookup_table`, of VACUUM_CASTING_SOURCE_VERSION. A figure with no source is as missing as one with no value.
 */
export function resolveVacuumCastingReference(variables: readonly ReferenceRow[], lookups: readonly Pick<ReferenceRow, 'key' | 'raw'>[]): { reference: VacuumCastingReference | null; missing: string[] } {
  const missing: string[] = [];
  const variable = (key: string, region: string): ReferenceRow | undefined => variables.find(row => row.key === key && row.source_region === region);

  const figures = {} as Record<FigureName, SourcedFigure>;
  for (const name of Object.keys(FIGURE_KEYS) as FigureName[]) {
    const figure = figureFrom(variable(FIGURE_KEYS[name], 'USA'));
    if (figure) figures[name] = figure; else missing.push(FIGURE_KEYS[name]);
  }

  const siliconePricePerKg = {} as Record<VacuumCastingRegion, SourcedPrice>;
  for (const region of VACUUM_CASTING_REGIONS) {
    const figure = figureFrom(variable(SILICONE_PRICE_KEY, region));
    // The unit names the currency: "USD/kg", "INR/kg".
    const currency = /^([A-Z]{3})\/kg$/.exec(figure?.unit ?? '')?.[1];
    if (figure && currency) siliconePricePerKg[region] = { ...figure, currency }; else missing.push(`${SILICONE_PRICE_KEY} (${region})`);
  }

  const table = (key: string): Row[] => rowsOf(lookups.find(row => row.key === key)?.raw);
  const mouldLife = {} as Record<MouldComplexity, MouldLife>;
  for (const complexity of MOULD_COMPLEXITIES) {
    const row = table('vcMouldLife').find(entry => text(entry.Complexity) === complexity);
    const castings = positive(row?.['Castings Per Mould']), low = positive(row?.Low), high = positive(row?.High);
    if (row && castings !== null && low !== null && high !== null && low <= castings && castings <= high && text(row.source) !== '') {
      mouldLife[complexity] = { castings, low, high, appliesTo: text(row['Applies To']), source: text(row.source), sourceUrl: text(row.sourceUrl) };
    } else missing.push(`vcMouldLife (${complexity})`);
  }

  const resinFor = table('vcResinForThermoplastic').flatMap((row): ResinMapping[] => {
    const materialType = text(row['Material Type']), resin = text(row.Resin);
    return materialType !== '' && resin !== '' ? [{ materialType, flameRating: text(row['Flame Rating']) || null, resin, basis: text(row.basis) }] : [];
  });
  if (resinFor.length === 0) missing.push('vcResinForThermoplastic');

  const publishedRanges = table('vcPublishedRanges').flatMap((row): PublishedRange[] => {
    const what = text(row.What), low = positive(row.Low), high = positive(row.High);
    return what !== '' && low !== null && high !== null && low <= high ? [{ what, low, high, unit: text(row.Unit), source: text(row.source), sourceUrl: text(row.sourceUrl) }] : [];
  });
  if (publishedRanges.length === 0) missing.push('vcPublishedRanges');

  return missing.length > 0 ? { reference: null, missing } : { reference: { figures, siliconePricePerKg, mouldLife, resinFor, publishedRanges }, missing };
}

/** The published figure staged under a variable's key, with its source; null for a key that is not one of them (an estimate, a price). */
export function publishedFigure(reference: Pick<VacuumCastingReference, 'figures'>, key: string): SourcedFigure | null {
  const name = (Object.keys(FIGURE_KEYS) as FigureName[]).find(figure => FIGURE_KEYS[figure] === key);
  return name ? reference.figures[name] : null;
}

/** A material type as the mapping is keyed: the name before a form or grade note ("ABS - Extrusion" is ABS), in lower case. */
const typeKey = (materialType: string): string => (materialType.split(/\s+-\s*|\s*-\s+|,/)[0] ?? '').trim().toLowerCase();

/** Whether a stated flame rating asks for UL 94 V-0 ("UL94 V0 CERTIFIED", "V-0 at 3 mm"). HB, V-1 and V-2 do not. */
export function asksForV0(flameRating: string | null | undefined): boolean {
  return /\bv[\s-]?0\b/i.test(flameRating ?? '');
}

/**
 * The casting resin that imitates a part's plastic, or null when the mapping names none for it (the person then chooses one).
 * A part that must be UL 94 V-0 takes the flame retardant resin whatever its plastic: the rating is what the resin must meet.
 */
export function resinFor(reference: Pick<VacuumCastingReference, 'resinFor'>, materialType: string | null | undefined, flameRating?: string | null): ResinMapping | null {
  if (asksForV0(flameRating)) {
    const rated = reference.resinFor.find(row => row.materialType === '*' && asksForV0(row.flameRating));
    if (rated) return rated;
  }
  const wanted = typeKey(materialType ?? '');
  return wanted === '' ? null : reference.resinFor.find(row => row.materialType !== '*' && typeKey(row.materialType) === wanted) ?? null;
}

/** A casting resin's own figures, from its properties (raw_material_properties, keys vacuum_casting_*). A figure not on file is null. */
export interface CastingResin {
  product: string | null;
  imitates: string | null;
  /** Minutes in the mould at the mould temperature, for a wall at or over the thin-wall limit. */
  demouldMin: number | null;
  /** Minutes in the mould for a thinner wall, where the resin's sheet gives one. */
  demouldThinWallMin: number | null;
  potLifeMin: number | null;
  maxCastingThicknessMm: number | null;
  flameRating: string | null;
  dataSource: string | null;
}

export function parseCastingResin(rows: readonly { property_key: string; value_num: number | string | null; value_text: string | null }[]): CastingResin {
  const of = (key: string) => rows.find(row => row.property_key === key);
  const number = (key: string): number | null => positive(of(key)?.value_num);
  const words = (key: string): string | null => text(of(key)?.value_text) || null;
  return {
    product: words('vacuum_casting_product'), imitates: words('vacuum_casting_imitates'),
    demouldMin: number('vacuum_casting_demould_min'), demouldThinWallMin: number('vacuum_casting_demould_thin_wall_min'),
    potLifeMin: number('vacuum_casting_pot_life_min'), maxCastingThicknessMm: number('vacuum_casting_max_casting_thickness_mm'),
    flameRating: words('vacuum_casting_flame_rating'), dataSource: words('vacuum_casting_data_source'),
  };
}

/**
 * How long a casting of this resin stays in the mould, in minutes, for the part's wall: the resin's longer time when the wall is
 * under the thin-wall limit and its sheet gives one, else its time. Null when the resin has no time on file. `wallMm` null: the
 * wall is not known, and the resin's time for a wall at the limit or over is taken.
 */
export function timeInMouldMin(resin: Pick<CastingResin, 'demouldMin' | 'demouldThinWallMin'>, wallMm: number | null, thinWallMm: number): number | null {
  if (wallMm !== null && wallMm < thinWallMm && resin.demouldThinWallMin !== null) return resin.demouldThinWallMin;
  return resin.demouldMin;
}

/** The castings one mould gives, and so the moulds a quantity needs: the whole quantity over (castings a mould x cavities), rounded up. */
export function mouldsFor(quantity: number, castingsPerMould: number, cavities: number): number {
  if (!(quantity > 0) || !(castingsPerMould > 0) || !(cavities > 0)) return 0;
  return Math.ceil(quantity / (castingsPerMould * Math.floor(cavities)));
}
