import { describe, it, expect } from 'vitest';

import {
  DIM_FONT_PX,
  DIM_ZONE_PX,
  flatPatternFit,
  flatPatternPadPx,
} from '@/lib/geometry/flat-pattern-fit';

const CAP = 0.75;

function edges(fit: ReturnType<typeof flatPatternFit>) {
  const { x, y, w, h } = fit.viewBox;
  return { left: x, top: y, right: x + w, bottom: y + h };
}

describe('flatPatternFit', () => {
  const view = { w: 780, h: 750 };
  const bar = flatPatternFit(376.42, 80, view);

  it('draws the dimension labels at the UI text size when fitted', () => {
    expect(bar.fontMm * bar.pxPerMm).toBeCloseTo(DIM_FONT_PX, 6);
  });

  it('keeps the blank, both dimensions and their labels inside the view box', () => {
    const e = edges(bar);
    expect(bar.up.labelX - CAP * bar.fontMm).toBeGreaterThan(e.left);
    expect(bar.across.labelY).toBeLessThan(e.bottom);
    expect(e.top).toBeLessThan(0);
    expect(e.right).toBeGreaterThan(376.42);
  });

  it('keeps each label clear of its own dimension line', () => {
    expect(bar.across.labelY - CAP * bar.fontMm).toBeGreaterThan(bar.across.lineY);
    expect(bar.up.labelX).toBeLessThan(bar.up.lineX);
  });

  it('pads the drawing evenly on every side', () => {
    const e = edges(bar);
    const pad = flatPatternPadPx(view) / bar.pxPerMm;
    const zone = DIM_ZONE_PX / bar.pxPerMm;
    expect(bar.padMm).toBeCloseTo(pad, 6);
    expect(0 - e.top).toBeCloseTo(pad, 6);
    expect(e.right - 376.42).toBeCloseTo(pad, 6);
    expect(e.bottom - (80 + zone)).toBeCloseTo(pad, 6);
    expect(-zone - e.left).toBeCloseTo(pad, 6);
  });

  it('fills the tighter direction of the view exactly, keeping proportions', () => {
    const scaleX = view.w / bar.viewBox.w;
    const scaleY = view.h / bar.viewBox.h;
    expect(Math.min(scaleX, scaleY)).toBeCloseTo(bar.pxPerMm, 6);
  });

  it('fits a tall part by its height', () => {
    const tall = flatPatternFit(40, 600, view);
    expect(view.h / tall.viewBox.h).toBeCloseTo(tall.pxPerMm, 6);
    expect(view.w / tall.viewBox.w).toBeGreaterThan(tall.pxPerMm);
  });

  it('still lays out before the view has a size', () => {
    const early = flatPatternFit(376.42, 80, null);
    expect(early.pxPerMm).toBeGreaterThan(0);
    expect(early.viewBox.w).toBeGreaterThan(376.42);
    const zero = flatPatternFit(376.42, 80, { w: 0, h: 0 });
    expect(zero.pxPerMm).toBeCloseTo(early.pxPerMm, 6);
  });

  it('leaves no room for dimensions when none are drawn', () => {
    const bare = flatPatternFit(376.42, 80, view, false);
    expect(-bare.viewBox.x).toBeCloseTo(bare.padMm, 6);
  });
});
