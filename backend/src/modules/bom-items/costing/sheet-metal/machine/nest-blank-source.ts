import type { FlatPatternBlank } from './flat-pattern-blanks';

export type NestOutlineSource =
  | 'wire_walk'
  | 'drawing'
  | 'hydroform_blank'
  | 'blank_rectangle'
  | 'part_footprint';

export interface NestHole {
  cxMm: number;
  cyMm: number;
  diameterMm: number;
}

export interface NestBlankChoice {
  outlinePointsMm: number[][];
  holesMm: NestHole[];
  source: NestOutlineSource;
  note: string | null;
  blankIndex: number;
  blankCount: number;
}

export interface NestBlankInput {
  blanks?: readonly FlatPatternBlank[] | undefined;
  blankIndex: number;
  flatOutline?: number[][] | null | undefined;
  flatOutlineFromDrawing?: boolean | undefined;
  flatHoles?: NestHole[] | undefined;
  flatRect?: { lengthMm: number | null; widthMm: number | null } | null | undefined;
  hydroformBlank?:
    | { outline: number[][] | null; lengthMm: number | null; widthMm: number | null }
    | null
    | undefined;
  partSizesMm?: readonly (number | null | undefined)[] | undefined;
  bendCount?: number | null | undefined;
  whyNoOutline: string;
}

const isPolygon = (o: unknown): o is number[][] =>
  Array.isArray(o) &&
  o.length >= 3 &&
  o.every(
    (p) =>
      Array.isArray(p) &&
      p.length === 2 &&
      p.every((v) => typeof v === 'number' && Number.isFinite(v)),
  );
const positive = (v: number | null | undefined): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;
const mm = (v: number) => `${Math.round(v * 10) / 10}`;
const rectangle = (l: number, w: number): number[][] => [
  [0, 0],
  [l, 0],
  [l, w],
  [0, w],
];

export function chooseNestBlank(inp: NestBlankInput): NestBlankChoice | null {
  const rect = (
    l: number | null | undefined,
    w: number | null | undefined,
    what: string,
    blankIndex = 0,
    blankCount = 1,
  ): NestBlankChoice | null =>
    positive(l) && positive(w)
      ? {
          outlinePointsMm: rectangle(Math.max(l, w), Math.min(l, w)),
          holesMm: [],
          source: 'blank_rectangle',
          blankIndex,
          blankCount,
          note: `${inp.whyNoOutline} Nested as ${what}, ${mm(Math.max(l, w))} x ${mm(Math.min(l, w))} mm.`,
        }
      : null;

  if (inp.blanks && inp.blanks.length > 1) {
    const count = inp.blanks.length;
    const index = Math.min(Math.max(0, Math.floor(inp.blankIndex)), count - 1);
    const b = inp.blanks[index];
    if (isPolygon(b.outlinePointsMm)) {
      return {
        outlinePointsMm: b.outlinePointsMm,
        holesMm: b.holesMm.map((h) => ({
          cxMm: h.cx_mm,
          cyMm: h.cy_mm,
          diameterMm: h.diameter_mm,
        })),
        source: 'wire_walk',
        note: null,
        blankIndex: index,
        blankCount: count,
      };
    }
    const r = rect(
      b.boundingLengthMm,
      b.boundingWidthMm,
      `blank ${index + 1}'s rectangle (its outline was not measured)`,
      index,
      count,
    );
    if (r) return r;
  }
  if (inp.hydroformBlank && isPolygon(inp.hydroformBlank.outline)) {
    return {
      outlinePointsMm: inp.hydroformBlank.outline,
      holesMm: [],
      source: 'hydroform_blank',
      note: null,
      blankIndex: 0,
      blankCount: 1,
    };
  }
  if (isPolygon(inp.flatOutline)) {
    return {
      outlinePointsMm: inp.flatOutline,
      holesMm: inp.flatHoles ?? [],
      source: inp.flatOutlineFromDrawing ? 'drawing' : 'wire_walk',
      note: null,
      blankIndex: 0,
      blankCount: 1,
    };
  }
  const blankRect =
    rect(
      inp.hydroformBlank?.lengthMm,
      inp.hydroformBlank?.widthMm,
      "the hydroform blank's rectangle",
    ) ??
    rect(inp.flatRect?.lengthMm, inp.flatRect?.widthMm, "the flat pattern's rectangle");
  if (blankRect) return blankRect;
  const sizes = (inp.partSizesMm ?? []).filter(positive).sort((a, b) => b - a);
  if (inp.bendCount === 0 && sizes.length >= 2) {
    return {
      outlinePointsMm: rectangle(sizes[0], sizes[1]),
      holesMm: [],
      source: 'part_footprint',
      blankIndex: 0,
      blankCount: 1,
      note: `${inp.whyNoOutline} No flat pattern was measured, so the part's footprint, ${mm(sizes[0])} x ${mm(sizes[1])} mm, is nested as an estimate.`,
    };
  }
  return null;
}

export interface GridNest {
  outlinePointsMm: number[][];
  placements: { xMm: number; yMm: number; rotationDeg: number }[];
  partsPerSheet: number;
  utilizationPct: number;
  sheetsRequired: number | null;
  capped: boolean;
}

export const GRID_PLACEMENT_CAP = 5000;

const shoelace = (pts: number[][]) =>
  Math.abs(
    pts.reduce((s, p, i) => {
      const q = pts[(i + 1) % pts.length];
      return s + p[0] * q[1] - q[0] * p[1];
    }, 0),
  ) / 2;

export function gridNest(
  outline: number[][],
  sheetWidthMm: number,
  sheetLengthMm: number,
  kerfMm: number,
  edgeMarginMm: number,
  quantity: number,
): GridNest {
  const xs = outline.map((p) => p[0]);
  const ys = outline.map((p) => p[1]);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  const flat = outline.map((p) => [p[0] - x0, p[1] - y0]);
  const w = Math.max(...xs) - x0;
  const h = Math.max(...ys) - y0;
  const fit = (pw: number, ph: number) => {
    const cols = Math.floor((sheetWidthMm - 2 * edgeMarginMm + kerfMm) / (pw + kerfMm));
    const rows = Math.floor((sheetLengthMm - 2 * edgeMarginMm + kerfMm) / (ph + kerfMm));
    return { cols: Math.max(0, cols), rows: Math.max(0, rows) };
  };
  const upright = fit(w, h);
  const turned = fit(h, w);
  const turn = turned.cols * turned.rows > upright.cols * upright.rows;
  const pts = turn ? flat.map(([x, y]) => [h - y, x]) : flat;
  const [pw, ph] = turn ? [h, w] : [w, h];
  const { cols, rows } = turn ? turned : upright;
  const count = cols * rows;
  const placements: GridNest['placements'] = [];
  for (let r = 0; r < rows && placements.length < GRID_PLACEMENT_CAP; r++) {
    for (let c = 0; c < cols && placements.length < GRID_PLACEMENT_CAP; c++) {
      placements.push({
        xMm: edgeMarginMm + c * (pw + kerfMm),
        yMm: edgeMarginMm + r * (ph + kerfMm),
        rotationDeg: 0,
      });
    }
  }
  const sheetArea = sheetWidthMm * sheetLengthMm;
  return {
    outlinePointsMm: pts,
    placements,
    partsPerSheet: count,
    utilizationPct:
      sheetArea > 0 ? Math.round(((count * shoelace(pts)) / sheetArea) * 10000) / 100 : 0,
    sheetsRequired: count > 0 ? Math.ceil(Math.max(1, quantity) / count) : null,
    capped: count > placements.length,
  };
}
