import { gridNest } from './plate-nest';
import {
  allowancePerSideMm,
  barSectionAreaMm2,
  circumscribedDiameterMm,
  partingWidthMm,
  snapUp,
  type PreferredSize,
  type UnitSystem,
} from './stock-sizing';

import type { DropoffStock } from './plate-roughing';
import type { StockReference } from './stock-reference';

export type StockForm =
  | 'round_bar'
  | 'hex_bar'
  | 'rectangular_bar'
  | 'square_bar'
  | 'plate'
  | 'round_tube'
  | 'billet';
export const STOCK_FORMS: readonly StockForm[] = [
  'round_bar',
  'hex_bar',
  'rectangular_bar',
  'square_bar',
  'plate',
  'round_tube',
  'billet',
];
export const STOCK_FORM_LABEL: Readonly<Record<StockForm, string>> = {
  round_bar: 'round bar',
  hex_bar: 'hex bar',
  rectangular_bar: 'rectangular bar',
  square_bar: 'square bar',
  plate: 'plate',
  round_tube: 'round tube',
  billet: 'billet',
};

export interface StockPart {
  source: 'measured' | 'bounding box';
  family: 'milled' | 'turned' | 'mill_turn';
  lengthMm: number;
  roundOdMm: number;
  widthMm: number;
  heightMm: number;
  hexAcrossFlatsMm: number | null;
  boreMm: number | null;
  volumeMm3: number;
}

export interface StockSettings {
  unitSystem: UnitSystem;
  cutOff: 'saw' | 'parting';
  remnantMm: number;
  allowanceMm: number | null;
}

export interface StockAllowance {
  endMm: number;
  widthMm: number;
  heightMm: number;
  setInCostGuide: boolean;
}

export interface StockOption {
  form: StockForm;
  sizeLabel: string;
  aMm: number;
  bMm: number | null;
  requiredAMm: number;
  requiredBMm: number | null;
  requiredLengthMm: number;
  allowance: StockAllowance;
  endAllowanceMm: number;
  sectionAreaMm2: number | null;
  circumscribedMm: number | null;
  blank: {
    lengthMm: number;
    widthMm: number | null;
    thicknessMm: number | null;
    volumeMm3: number;
  };
  cutWidthMm: number;
  stock: {
    lengthMm: number;
    widthMm: number | null;
    partsPerStock: number;
    virtual: boolean;
  };
  purchasedVolumeMm3: number;
  utilizationPct: number;
  saw: { cutAreaMm2: number; widthMm: number; heightMm: number };
  notes: string[];
  roughing?: DropoffStock;
}
export interface StockUnavailable {
  form: StockForm;
  unavailable: string;
}
export type StockOptionResult = StockOption | StockUnavailable;
export const isStockOption = (o: StockOptionResult): o is StockOption =>
  !('unavailable' in o);

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const mm = (n: number) => `${r3(n)} mm`;
const isTurned = (part: StockPart) =>
  part.family === 'turned' || part.family === 'mill_turn';

export function autoStockForm(
  part: StockPart,
  ref: StockReference,
): { form: StockForm; basis: string } {
  if (part.hexAcrossFlatsMm != null)
    return {
      form: 'hex_bar',
      basis: `the part is a hexagon ${mm(part.hexAcrossFlatsMm)} across flats`,
    };
  if (isTurned(part))
    return {
      form: 'round_bar',
      basis: `a turned part, ${mm(part.roundOdMm)} at its largest diameter`,
    };
  const round = (Math.PI / 4) * part.roundOdMm ** 2;
  const rect = part.widthMm * part.heightMm;
  if (round <= rect)
    return {
      form: 'round_bar',
      basis: `a round bar holds the part in less stock (Ø${r3(part.roundOdMm)}) than a ${r3(part.widthMm)} x ${r3(part.heightMm)} mm rectangle`,
    };
  const { triggerWidthMm, triggerHeightOverWidth } = ref.plate;
  if (
    part.widthMm >= triggerWidthMm - 1e-9 &&
    part.heightMm / part.widthMm <= triggerHeightOverWidth + 1e-9
  ) {
    return {
      form: 'plate',
      basis:
        `its ${r3(part.widthMm)} x ${r3(part.heightMm)} mm section is at least minPlateTriggerWidth ${triggerWidthMm} mm wide and no thicker than ` +
        `maxPlateTriggerHeightOverWidth ${triggerHeightOverWidth} of its width`,
    };
  }
  return {
    form: 'rectangular_bar',
    basis: `its section is ${r3(part.widthMm)} x ${r3(part.heightMm)} mm`,
  };
}

