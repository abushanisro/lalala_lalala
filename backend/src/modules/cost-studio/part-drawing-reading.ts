import type { DrawingReadingView } from '../bom-items/services/feature-tolerance.service';

const where = (source: {
  sheet?: number | null;
  view?: string | null;
}): string | undefined => {
  const parts = [
    source.sheet != null ? `sheet ${source.sheet}` : '',
    source.view ?? '',
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : undefined;
};

export interface PartDrawingReading {
  material: string | null;
  generalTolerance: string | null;
  overallForm: DrawingReadingView['shape'];
  holes: {
    diameterMm: number;
    depthMm: number | null;
    through: boolean;
    count: number;
    thread: string | null;
    face?: string;
    calledOutOn?: string;
  }[];
  holeCount: number;
  threadedHoleCount: number;
  machinedFeatures: {
    kind: string;
    count: number;
    lengthMm: number | null;
    widthMm: number | null;
    depthMm: number | null;
    through: boolean;
    stated: string;
    notReadClearly?: true;
    calledOutOn?: string;
  }[];
  toleranceCount: number;
  notes: string[];
  notReadClearly: string[];
}

export function partDrawingReading(view: DrawingReadingView): PartDrawingReading {
  const holes = view.holes.map((hole) => {
    const on = where(hole);
    return {
      diameterMm: hole.diameterMm,
      depthMm: hole.depthMm,
      through: hole.depthMm === null,
      count: hole.count,
      thread: hole.thread,
      ...(hole.face ? { face: hole.face } : {}),
      ...(on ? { calledOutOn: on } : {}),
    };
  });
  return {
    material: view.material,
    generalTolerance: view.generalTolerance,
    overallForm: view.shape,
    holes,
    holeCount: holes.reduce((sum, hole) => sum + hole.count, 0),
    threadedHoleCount: holes
      .filter((hole) => hole.thread)
      .reduce((sum, hole) => sum + hole.count, 0),
    machinedFeatures: view.features.map((feature) => {
      const on = where(feature);
      return {
        kind: feature.kind,
        count: feature.count,
        lengthMm: feature.lengthMm,
        widthMm: feature.widthMm,
        depthMm: feature.depthMm,
        through: feature.through,
        stated: feature.stated,
        ...(feature.unsure ? { notReadClearly: true as const } : {}),
        ...(on ? { calledOutOn: on } : {}),
      };
    }),
    toleranceCount: view.tolerances.length,
    notes: view.notes,
    notReadClearly: view.unsure,
  };
}
