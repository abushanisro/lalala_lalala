export interface PictureView {
  scale: number;
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}

export const FIT: PictureView = { scale: 1, x: 0, y: 0 };
export const MIN_SCALE = 0.25;
export const MAX_SCALE = 8;
export const STEP = 1.25;

const held = (value: number, limit: number): number =>
  Math.min(limit, Math.max(-limit, value));

export function inSight(view: PictureView, box: Size): PictureView {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale));
  const reach = Math.max(0, scale - 1) / 2;
  return {
    scale,
    x: held(view.x, reach * box.width),
    y: held(view.y, reach * box.height),
  };
}

export function zoomed(
  view: PictureView,
  factor: number,
  box: Size,
  about: { x: number; y: number } = { x: 0, y: 0 },
): PictureView {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale * factor));
  const grown = scale / view.scale;
  return inSight(
    {
      scale,
      x: about.x - (about.x - view.x) * grown,
      y: about.y - (about.y - view.y) * grown,
    },
    box,
  );
}

export function moved(view: PictureView, dx: number, dy: number, box: Size): PictureView {
  return inSight({ ...view, x: view.x + dx, y: view.y + dy }, box);
}

export function scaleLabel(view: PictureView): string {
  return view.scale === 1 ? 'Fit' : `${Math.round(view.scale * 100)}%`;
}
