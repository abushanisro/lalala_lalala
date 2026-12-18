import { gridNest, type PlateNest } from './plate-nest';
import { grownOutline, type OutlineShape, type PlateOutline } from './plate-outline';
import { virtualPlateNote, type StockOption, type StockPart } from './stock-selection';
import { snapUp, type PreferredSize } from './stock-sizing';

import type { StockReference } from './stock-reference';
import type { SandReference } from '../casting/sand/sand-reference';

export type RoughingTechnique =
  'all_bulk_milling' | 'perimeter_milling_dropoff' | 'plate_cutting_dropoff';
export const ROUGHING_TECHNIQUES: readonly RoughingTechnique[] = [
  'all_bulk_milling',
  'perimeter_milling_dropoff',
  'plate_cutting_dropoff',
];
export const ROUGHING_TECHNIQUE_LABEL: Readonly<Record<RoughingTechnique, string>> = {
  all_bulk_milling: 'All Bulk Milling',
  perimeter_milling_dropoff: 'Perimeter Milling with Drop-off',
  plate_cutting_dropoff: 'Plate Cutting with Drop-off',
};

export function roughingTechniqueOf(
  text: string | null | undefined,
): RoughingTechnique | null {
  const words = (text ?? '').toLowerCase().replace(/[^a-z]+/g, '');
  if (words === 'allbulkmilling') return 'all_bulk_milling';
  if (words === 'perimetermillingwithdropoff') return 'perimeter_milling_dropoff';
  if (words === 'platecuttingwithdropoff') return 'plate_cutting_dropoff';
  return null;
}

export const PLATE_CUT_PROCESSES = [
  'Laser Cut',
  'Plasma Cut',
  'Oxyfuel Cut',
  'Waterjet Cut',
] as const;
export type PlateCutProcess = (typeof PLATE_CUT_PROCESSES)[number];

const PERIMETER_ALLOWANCE_VARIABLE: Readonly<Record<PlateCutProcess, string>> = {
  'Laser Cut': 'defaultLaserPerimeterAllowance',
  'Plasma Cut': 'defaultPlasmaPerimeterAllowance',
  'Oxyfuel Cut': 'defaultOxyFuelPerimeterAllowance',
  'Waterjet Cut': 'defaultWaterjetPerimeterAllowance',
};
export const perimeterAllowanceVariable = (process: PlateCutProcess): string =>
  PERIMETER_ALLOWANCE_VARIABLE[process];

export interface PartSpacingRow {
  process: string;
  thicknessMm: number;
  spacingMm: number;
}

export interface RoughingReference {
  nestedMilledPlate: { lengthMm: number; widthMm: number };
  perimeterAllowanceMm: Readonly<Record<PlateCutProcess, number>>;
  partSpacing: readonly PartSpacingRow[];
}

export function roughingReference(ref: SandReference): {
  reference: RoughingReference | null;
  missing: string[];
} {
  const numbers = [
    'maxPlateLengthForNestedMilledParts',
    'maxPlateWidthForNestedMilledParts',
    ...PLATE_CUT_PROCESSES.map(perimeterAllowanceVariable),
  ];
  const partSpacing = ref
    .table('tblPartSpacing')
    .map((r) => ({
      process: String(r['Process'] ?? '').trim(),
      thicknessMm: Number(r['Thickness (mm)']),
      spacingMm: Number(r['Part Spacing (mm)']),
    }))
    .filter((r) => r.process !== '' && r.thicknessMm > 0 && r.spacingMm >= 0);
  const missing = [
    ...numbers
      .filter((n) => ref.number(n) == null)
      .map((n) => `Stock Machining variable ${n}`),
    ...(partSpacing.length === 0
      ? ['Stock Machining lookup tblPartSpacing (migration 1114)']
      : []),
  ];
  if (missing.length) return { reference: null, missing };
  const allowance = (process: PlateCutProcess) =>
    ref.number(perimeterAllowanceVariable(process))!;
  return {
    reference: {
      nestedMilledPlate: {
        lengthMm: ref.number('maxPlateLengthForNestedMilledParts')!,
        widthMm: ref.number('maxPlateWidthForNestedMilledParts')!,
      },
      perimeterAllowanceMm: {
        'Laser Cut': allowance('Laser Cut'),
        'Plasma Cut': allowance('Plasma Cut'),
        'Oxyfuel Cut': allowance('Oxyfuel Cut'),
        'Waterjet Cut': allowance('Waterjet Cut'),
      },
      partSpacing,
    },
    missing: [],
  };
}