function sizedDown(
  limitMm: number,
  sizes: readonly PreferredSize[],
): PreferredSize | null {
  return sizes.filter((s) => s.sizeMm <= limitMm + 1e-9).at(-1) ?? null;
}

const noSize = (
  form: StockForm,
  what: string,
  requiredMm: number,
  settings: StockSettings,
  sizes: readonly PreferredSize[],
): StockUnavailable => ({
  form,
  unavailable: `no ${settings.unitSystem === 'US' ? 'inch' : 'metric'} preferred size of at least ${mm(requiredMm)} for ${what} in tblPreferredSizes (largest ${sizes.at(-1)?.sizeMm ?? 0} mm)`,
});

function fromBar(
  part: StockPart,
  ref: StockReference,
  settings: StockSettings,
  bar: {
    pieceLengthMm: number;
    sectionAreaMm2: number;
    circumscribedMm: number;
    widthMm: number;
    heightMm: number;
  },
):
  | Pick<
      StockOption,
      'blank' | 'cutWidthMm' | 'stock' | 'purchasedVolumeMm3' | 'utilizationPct' | 'saw'
    >
  | { unavailable: string } {
  const blankLengthMm = bar.pieceLengthMm;
  const cutWidthMm =
    settings.cutOff === 'saw'
      ? ref.kerfMm
      : partingWidthMm(ref.partingRings, bar.circumscribedMm);
  if (cutWidthMm == null) return { unavailable: 'tblPartingRingWidth has no rows' };
  const usableMm = ref.barLengthMm - settings.remnantMm;
  if (blankLengthMm + cutWidthMm > usableMm + 1e-9) {
    return {
      unavailable: `the part takes ${mm(blankLengthMm)} of bar; a ${mm(ref.barLengthMm)} bar (standardStockLength) has ${mm(usableMm)} to cut from after its ${mm(settings.remnantMm)} end`,
    };
  }
  const partsPerStock = Math.floor((usableMm + 1e-9) / (blankLengthMm + cutWidthMm));
  const purchasedVolumeMm3 = (bar.sectionAreaMm2 * ref.barLengthMm) / partsPerStock;
  return {
    blank: {
      lengthMm: blankLengthMm,
      widthMm: null,
      thicknessMm: null,
      volumeMm3: bar.sectionAreaMm2 * blankLengthMm,
    },
    cutWidthMm,
    stock: { lengthMm: ref.barLengthMm, widthMm: null, partsPerStock, virtual: false },
    purchasedVolumeMm3,
    utilizationPct:
      purchasedVolumeMm3 > 0
        ? Math.min(100, (part.volumeMm3 / purchasedVolumeMm3) * 100)
        : 0,
    saw: { cutAreaMm2: bar.sectionAreaMm2, widthMm: bar.widthMm, heightMm: bar.heightMm },
  };
}

export function blankSizesMm(
  option: Pick<StockOption, 'blank' | 'saw'>,
): [number, number, number] {
  const { blank, saw } = option;
  return blank.widthMm != null && blank.thicknessMm != null
    ? [blank.lengthMm, blank.widthMm, blank.thicknessMm]
    : [saw.widthMm, saw.heightMm, blank.lengthMm];
}

export function virtualPlateNote(
  blank: { lengthMm: number; widthMm: number },
  ref: StockReference,
): string {
  return `The ${r3(blank.lengthMm)} x ${r3(blank.widthMm)} mm blank is larger than the standard ${ref.plate.lengthMm} x ${ref.plate.widthMm} mm plate: priced as a plate cut to the blank.`;
}

