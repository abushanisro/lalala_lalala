import {
  allowancePerSideMm,
  barSectionAreaMm2,
  circumscribedDiameterMm,
  partingRingsOf,
  partingWidthMm,
  preferredSizesOf,
  snapUp,
  unitSystemFor,
  type PreferredSize,
  type UnitSystem,
} from '../stock/stock-sizing';

import type { SandReference } from '../casting/sand/sand-reference';

export { barSectionAreaMm2, circumscribedDiameterMm, unitSystemFor };
export type { PreferredSize, UnitSystem };

export type BarForm = 'round' | 'hex' | 'square';

export interface BarSizing {
  percent: number;
  minMm: number;
  maxMm: number;
  snap: boolean;
}

export interface MultiSpindleStockReference {
  sizing: Readonly<Record<BarForm, BarSizing>>;
  facingStockMm: number;
  barLengthMm: number;
  preferredSizes: Readonly<Record<UnitSystem, readonly PreferredSize[]>>;
  partingRings: readonly { diameterMm: number; ringWidthMm: number }[];
}

export interface SelectedBar {
  form: BarForm;
  unitSystem: UnitSystem;
  sizeMm: number;
  sizeLabel: string;
  circumscribedMm: number;
  requiredMm: number;
  allowancePerSideMm: number;
  snapped: boolean;
  sectionAreaMm2: number;
  partingWidthMm: number;
  facingStockMm: number;
  lengthPerPartMm: number;
  barLengthMm: number;
}

const NUMBERS = [
  'percentStockAllowance',
  'minStockAllowance',
  'maxStockAllowance',
  'standardStockLength',
  'hexPercentStockAllowance',
  'hexMinStockWidthAllowance',
  'squarePercentStockAllowance',
  'squareMinStockWidthAllowance',
] as const;
const FLAGS = [
  'snapStockSize',
  'hexSnapStockSize',
  'finishingOnHexStock',
  'finishingOnSquareStock',
] as const;
const TABLES = ['tblPreferredSizes', 'tblPartingRingWidth'] as const;

export function multiSpindleStockReference(ref: SandReference): {
  reference: MultiSpindleStockReference | null;
  missing: string[];
} {
  const flag = (name: string): boolean | null => {
    const t = ref.text(name)?.trim().toLowerCase();
    return t === 'true' ? true : t === 'false' ? false : null;
  };
  const missing = [
    ...NUMBERS.filter((n) => ref.number(n) == null).map(
      (n) => `Multi-Spindle variable ${n}`,
    ),
    ...FLAGS.filter((n) => flag(n) == null).map(
      (n) => `Multi-Spindle variable ${n} (true or false)`,
    ),
    ...TABLES.filter((t) => ref.table(t).length === 0).map(
      (t) => `Multi-Spindle lookup ${t} (migration 787)`,
    ),
  ];
  if (missing.length) return { reference: null, missing };
  const n = (name: (typeof NUMBERS)[number]) => ref.number(name)!;
  const flats = (
    finished: boolean,
    percent: number,
    minMm: number,
    snap: boolean,
  ): BarSizing =>
    finished
      ? { percent, minMm, maxMm: n('maxStockAllowance'), snap }
      : { percent: 0, minMm: 0, maxMm: 0, snap };
  return {
    reference: {
      sizing: {
        round: {
          percent: n('percentStockAllowance'),
          minMm: n('minStockAllowance'),
          maxMm: n('maxStockAllowance'),
          snap: flag('snapStockSize')!,
        },
        hex: flats(
          flag('finishingOnHexStock')!,
          n('hexPercentStockAllowance'),
          n('hexMinStockWidthAllowance'),
          flag('hexSnapStockSize')!,
        ),
        square: flats(
          flag('finishingOnSquareStock')!,
          n('squarePercentStockAllowance'),
          n('squareMinStockWidthAllowance'),
          flag('snapStockSize')!,
        ),
      },
      facingStockMm: n('minStockAllowance'),
      barLengthMm: n('standardStockLength'),
      preferredSizes: {
        US: preferredSizesOf(ref, 'US'),
        metric: preferredSizesOf(ref, 'metric'),
      },
      partingRings: partingRingsOf(ref),
    },
    missing: [],
  };
}

const FORM_NAME: Readonly<Record<BarForm, string>> = {
  round: 'round bar',
  hex: 'hex bar',
  square: 'square bar',
};
const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function selectBar(
  part: { outsideMm: number; form: BarForm; lengthMm: number },
  ref: MultiSpindleStockReference,
  unitSystem: UnitSystem,
): SelectedBar | { missing: string } {
  if (!(part.outsideMm > 0))
    return {
      missing:
        "the part's turned diameter (the part is measured by its analysis, which starts by itself)",
    };
  if (!(part.lengthMm > 0))
    return {
      missing:
        "the part's turned length (the part is measured by its analysis, which starts by itself)",
    };
  const s = ref.sizing[part.form];
  const allowance = allowancePerSideMm(s, part.outsideMm);
  const requiredMm = part.outsideMm + 2 * allowance;
  let sizeMm = requiredMm;
  let label = `${r3(requiredMm)} mm`;
  if (s.snap) {
    const sizes = ref.preferredSizes[unitSystem];
    const size = snapUp(sizes, requiredMm);
    if (!size) {
      return {
        missing: `no ${unitSystem === 'US' ? 'inch' : 'metric'} preferred bar size of at least ${r3(requiredMm)} mm in tblPreferredSizes (largest ${sizes.at(-1)?.sizeMm ?? 0} mm)`,
      };
    }
    sizeMm = size.sizeMm;
    label = size.label;
  }
  const circumscribedMm = circumscribedDiameterMm(part.form, sizeMm);
  const ringWidthMm = partingWidthMm(ref.partingRings, circumscribedMm);
  if (ringWidthMm == null) return { missing: 'tblPartingRingWidth has no rows' };
  return {
    form: part.form,
    unitSystem,
    sizeMm,
    sizeLabel: `${label} ${FORM_NAME[part.form]}`,
    circumscribedMm,
    requiredMm,
    allowancePerSideMm: allowance,
    snapped: s.snap,
    sectionAreaMm2: barSectionAreaMm2(part.form, sizeMm),
    partingWidthMm: ringWidthMm,
    facingStockMm: ref.facingStockMm,
    lengthPerPartMm: part.lengthMm + ringWidthMm + ref.facingStockMm,
    barLengthMm: ref.barLengthMm,
  };
}
