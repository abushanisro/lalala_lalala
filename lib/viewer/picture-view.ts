// How a picture is looked at in a box: how much it is enlarged and how far it is moved from the middle. At 1 with no move the whole
// picture fits the box. Pure: the component (PictureViewer) only draws the view and turns the wheel, a drag and the buttons into it.

export interface PictureView { scale: number; x: number; y: number }
export interface Size { width: number; height: number }

/** The whole picture, fitted to the box. */
export const FIT: PictureView = { scale: 1, x: 0, y: 0 };
export const MIN_SCALE = 0.25;
export const MAX_SCALE = 8;
/** One press of a zoom button, and one notch of the wheel. */
export const STEP = 1.25;

const held = (value: number, limit: number): number => Math.min(limit, Math.max(-limit, value));

/** The view with the picture kept in sight: it can be moved only as far as its enlarged edges reach, and not at all while it fits. */
export function inSight(view: PictureView, box: Size): PictureView {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale));
  const reach = Math.max(0, scale - 1) / 2;
  return { scale, x: held(view.x, reach * box.width), y: held(view.y, reach * box.height) };
}

/**
 * The view enlarged (factor above 1) or reduced (below 1) about a point of the box, given from the box's middle: what is under that
 * point stays under it, as far as the picture's edges allow. With no point it is about the middle.
 */
export function zoomed(view: PictureView, factor: number, box: Size, about: { x: number; y: number } = { x: 0, y: 0 }): PictureView {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale * factor));
  const grown = scale / view.scale;
  return inSight({ scale, x: about.x - (about.x - view.x) * grown, y: about.y - (about.y - view.y) * grown }, box);
}

/** The view moved by a drag. */
export function moved(view: PictureView, dx: number, dy: number, box: Size): PictureView {
  return inSight({ ...view, x: view.x + dx, y: view.y + dy }, box);
}

/** The enlargement in words: "Fit" for the whole picture, else a percentage of it ("150%", "50%"). */
export function scaleLabel(view: PictureView): string {
  return view.scale === 1 ? "Fit" : `${Math.round(view.scale * 100)}%`;
}