export function partSpacingMm(
  rows: readonly PartSpacingRow[],
  process: string,
  thicknessMm: number,
): number | null {
  const own = rows
    .filter((r) => r.process === process)
    .sort((a, b) => a.thicknessMm - b.thicknessMm);
  return own.find((r) => r.thicknessMm >= thicknessMm - 1e-9)?.spacingMm ?? null;
}

export interface DropoffStock {
  technique: Exclude<RoughingTechnique, 'all_bulk_milling'>;
  process: PlateCutProcess | null;
  plate: { lengthMm: number; widthMm: number; virtual: boolean };
  nest: PlateNest & { gapMm: number; edgeMm: number };
  piece: OutlineShape & { thicknessMm: number; volumeMm3: number };
  cut: { lengthMm: number; pierces: number };
  purchasedVolumeMm3: number;
  utilizationPct: number;
  notes: string[];
}
export type DropoffStockResult = DropoffStock | { unavailable: string };
export const isDropoffStock = (d: DropoffStockResult): d is DropoffStock =>
  !('unavailable' in d);

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const isPlate = (o: StockOption) => o.form === 'plate' || o.form === 'billet';

function outlineMismatch(part: StockPart, outline: PlateOutline): string | null {
  if (Math.abs(outline.thicknessMm - part.heightMm) > 0.01) {
    return (
      `the plate outline was measured across the part's ${r3(outline.thicknessMm)} mm thickness, and the stock model lays the part in the plate on its ` +
      `${r3(part.heightMm)} mm side: the outline is not this plate's`
    );
  }
  return null;
}

const COMPUTED_NEST =
  "The parts are nested as their outlines' rectangles in a grid (the reference's COMPUTED utilisation): nesting the true outlines into " +
  'each other is not built, so a plate may make more parts than is priced.';
const KERF_NOT_USED =
  "The data's kerf multipliers (laserKerf, plasmaKerf, oxyfuelKerf, waterjetKerf) and kerf width limits (kerfWidthMax*) are not used: " +
  'the data gives no formula for them, and tblPartSpacing states the gap between two cut parts.';

function dropoff(
  part: StockPart,
  thicknessMm: number,
  d: Pick<DropoffStock, 'technique' | 'process' | 'plate' | 'nest' | 'cut' | 'notes'> & {
    piece: OutlineShape;
  },
): DropoffStock {
  const volumeMm3 = d.piece.areaMm2 * thicknessMm;
  const purchasedVolumeMm3 =
    (d.plate.lengthMm * d.plate.widthMm * thicknessMm) / d.nest.partsPerPlate;
  return {
    ...d,
    piece: { ...d.piece, thicknessMm, volumeMm3 },
    purchasedVolumeMm3,
    utilizationPct:
      purchasedVolumeMm3 > 0
        ? Math.min(100, (part.volumeMm3 / purchasedVolumeMm3) * 100)
        : 0,
  };
}

export function perimeterMilledStock(input: {
  option: StockOption;
  part: StockPart;
  outline: PlateOutline;
  stock: StockReference;
  reference: RoughingReference;
  cutterDiameterMm: number;
}): DropoffStockResult {
  const { option, part, outline, reference, cutterDiameterMm: d } = input;
  if (!isPlate(option)) return { unavailable: 'the stock is not plate' };
  const mismatch = outlineMismatch(part, outline);
  if (mismatch) return { unavailable: mismatch };
  const plate = {
    lengthMm: Math.min(input.stock.plate.lengthMm, reference.nestedMilledPlate.lengthMm),
    widthMm: Math.min(input.stock.plate.widthMm, reference.nestedMilledPlate.widthMm),
    virtual: false,
  };
  const nest = gridNest(plate, outline.rect, d, d);
  if (nest.partsPerPlate < 1) {
    return {
      unavailable:
        `the part's ${r3(outline.rect.lengthMm)} x ${r3(outline.rect.widthMm)} mm outline with a ${r3(d)} mm cut round it does not fit the ` +
        `${plate.lengthMm} x ${plate.widthMm} mm plate a mill takes (maxPlateLengthForNestedMilledParts x maxPlateWidthForNestedMilledParts)`,
    };
  }
  return dropoff(part, option.aMm, {
    technique: 'perimeter_milling_dropoff',
    process: null,
    plate,
    nest: { ...nest, gapMm: d, edgeMm: d },
    piece: {
      perimeterMm: outline.perimeterMm,
      areaMm2: outline.areaMm2,
      rect: outline.rect,
    },
    cut: { lengthMm: outline.perimeterMm + d, pierces: 1 },
    notes: [
      `Perimeter Milling with Drop-off: the ${plate.lengthMm} x ${plate.widthMm} mm plate is loaded on the mill whole and the mill cuts round each part's outline ` +
        `through its ${r3(option.aMm)} mm thickness; nothing is sawn. ${nest.partsPerPlate} per plate, the ${r3(d)} mm cutter's width between two parts and to the ` +
        "plate's edge.",
      COMPUTED_NEST,
    ],
  });
}

