export interface PxSize {
  w: number;
  h: number;
}

export interface FlatPatternFit {
  pxPerMm: number;
  padMm: number;
  fontMm: number;
  arrowMm: number;
  arrowHalfMm: number;
  across: { lineY: number; extFromY: number; extToY: number; labelY: number };
  up: { lineX: number; extFromX: number; extToX: number; labelX: number };
  viewBox: { x: number; y: number; w: number; h: number };
}

export const DIM_FONT_PX = 12;
const LINE_PX = 16;
const GAP_PX = 3;
const OVER_PX = 4;
const TEXT_PX = 5;
const ARROW_PX = 7;
const CAP_HEIGHT = 0.75;
export const DIM_ZONE_PX = LINE_PX + TEXT_PX + DIM_FONT_PX;
const FALLBACK_LONG_SIDE_PX = 480;

export function flatPatternPadPx(view: PxSize | null): number {
  if (!view) return 24;
  return Math.min(32, Math.max(12, Math.min(view.w, view.h) * 0.06));
}

export function flatPatternFit(
  widthMm: number,
  lengthMm: number,
  view: PxSize | null,
  withDimensions = true,
): FlatPatternFit {
  const pad = flatPatternPadPx(view);
  const zone = withDimensions ? DIM_ZONE_PX : 0;
  const room = (px: number, mm: number) => (px - 2 * pad - zone) / mm;
  const fitted =
    view && view.w > 0 && view.h > 0
      ? Math.min(room(view.w, widthMm), room(view.h, lengthMm))
      : 0;
  const pxPerMm =
    fitted > 0 ? fitted : FALLBACK_LONG_SIDE_PX / Math.max(widthMm, lengthMm);
  const mm = (px: number) => px / pxPerMm;
  return {
    pxPerMm,
    padMm: mm(pad),
    fontMm: mm(DIM_FONT_PX),
    arrowMm: mm(ARROW_PX),
    arrowHalfMm: mm(ARROW_PX * 0.35),
    across: {
      lineY: lengthMm + mm(LINE_PX),
      extFromY: lengthMm + mm(GAP_PX),
      extToY: lengthMm + mm(LINE_PX + OVER_PX),
      labelY: lengthMm + mm(LINE_PX + TEXT_PX + CAP_HEIGHT * DIM_FONT_PX),
    },
    up: {
      lineX: -mm(LINE_PX),
      extFromX: -mm(GAP_PX),
      extToX: -mm(LINE_PX + OVER_PX),
      labelX: -mm(LINE_PX + TEXT_PX),
    },
    viewBox: {
      x: -mm(zone + pad),
      y: -mm(pad),
      w: widthMm + mm(zone + 2 * pad),
      h: lengthMm + mm(zone + 2 * pad),
    },
  };
}