function fromPlate(
  part: StockPart,
  ref: StockReference,
  blank: { lengthMm: number; widthMm: number; thicknessMm: number },
): Pick<
  StockOption,
  | 'blank'
  | 'cutWidthMm'
  | 'stock'
  | 'purchasedVolumeMm3'
  | 'utilizationPct'
  | 'saw'
  | 'notes'
> {
  const k = ref.kerfMm;
  const nested = gridNest(ref.plate, blank, k, 0).partsPerPlate;
  const virtual = nested < 1;
  const stock = virtual
    ? { lengthMm: blank.lengthMm, widthMm: blank.widthMm, partsPerStock: 1, virtual }
    : {
        lengthMm: ref.plate.lengthMm,
        widthMm: ref.plate.widthMm,
        partsPerStock: nested,
        virtual,
      };
  const purchasedVolumeMm3 =
    (stock.lengthMm * stock.widthMm * blank.thicknessMm) / stock.partsPerStock;
  return {
    blank: { ...blank, volumeMm3: blank.lengthMm * blank.widthMm * blank.thicknessMm },
    cutWidthMm: k,
    stock,
    purchasedVolumeMm3,
    utilizationPct:
      purchasedVolumeMm3 > 0
        ? Math.min(100, (part.volumeMm3 / purchasedVolumeMm3) * 100)
        : 0,
    saw: {
      cutAreaMm2: blank.thicknessMm * (blank.lengthMm + blank.widthMm),
      widthMm: Math.min(stock.lengthMm, stock.widthMm),
      heightMm: blank.thicknessMm,
    },
    notes: virtual ? [virtualPlateNote(blank, ref)] : [],
  };
}

export type AllowanceSide = 'endMm' | 'widthMm' | 'heightMm';
export type AllowanceVariable =
  | 'stockLengthWidthAllowance'
  | 'stockThicknessAllowance'
  | 'hexPercentStockAllowance';

export function allowanceVariables(
  form: StockForm,
  part: Pick<StockPart, 'lengthMm' | 'heightMm'>,
): Record<AllowanceSide, AllowanceVariable> {
  if (form === 'round_bar' || form === 'round_tube')
    return {
      endMm: 'stockLengthWidthAllowance',
      widthMm: 'stockThicknessAllowance',
      heightMm: 'stockThicknessAllowance',
    };
  if (form === 'hex_bar')
    return {
      endMm: 'stockLengthWidthAllowance',
      widthMm: 'hexPercentStockAllowance',
      heightMm: 'hexPercentStockAllowance',
    };
  const lengthIsThinnest = part.lengthMm < part.heightMm - 1e-9;
  return {
    endMm: lengthIsThinnest ? 'stockThicknessAllowance' : 'stockLengthWidthAllowance',
    widthMm: 'stockLengthWidthAllowance',
    heightMm: lengthIsThinnest ? 'stockLengthWidthAllowance' : 'stockThicknessAllowance',
  };
}

export function stockAllowance(
  form: StockForm,
  part: StockPart,
  ref: StockReference,
  settings: Pick<StockSettings, 'allowanceMm'>,
): StockAllowance {
  if (settings.allowanceMm != null)
    return {
      endMm: settings.allowanceMm,
      widthMm: settings.allowanceMm,
      heightMm: settings.allowanceMm,
      setInCostGuide: true,
    };
  const variables = allowanceVariables(form, part);
  const value = (name: AllowanceVariable) =>
    name === 'stockLengthWidthAllowance'
      ? ref.allowance.lengthWidthMm
      : name === 'stockThicknessAllowance'
        ? ref.allowance.thicknessMm
        : allowancePerSideMm(ref.hexAllowance, part.hexAcrossFlatsMm ?? part.roundOdMm);
  return {
    endMm: value(variables.endMm),
    widthMm: value(variables.widthMm),
    heightMm: value(variables.heightMm),
    setInCostGuide: false,
  };
}

