import {
  MACHINING_STOCK_EXTRACTION_VERSION,
  READABLE_MACHINING_STOCK_VERSIONS,
  type MachiningStockSummary,
} from './stock-envelope';

import type { StockOption, StockPart } from './stock-selection';

export interface StockSurfaceFace {
  faceId: number;
  kind: 'CurvedWall' | 'PlanarFace';
  areaMm2: number;
  side?: 'w+' | 'w-' | 'h+' | 'h-';
}

export interface StockFaces {
  endFaceIds: number[];
  surface: {
    round: StockSurfaceFace[];
    rect: StockSurfaceFace[];
    hex: StockSurfaceFace[];
  };
}

export const NO_STOCK_FACES: StockFaces = {
  endFaceIds: [],
  surface: { round: [], rect: [], hex: [] },
};

export interface StockPartInput {
  machiningStock: MachiningStockSummary | null | undefined;
  family: StockPart['family'];
  box: { length: number; width: number; height: number };
  volumeMm3: number;
  turned?: { diameterMm: number; lengthMm: number } | null;
}

export interface StockPartResult {
  part: StockPart | null;
  faces: StockFaces;
  note: string | null;
}

type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag | null =>
  v != null && typeof v === 'object' && !Array.isArray(v) ? (v as Bag) : null;
const snake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const read = (o: Bag | null, key: string): unknown =>
  o == null ? undefined : (o[key] ?? o[snake(key)]);
const versionOf = (m: Bag | null): unknown => read(m, 'extractionVersion') ?? m?.version;
const positive = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
const ids = (v: unknown): number[] =>
  Array.isArray(v) ? v.filter((x): x is number => Number.isInteger(x)) : [];

function surfaceFaces(v: unknown): StockSurfaceFace[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((f) => {
    const o = bag(f);
    const faceId = read(o, 'faceId');
    const kind = read(o, 'kind');
    if (!Number.isInteger(faceId) || (kind !== 'CurvedWall' && kind !== 'PlanarFace'))
      return [];
    const side = read(o, 'side');
    return [
      {
        faceId: faceId as number,
        kind,
        areaMm2: positive(read(o, 'areaMm2')) ?? 0,
        ...(side === 'w+' || side === 'w-' || side === 'h+' || side === 'h-'
          ? { side }
          : {}),
      },
    ];
  });
}

function measured(input: StockPartInput): { part: StockPart; faces: StockFaces } | null {
  const m = bag(input.machiningStock);
  if (!m || !READABLE_MACHINING_STOCK_VERSIONS.includes(versionOf(m) as string))
    return null;
  const lengthMm = positive(read(m, 'lengthMm'));
  const roundOdMm = positive(read(bag(read(m, 'round')), 'odMm'));
  const rect = bag(read(m, 'rect'));
  const widthMm = positive(read(rect, 'widthMm'));
  const heightMm = positive(read(rect, 'heightMm'));
  if (lengthMm == null || roundOdMm == null || widthMm == null || heightMm == null)
    return null;
  const ends = bag(read(m, 'endFaces'));
  const surface = bag(read(m, 'stockSurface'));
  return {
    part: {
      source: 'measured',
      family: input.family,
      lengthMm,
      roundOdMm,
      widthMm: Math.max(widthMm, heightMm),
      heightMm: Math.min(widthMm, heightMm),
      hexAcrossFlatsMm: positive(read(bag(read(m, 'hex')), 'acrossFlatsMm')),
      boreMm: positive(read(bag(read(m, 'bore')), 'diameterMm')),
      volumeMm3: input.volumeMm3,
    },
    faces: {
      endFaceIds: [...ids(read(ends, 'min')), ...ids(read(ends, 'max'))],
      surface: {
        round: surfaceFaces(read(surface, 'round')),
        rect: surfaceFaces(read(surface, 'rect')),
        hex: surfaceFaces(read(surface, 'hex')),
      },
    },
  };
}

