/**
 * What a part's drawing states, as the chat beside the part reads it: its material, its overall form, every hole callout with its
 * thread and where on the drawing it is called out, its machined features, its tolerances by count, and what the reader could not
 * read clearly. It is the reading kept with the part (feature-tolerance.service.ts drawingReadingView), put in one shape.
 *
 * It answers "is it on the drawing?": a thread, a material, a note. The drawing check (part-drawing-check.ts) compares a drawing
 * with a 3D model and says nothing of a part that has only its drawing.
 *
 * Pure: no engine, no database.
 */
import type { DrawingReadingView } from '../bom-items/services/feature-tolerance.service';

const where = (source: { sheet?: number | null; view?: string | null }): string | undefined => {
  const parts = [source.sheet != null ? `sheet ${source.sheet}` : '', source.view ?? ''].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : undefined;
};

export interface PartDrawingReading {
  material: string | null;
  generalTolerance: string | null;
  overallForm: DrawingReadingView['shape'];
  holes: { diameterMm: number; depthMm: number | null; through: boolean; count: number; thread: string | null; face?: string; calledOutOn?: string }[];
  /** How many holes the drawing calls out, and how many of them carry a thread (a tapped hole or one for a thread insert). */
  holeCount: number;
  threadedHoleCount: number;
  machinedFeatures: { kind: string; count: number; lengthMm: number | null; widthMm: number | null; depthMm: number | null; through: boolean; stated: string; notReadClearly?: true; calledOutOn?: string }[];
  toleranceCount: number;
  notes: string[];
  notReadClearly: string[];
}

export function partDrawingReading(view: DrawingReadingView): PartDrawingReading {
  const holes = view.holes.map(hole => {
    const on = where(hole);
    return {
      diameterMm: hole.diameterMm, depthMm: hole.depthMm, through: hole.depthMm === null, count: hole.count, thread: hole.thread,
      ...(hole.face ? { face: hole.face } : {}), ...(on ? { calledOutOn: on } : {}),
    };
  });
  return {
    material: view.material, generalTolerance: view.generalTolerance, overallForm: view.shape, holes,
    holeCount: holes.reduce((sum, hole) => sum + hole.count, 0),
    threadedHoleCount: holes.filter(hole => hole.thread).reduce((sum, hole) => sum + hole.count, 0),
    machinedFeatures: view.features.map(feature => {
      const on = where(feature);
      return {
        kind: feature.kind, count: feature.count, lengthMm: feature.lengthMm, widthMm: feature.widthMm, depthMm: feature.depthMm, through: feature.through, stated: feature.stated,
        ...(feature.unsure ? { notReadClearly: true as const } : {}), ...(on ? { calledOutOn: on } : {}),
      };
    }),
    toleranceCount: view.tolerances.length, notes: view.notes, notReadClearly: view.unsure,
  };
}