export function stockOption(
  form: StockForm,
  part: StockPart,
  ref: StockReference,
  settings: StockSettings,
): StockOptionResult {
  const sizes = ref.preferredSizes[settings.unitSystem];
  const allowance = stockAllowance(form, part, ref, settings);
  const overridden =
    settings.allowanceMm != null
      ? [`Stock on each side and each end set in the Cost Guide: ${mm(settings.allowanceMm)}.`]
      : [];
  const requiredLengthMm = part.lengthMm + 2 * allowance.endMm;
  const length = snapUp(sizes, requiredLengthMm);
  const bar = (o: {
    aMm: number;
    bMm: number | null;
    requiredAMm: number;
    requiredBMm: number | null;
    label: string;
    sectionAreaMm2: number;
    circumscribedMm: number;
    widthMm: number;
    heightMm: number;
  }): StockOptionResult => {
    if (!length) return noSize(form, "the piece's length", requiredLengthMm, settings, sizes);
    const cut = fromBar(part, ref, settings, { ...o, pieceLengthMm: length.sizeMm });
    if ('unavailable' in cut) return { form, unavailable: cut.unavailable };
    return {
      form,
      sizeLabel: `${o.label} ${STOCK_FORM_LABEL[form]}`,
      aMm: o.aMm,
      bMm: o.bMm,
      requiredAMm: o.requiredAMm,
      requiredBMm: o.requiredBMm,
      requiredLengthMm,
      allowance,
      endAllowanceMm: (length.sizeMm - part.lengthMm) / 2,
      sectionAreaMm2: o.sectionAreaMm2,
      circumscribedMm: o.circumscribedMm,
      ...cut,
      notes: overridden,
    };
  };

  if (form === 'round_bar' || form === 'round_tube') {
    const required = part.roundOdMm + 2 * allowance.widthMm;
    const od = snapUp(sizes, required);
    if (!od) return noSize(form, 'the diameter', required, settings, sizes);
    if (form === 'round_bar') {
      return bar({
        aMm: od.sizeMm,
        bMm: null,
        requiredAMm: required,
        requiredBMm: null,
        label: od.label,
        sectionAreaMm2: barSectionAreaMm2('round', od.sizeMm),
        circumscribedMm: od.sizeMm,
        widthMm: od.sizeMm,
        heightMm: od.sizeMm,
      });
    }
    if (part.boreMm == null)
      return {
        form,
        unavailable:
          'a tube is stock for a part with a bore through its whole length on its axis; this part has none',
      };
    const boreLimit = part.boreMm - 2 * ref.idTrimAllowanceMm;
    const id = sizedDown(boreLimit, sizes);
    if (!id || id.sizeMm >= od.sizeMm)
      return {
        form,
        unavailable: `no tube bore of at most ${mm(boreLimit)} (the part's ${mm(part.boreMm)} bore less idStockTrimAllowance) in tblPreferredSizes`,
      };
    return bar({
      aMm: od.sizeMm,
      bMm: id.sizeMm,
      requiredAMm: required,
      requiredBMm: boreLimit,
      label: `${od.label} x ${id.label} bore`,
      sectionAreaMm2:
        barSectionAreaMm2('round', od.sizeMm) - barSectionAreaMm2('round', id.sizeMm),
      circumscribedMm: od.sizeMm,
      widthMm: od.sizeMm,
      heightMm: od.sizeMm,
    });
  }

  if (form === 'hex_bar') {
    const required = (part.hexAcrossFlatsMm ?? part.roundOdMm) + 2 * allowance.widthMm;
    const af = snapUp(sizes, required);
    if (!af) return noSize(form, 'the width across flats', required, settings, sizes);
    const corners = circumscribedDiameterMm('hex', af.sizeMm);
    return bar({
      aMm: af.sizeMm,
      bMm: null,
      requiredAMm: required,
      requiredBMm: null,
      label: `${af.label} A/F`,
      sectionAreaMm2: barSectionAreaMm2('hex', af.sizeMm),
      circumscribedMm: corners,
      widthMm: corners,
      heightMm: af.sizeMm,
    });
  }

  const requiredW = part.widthMm + 2 * allowance.widthMm;
  const requiredH = part.heightMm + 2 * allowance.heightMm;

  if (form === 'square_bar') {
    const required = Math.max(requiredW, requiredH);
    const side = snapUp(sizes, required);
    if (!side) return noSize(form, 'the side', required, settings, sizes);
    return bar({
      aMm: side.sizeMm,
      bMm: null,
      requiredAMm: requiredW,
      requiredBMm: requiredH,
      label: `${side.label} x ${side.label}`,
      sectionAreaMm2: barSectionAreaMm2('square', side.sizeMm),
      circumscribedMm: circumscribedDiameterMm('square', side.sizeMm),
      widthMm: side.sizeMm,
      heightMm: side.sizeMm,
    });
  }

  if (form === 'rectangular_bar') {
    const w = snapUp(sizes, requiredW);
    const h = snapUp(sizes, requiredH);
    if (!w) return noSize(form, 'the width', requiredW, settings, sizes);
    if (!h) return noSize(form, 'the height', requiredH, settings, sizes);
    return bar({
      aMm: w.sizeMm,
      bMm: h.sizeMm,
      requiredAMm: requiredW,
      requiredBMm: requiredH,
      label: `${w.label} x ${h.label}`,
      sectionAreaMm2: w.sizeMm * h.sizeMm,
      circumscribedMm: Math.hypot(w.sizeMm, h.sizeMm),
      widthMm: w.sizeMm,
      heightMm: h.sizeMm,
    });
  }

  const thickness = snapUp(sizes, requiredH);
  if (!thickness) return noSize(form, 'the thickness', requiredH, settings, sizes);
  const width = snapUp(sizes, requiredW);
  if (!width) return noSize(form, 'the width', requiredW, settings, sizes);
  if (!length) return noSize(form, 'the length', requiredLengthMm, settings, sizes);
  const blank = {
    lengthMm: length.sizeMm,
    widthMm: width.sizeMm,
    thicknessMm: thickness.sizeMm,
  };
  const cut = fromPlate(part, ref, blank);
  return {
    form,
    sizeLabel:
      form === 'plate'
        ? `${thickness.label} plate, ${length.label} x ${width.label} blank`
        : `${length.label} x ${width.label} x ${thickness.label} billet`,
    aMm: thickness.sizeMm,
    bMm: null,
    requiredAMm: requiredH,
    requiredBMm: requiredW,
    requiredLengthMm,
    allowance,
    endAllowanceMm: (length.sizeMm - part.lengthMm) / 2,
    sectionAreaMm2: null,
    circumscribedMm: null,
    ...cut,
    notes: [...overridden, ...cut.notes],
  };
}