export function plateCutStock(input: {
  option: StockOption;
  part: StockPart;
  outline: PlateOutline;
  stock: StockReference;
  reference: RoughingReference;
  process: PlateCutProcess;
}): DropoffStockResult {
  const { option, part, outline, reference, process } = input;
  if (!isPlate(option)) return { unavailable: 'the stock is not plate' };
  const mismatch = outlineMismatch(part, outline);
  if (mismatch) return { unavailable: mismatch };
  const gapMm = partSpacingMm(reference.partSpacing, process, option.aMm);
  if (gapMm == null)
    return {
      unavailable: `tblPartSpacing lists no ${process} spacing for ${r3(option.aMm)} mm plate`,
    };
  const a = option.allowancePerSideMm;
  const blank = grownOutline(outline, a);
  const standard = gridNest(input.stock.plate, blank.rect, gapMm, 0);
  const virtual = standard.partsPerPlate < 1;
  const plate = virtual
    ? { ...blank.rect, virtual }
    : {
        lengthMm: input.stock.plate.lengthMm,
        widthMm: input.stock.plate.widthMm,
        virtual,
      };
  const nest = virtual
    ? { partsPerPlate: 1, along: 1, across: 1, rotated: false }
    : standard;
  const leadMm = reference.perimeterAllowanceMm[process];
  return dropoff(part, option.aMm, {
    technique: 'plate_cutting_dropoff',
    process,
    plate,
    nest: { ...nest, gapMm, edgeMm: 0 },
    piece: blank,
    cut: { lengthMm: blank.perimeterMm + leadMm, pierces: 1 },
    notes: [
      `Plate Cutting with Drop-off: ${process} cuts the part's outline, with the ${r3(a)} mm stock allowance left on it, out of the ${r3(option.aMm)} mm plate; ` +
        `nothing is sawn. ${
          virtual
            ? `The ${r3(blank.rect.lengthMm)} x ${r3(blank.rect.widthMm)} mm blank is larger than the standard ${input.stock.plate.lengthMm} x ${input.stock.plate.widthMm} mm plate: priced as a plate cut to the blank.`
            : `${nest.partsPerPlate} per ${plate.lengthMm} x ${plate.widthMm} mm plate, ${r3(gapMm)} mm between two parts (tblPartSpacing).`
        } ` +
        `The cut is the grown outline (${r3(blank.perimeterMm)} mm) plus ${leadMm} mm of lead-in and lead-out (${perimeterAllowanceVariable(process)}), from one pierce; ` +
        'the openings through the part are left for the mill.',
      COMPUTED_NEST,
      KERF_NOT_USED,
    ],
  });
}

function thicknessLabel(option: StockOption, sizes: readonly PreferredSize[]): string {
  return (
    (option.snapped ? snapUp(sizes, option.aMm)?.label : null) ?? `${r3(option.aMm)} mm`
  );
}

export function roughedOption(
  option: StockOption,
  d: DropoffStock,
  stock: StockReference,
  sizes: readonly PreferredSize[],
): StockOption {
  const { rect } = d.piece;
  const sawnBlankNote = virtualPlateNote(
    { lengthMm: option.blank.lengthMm, widthMm: option.blank.widthMm ?? 0 },
    stock,
  );
  return {
    ...option,
    sizeLabel: `${thicknessLabel(option, sizes)} plate, ${r3(rect.lengthMm)} x ${r3(rect.widthMm)} mm ${d.technique === 'perimeter_milling_dropoff' ? 'outline' : 'cut blank'}`,
    blank: {
      lengthMm: rect.lengthMm,
      widthMm: rect.widthMm,
      thicknessMm: d.piece.thicknessMm,
      volumeMm3: d.piece.volumeMm3,
    },
    cutWidthMm: d.nest.gapMm,
    stock: {
      lengthMm: d.plate.lengthMm,
      widthMm: d.plate.widthMm,
      partsPerStock: d.nest.partsPerPlate,
      virtual: d.plate.virtual,
    },
    purchasedVolumeMm3: d.purchasedVolumeMm3,
    utilizationPct: d.utilizationPct,
    notes: [...option.notes.filter((n) => n !== sawnBlankNote), ...d.notes],
    roughing: d,
  };
}
