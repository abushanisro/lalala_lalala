import {
  NOT_A_SHEET_CAUSES,
  NOT_A_SHEET_RATIO,
  sheetShare,
} from '../shared/physics/sheet-share';

export const ROLL_FORM_EXTRACTION_VERSION = 'rf_v4';

type Obj = Readonly<Record<string, unknown>>;

export type RollFormGeometrySummary = Obj;

export const ROLL_FORM_FEATURE_TYPES = [
  'SimpleHole',
  'ComplexHole',
  'Cutout',
  'Lance',
  'Form',
] as const;
export type RollFormFeatureType = (typeof ROLL_FORM_FEATURE_TYPES)[number];

export interface RollFormBend {
  angleDeg: number;
  innerRadiusMm: number | null;
  flangeBeforeMm: number | null;
  level: number | null;
  sharp: boolean;
  direction: 1 | -1 | null;
  faceIds: number[];
}

export interface RollFormTube {
  outerDiameterMm: number | null;
  outerWidthMm: number | null;
  outerHeightMm: number | null;
  wallMm: number | null;
}

export interface RollFormFeature {
  featureType: RollFormFeatureType;
  sizeMm: number | null;
  perimeterMm: number;
  areaMm2: number;
  depthMm: number | null;
  stationMm: number | null;
  faceIds: number[];
}

export interface RollFormEnd {
  end: string;
  kind: string;
  cutPerimeterMm: number | null;
  faceIds: number[];
}

export interface RollFormPart {
  lengthMm: number;
  axisSource: string | null;
  stockFraction: number | null;
  section: {
    heightMm: number;
    widthMm: number;
    areaMm2: number | null;
    perimeterMm: number | null;
    closed: boolean;
    stockForm: string | null;
  };
  tube: RollFormTube | null;
  stripWidthMm: number;
  stripWidthSource: 'neutral fibre' | 'mid-line';
  stripWidthMidMm: number;
  thicknessMm: number;
  bends: RollFormBend[];
  lastFlangeMm: number | null;
  curve: { radiusMm: number; angleDeg: number | null } | null;
  features: RollFormFeature[];
  ends: RollFormEnd[];
  unmeasured: string[];
}

const camel = (k: string) =>
  k.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
const get = (o: Obj | null | undefined, key: string): unknown =>
  o == null ? undefined : (o[key] ?? o[camel(key)]);
const obj = (v: unknown): Obj | null =>
  v != null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null;
const list = (v: unknown): Obj[] =>
  Array.isArray(v) ? v.map(obj).filter((o): o is Obj => o != null) : [];
const num = (v: unknown): number | null =>
  v == null || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v))
    ? null
    : Number(v);
const positive = (v: unknown): number | null => {
  const n = num(v);
  return n != null && n > 0 ? n : null;
};
const nonNegative = (v: unknown): number | null => {
  const n = num(v);
  return n != null && n >= 0 ? n : null;
};
const text = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim() : null;
const faceIds = (v: unknown): number[] =>
  Array.isArray(v) ? v.map(num).filter((n): n is number => n != null && n >= 0) : [];

export const ROLL_FORM_REFRESH =
  'the part is measured for roll forming by its analysis, which starts by itself';
export const NOT_A_PROFILE = 'the part is not a roll formed profile';

export interface RollFormSheetContext {
  partVolumeMm3: number | null;
  flatPatternAreaMm2: number | null;
  bendCount: number | null;
}

export function notAProfileReason(
  sheetThicknessMm: number | null | undefined,
  sheet: RollFormSheetContext | null | undefined,
): string {
  const share = sheet
    ? sheetShare(sheet.partVolumeMm3, sheet.flatPatternAreaMm2, sheetThicknessMm, 'flat')
    : null;
  if (share && share.ratio > NOT_A_SHEET_RATIO)
    return `${NOT_A_PROFILE}: ${share.found}; ${NOT_A_SHEET_CAUSES}`;
  if (sheet?.bendCount === 0)
    return `${NOT_A_PROFILE}: it is flat (no bends), so a roll forming line has nothing to form; a flat part is cut from a blank (Sheet Metal)`;
  return `${NOT_A_PROFILE}: the cad-engine found no cross-section swept along one axis (its bends do not all run one way)`;
}

