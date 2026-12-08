// Where a feature cut "through" a hollow part stops. A drawing calls a window, an opening or a slot "through" when it breaks into the
// part's cavity (a housing's main bore, a large pocket), not when it runs through the whole block: it is cut through the wall to the
// cavity. Taken through the whole block, it counts the cavity's material a second time: a chamber housing measured from its drawing came
// out three times the mass of the same part's 3D model, and its machining time planned the window through half a metre of air.
//
// The drawing gives no positions, so the cavity is taken centred on its face and the feature centred on its own: the feature breaks into
// the cavity when it fits within the cavity's outline seen from its face. Then:
//   - a feature on a face across the cavity's axis (a window in the side of a bore) is cut through the near wall: half of what the
//     cavity leaves of the part's thickness there;
//   - a feature on the cavity's own axis (an opening in the floor under a bore) is cut through the floor: the thickness less the depth.
// Pure: no I/O.
import type { DrawingFeature, DrawingShape } from './drawing-reading';

type Axis = 'x' | 'y' | 'z';
/** A block's top and bottom are its length x width faces (the height across them), front and back its length x height faces. */
const AXIS_OF: Partial<Record<NonNullable<DrawingFeature['face']>, Axis>> = { top: 'z', bottom: 'z', front: 'y', back: 'y', left: 'x', right: 'x' };

/** How deep a through feature is cut on a hollow part, and why. depthMm 0: it lies inside the cavity, so it takes nothing more out. */
export interface ThroughWall {
  depthMm: number;
  reason: string;
}

interface Cavity {
  index: number;
  axis: Axis;
  /** Its size across its axis: a bore's diameter, a pocket's narrower side (its turn on the face is not known). */
  side: number;
  depth: number;
  label: string;
}

const n = (v: number): string => (Number.isInteger(v) ? String(v) : String(Number(v.toFixed(2))));

/** The through features of a block that break into one of its cavities, by their index in `features`. */
export function throughWalls(shape: DrawingShape, features: readonly DrawingFeature[]): Map<number, ThroughWall> {
  const out = new Map<number, ThroughWall>();
  if (shape.kind !== 'block') return out;
  const thickness: Record<Axis, number> = { x: shape.lengthMm, y: shape.widthMm, z: shape.heightMm };

  // A cavity is a blind bore or pocket the drawing sizes: the largest first, so a feature breaks into the main one.
  const cavities: Cavity[] = features.flatMap((f, index): Cavity[] => {
    const axis = f.face ? AXIS_OF[f.face] : undefined;
    if (!axis || !f.face || f.through || (f.kind !== 'bore' && f.kind !== 'pocket') || f.lengthMm == null || f.widthMm == null || f.depthMm == null) return [];
    const side = Math.min(f.lengthMm, f.widthMm);
    const depth = Math.min(f.depthMm, thickness[axis]);
    if (!(side > 0 && depth > 0 && depth < thickness[axis])) return [];
    const label = f.kind === 'bore' ? `Ø${n(side)} bore` : `${n(Math.max(f.lengthMm, f.widthMm))} × ${n(side)} pocket`;
    return [{ index, axis, side, depth, label: `${label} ${n(depth)} deep from the ${f.face}` }];
  }).sort((a, b) => b.side * b.side * b.depth - a.side * a.side * a.depth);

  features.forEach((f, index) => {
    const axis = f.face ? AXIS_OF[f.face] : undefined;
    if (!f.through || !axis || f.kind === 'other' || f.lengthMm == null || f.widthMm == null) return;
    const [a, b] = [Math.max(f.lengthMm, f.widthMm), Math.min(f.lengthMm, f.widthMm)];
    for (const c of cavities) {
      if (c.index === index) continue;
      const along = c.axis === axis;
      // The cavity's outline seen from the feature's face: its plan from its own axis, else its side by its depth.
      const [p, q] = along ? [c.side, c.side] : [Math.max(c.side, c.depth), Math.min(c.side, c.depth)];
      if (a > p || b > q) continue;
      const wall = Number((along ? thickness[axis] - c.depth : (thickness[axis] - c.side) / 2).toFixed(3));
      const where = along ? `the ${n(Math.max(wall, 0))} mm floor under the ${c.label}` : `the ${n(Math.max(wall, 0))} mm wall to the ${c.label}`;
      out.set(index, {
        depthMm: Math.max(wall, 0),
        reason: wall > 0
          ? `is cut through ${where}, not through the whole ${n(thickness[axis])} mm block: a through cut on a hollow part breaks into its cavity (the cavity and the feature taken centred on their faces).`
          : `lies inside the ${c.label}: it takes nothing more out (the cavity and the feature taken centred on their faces).`,
      });
      return;
    }
  });
  return out;
}