function fromBox(input: StockPartInput): StockPart | null {
  const sides = [input.box.length, input.box.width, input.box.height];
  if (!sides.every((d) => Number.isFinite(d) && d > 0)) return null;
  const base = {
    source: 'bounding box' as const,
    family: input.family,
    hexAcrossFlatsMm: null,
    boreMm: null,
    volumeMm3: input.volumeMm3,
  };
  const turned =
    input.family !== 'milled' &&
    input.turned &&
    input.turned.diameterMm > 0 &&
    input.turned.lengthMm > 0
      ? input.turned
      : null;
  if (turned) {
    const axis = sides.reduce(
      (best, d, i) =>
        Math.abs(d - turned.lengthMm) < Math.abs(sides[best] - turned.lengthMm)
          ? i
          : best,
      0,
    );
    const across = sides.filter((_, i) => i !== axis).sort((a, b) => b - a);
    return {
      ...base,
      lengthMm: turned.lengthMm,
      roundOdMm: turned.diameterMm,
      widthMm: across[0],
      heightMm: across[1],
    };
  }
  const [lengthMm, widthMm, heightMm] = [...sides].sort((a, b) => b - a);
  return {
    ...base,
    lengthMm,
    roundOdMm: Math.hypot(widthMm, heightMm),
    widthMm,
    heightMm,
  };
}

export function stockPartOf(input: StockPartInput): StockPartResult {
  const fromCad = measured(input);
  if (fromCad) return { ...fromCad, note: null };
  const version = versionOf(bag(input.machiningStock));
  const why =
    input.machiningStock === undefined
      ? 'its analysis was made before the stock measurement'
      : input.machiningStock === null
        ? 'the cad-engine could not measure its stock'
        : !READABLE_MACHINING_STOCK_VERSIONS.includes(version as string)
          ? `its stock measurement is version ${typeof version === 'string' ? version : 'unknown'}, not ${MACHINING_STOCK_EXTRACTION_VERSION}`
          : 'its stock measurement holds no size';
  return {
    part: fromBox(input),
    faces: NO_STOCK_FACES,
    note: `The stock is sized from the part's bounding box (${why}): the next analysis measures the stock the part is cut from, and it starts by itself.`,
  };
}

const NO_STOCK_LEFT_MM = 1e-6;

export function asSuppliedFaces(
  option: Pick<StockOption, 'form' | 'aMm' | 'bMm' | 'blank'>,
  part: Pick<StockPart, 'roundOdMm' | 'widthMm' | 'heightMm' | 'hexAcrossFlatsMm'>,
  faces: StockFaces,
): { curvedWall: number[]; planarFace: number[] } {
  const none = (stockMm: number | null, partMm: number) =>
    stockMm != null && stockMm - partMm <= NO_STOCK_LEFT_MM;
  const { round, rect, hex } = faces.surface;
  let onStock: StockSurfaceFace[];
  if (option.form === 'round_bar' || option.form === 'round_tube') {
    onStock = none(option.aMm, part.roundOdMm) ? round : [];
  } else if (option.form === 'hex_bar') {
    onStock =
      part.hexAcrossFlatsMm != null && none(option.aMm, part.hexAcrossFlatsMm) ? hex : [];
  } else {
    const plate = option.form === 'plate' || option.form === 'billet';
    const width = none(plate ? option.blank.widthMm : option.aMm, part.widthMm);
    const height = none(
      option.form === 'rectangular_bar' ? option.bMm : option.aMm,
      part.heightMm,
    );
    onStock = rect.filter((f) =>
      f.side === 'w+' || f.side === 'w-'
        ? width
        : f.side === 'h+' || f.side === 'h-'
          ? height
          : false,
    );
  }
  const of = (kind: StockSurfaceFace['kind']) =>
    [...new Set(onStock.filter((f) => f.kind === kind).map((f) => f.faceId))].sort(
      (a, b) => a - b,
    );
  return { curvedWall: of('CurvedWall'), planarFace: of('PlanarFace') };
}