export function rollFormPart(
  g: RollFormGeometrySummary | null | undefined,
  sheetThicknessMm?: number | null,
  sheet?: RollFormSheetContext | null,
): { part: RollFormPart | null; missing: string[] } {
  if (g === undefined)
    return {
      part: null,
      missing: [`the roll forming measurements: ${ROLL_FORM_REFRESH}`],
    };
  if (g === null)
    return { part: null, missing: [notAProfileReason(sheetThicknessMm, sheet)] };
  const version = get(g, 'extraction_version') ?? get(g, 'version');
  if (version !== ROLL_FORM_EXTRACTION_VERSION)
    return {
      part: null,
      missing: [`the roll forming measurements: ${ROLL_FORM_REFRESH}`],
    };
  const stockFraction = nonNegative(get(g, 'stock_fraction'));
  if (get(g, 'constant_section') === false) {
    const share =
      stockFraction != null
        ? ` (the section holds over ${Math.round(stockFraction * 100)} % of its length)`
        : '';
    return {
      part: null,
      missing: [`${NOT_A_PROFILE}: its cross-section changes along its length${share}`],
    };
  }
  const section = obj(get(g, 'section'));
  const length = positive(get(g, 'length_mm'));
  const mid = positive(get(g, 'strip_width_mm'));
  const neutral = positive(get(g, 'strip_width_neutral_mm'));
  const strip = neutral ?? mid;
  const thickness = positive(get(g, 'thickness_mm')) ?? positive(sheetThicknessMm);
  const height = positive(get(section, 'height_mm'));
  const width = positive(get(section, 'width_mm'));
  if (
    length == null ||
    strip == null ||
    thickness == null ||
    height == null ||
    width == null
  ) {
    const missing = [
      ...(length == null ? ['the length along the profile'] : []),
      ...(strip == null ? ["the strip width (the section's stretch-out)"] : []),
      ...(thickness == null ? ['the sheet thickness'] : []),
      ...(height == null || width == null
        ? ["the cross-section's height and width"]
        : []),
    ];
    return {
      part: null,
      missing: missing.map(
        (m) => `${m}: the cad-engine could not measure it on this part`,
      ),
    };
  }
  const bendsRaw = get(g, 'bends');
  const featuresRaw = get(g, 'features');
  const bends = list(bendsRaw).flatMap((b): RollFormBend[] => {
    const angle = num(get(b, 'angle_deg'));
    if (angle == null || !(Math.abs(angle) > 0)) return [];
    const level = num(get(b, 'level'));
    return [
      {
        angleDeg: Math.abs(angle),
        innerRadiusMm: nonNegative(get(b, 'inner_radius_mm')),
        flangeBeforeMm: nonNegative(get(b, 'flange_before_mm')),
        level: level != null && level >= 1 ? Math.round(level) : null,
        sharp: get(b, 'sharp') === true,
        direction:
          num(get(b, 'direction')) === 1
            ? 1
            : num(get(b, 'direction')) === -1
              ? -1
              : null,
        faceIds: faceIds(get(b, 'face_ids')),
      },
    ];
  });
  const features = list(featuresRaw).flatMap((f): RollFormFeature[] => {
    const type = text(get(f, 'feature_type'));
    if (!type || !(ROLL_FORM_FEATURE_TYPES as readonly string[]).includes(type))
      return [];
    return [
      {
        featureType: type as RollFormFeatureType,
        sizeMm: positive(get(f, 'size_mm')),
        perimeterMm: nonNegative(get(f, 'perimeter_mm')) ?? 0,
        areaMm2: nonNegative(get(f, 'area_mm2')) ?? 0,
        depthMm: nonNegative(get(f, 'depth_mm')),
        stationMm: num(get(f, 'station_mm')),
        faceIds: faceIds(get(f, 'face_ids')),
      },
    ];
  });
  const curve = obj(get(g, 'curve'));
  const radius = positive(get(curve, 'radius_mm'));
  const tube = obj(get(g, 'tube'));
  const od = positive(get(tube, 'outer_diameter_mm'));
  const outerWidth = positive(get(tube, 'outer_width_mm'));
  const outerHeight = positive(get(tube, 'outer_height_mm'));
  return {
    part: {
      lengthMm: length,
      axisSource: text(get(g, 'axis_source')),
      stockFraction,
      section: {
        heightMm: height,
        widthMm: width,
        areaMm2: positive(get(section, 'area_mm2')),
        perimeterMm: positive(get(section, 'perimeter_mm')),
        closed: get(section, 'closed') === true,
        stockForm: text(get(section, 'stock_form')),
      },
      tube:
        tube && (od != null || outerWidth != null || outerHeight != null)
          ? {
              outerDiameterMm: od,
              outerWidthMm: outerWidth ?? od,
              outerHeightMm: outerHeight ?? od,
              wallMm: positive(get(tube, 'wall_mm')),
            }
          : null,
      stripWidthMm: strip,
      stripWidthSource: neutral != null ? 'neutral fibre' : 'mid-line',
      stripWidthMidMm: mid ?? strip,
      thicknessMm: thickness,
      bends,
      lastFlangeMm: nonNegative(get(g, 'last_flange_mm')),
      curve:
        radius != null
          ? { radiusMm: radius, angleDeg: positive(get(curve, 'angle_deg')) }
          : null,
      features,
      ends: list(get(g, 'ends')).map((e) => ({
        end: text(get(e, 'end')) ?? 'end',
        kind: text(get(e, 'kind')) ?? 'square',
        cutPerimeterMm: positive(get(e, 'cut_perimeter_mm')),
        faceIds: faceIds(get(e, 'face_ids')),
      })),
      unmeasured: [
        ...(Array.isArray(bendsRaw)
          ? []
          : [
              'the bends across the strip, so the roll stations are the finishing and lead-in passes only',
            ]),
        ...(Array.isArray(featuresRaw)
          ? []
          : ['the holes and forms in the strip, so none is punched']),
      ],
    },
    missing: [],
  };
}
