export interface FaceThickness {
  face: number;
  min: number;
}

export interface ThicknessMap {
  colors: Map<number, string>;
  range: { min: number; max: number };
}

export function thicknessColor(t: number, range: { min: number; max: number }): string {
  const span = range.max - range.min;
  const x = span > 0 ? Math.min(1, Math.max(0, (t - range.min) / span)) : 0.5;
  return `hsl(${Math.round(240 * x)}, 80%, 50%)`;
}

export const THICKNESS_RAMP_CSS =
  'linear-gradient(to right, hsl(0,80%,50%), hsl(60,80%,50%), hsl(120,80%,50%), hsl(180,80%,50%), hsl(240,80%,50%))';

export function thicknessMap(faces: readonly FaceThickness[]): ThicknessMap | null {
  const usable = faces.filter((f) => Number.isFinite(f.min) && f.min > 0);
  if (usable.length === 0) return null;
  const range = {
    min: Math.min(...usable.map((f) => f.min)),
    max: Math.max(...usable.map((f) => f.min)),
  };
  return {
    colors: new Map(usable.map((f) => [f.face, thicknessColor(f.min, range)])),
    range,
  };
}