export interface StockSelection {
  chosen: StockOption | null;
  rule: { form: StockForm; basis: string };
  fallback: string | null;
  options: StockOptionResult[];
}

export function selectStock(
  part: StockPart,
  ref: StockReference,
  settings: StockSettings,
  forcedForm: StockForm | null = null,
): StockSelection {
  const options = STOCK_FORMS.map((form) => stockOption(form, part, ref, settings));
  const of = (form: StockForm) => options.find((o) => o.form === form)!;
  const auto = autoStockForm(part, ref);
  const rect = of('rectangular_bar');
  const rule =
    auto.form === 'rectangular_bar' && isStockOption(rect) && rect.aMm === rect.bMm
      ? {
          form: 'square_bar' as const,
          basis: `${auto.basis}; both sides take a ${mm(rect.aMm)} bar`,
        }
      : auto;
  const wanted = forcedForm ?? rule.form;
  const first = of(wanted);
  if (isStockOption(first)) return { chosen: first, rule, fallback: null, options };
  const billet = of('billet');
  const why = `${forcedForm ? "The Cost Guide's" : "The part's"} ${STOCK_FORM_LABEL[wanted]} is not available: ${first.unavailable}.`;
  return isStockOption(billet)
    ? {
        chosen: billet,
        rule,
        fallback: `${why} Priced as a billet cut from plate.`,
        options,
      }
    : {
        chosen: null,
        rule,
        fallback: `${why} A billet is not either: ${billet.unavailable}.`,
        options,
      };
}
