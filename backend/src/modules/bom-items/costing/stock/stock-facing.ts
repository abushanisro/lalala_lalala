import type { StockOption, StockPart } from './stock-selection';

export interface StockFacing {
  faces: number;
  lengthMm: number;
  widthMm: number;
  depthMm: number;
  volumeMm3: number;
  basis: string;
}

const NO_STOCK_MM = 0.001;

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function stockFacing(option: StockOption, part: StockPart): StockFacing | null {
  if (
    option.form === 'round_bar' ||
    option.form === 'hex_bar' ||
    option.form === 'round_tube'
  ) {
    const depthMm = option.endAllowanceMm;
    const acrossMm = option.circumscribedMm ?? option.aMm;
    const areaMm2 = option.sectionAreaMm2;
    if (!(depthMm > NO_STOCK_MM) || !(acrossMm > 0) || areaMm2 == null || !(areaMm2 > 0))
      return null;
    return {
      faces: 2,
      lengthMm: acrossMm,
      widthMm: acrossMm,
      depthMm,
      volumeMm3: 2 * areaMm2 * depthMm,
      basis: `the ${option.sizeLabel} piece's two sawn ends, Ø${r3(acrossMm)} mm across its corners, with the ${r3(depthMm)} mm end allowance on each`,
    };
  }
  const isBar = option.form === 'rectangular_bar' || option.form === 'square_bar';
  const thicknessMm = isBar ? (option.bMm ?? option.aMm) : option.blank.thicknessMm;
  const widthMm = isBar ? option.aMm : option.blank.widthMm;
  const lengthMm = option.blank.lengthMm;
  if (thicknessMm == null || widthMm == null || !(lengthMm > 0) || !(widthMm > 0))
    return null;
  const totalMm = thicknessMm - part.heightMm;
  if (!(totalMm / 2 > NO_STOCK_MM)) return null;
  const areaMm2 = option.roughing ? option.roughing.piece.areaMm2 : lengthMm * widthMm;
  return {
    faces: 2,
    lengthMm,
    widthMm,
    depthMm: totalMm / 2,
    volumeMm3: areaMm2 * totalMm,
    basis: `the ${option.sizeLabel} piece's top and bottom, ${r3(lengthMm)} x ${r3(widthMm)} mm, with its ${r3(thicknessMm)} mm thickness less the part's ${r3(part.heightMm)} mm height split between them`,
  };
}
