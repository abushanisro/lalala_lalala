import type { GdtCallout } from '@/lib/api/hooks/useBOMItems';

export interface GdtTreeNode {
  id: string;
  kind: 'feature';
  label: string;
  v2FeatureIds?: string[];
  attrs: { name: string; value: string }[];
}

const SYMBOL_LABEL: Record<string, string> = {
  flatness: 'Flatness',
  straightness: 'Straightness',
  circularity: 'Circularity',
  cylindricity: 'Cylindricity',
  profile_of_line: 'Profile of a Line',
  profile_of_surface: 'Profile of a Surface',
  angularity: 'Angularity',
  perpendicularity: 'Perpendicularity',
  parallelism: 'Parallelism',
  position: 'Position',
  concentricity: 'Concentricity',
  coaxiality: 'Coaxiality',
  symmetry: 'Symmetry',
  circular_runout: 'Circular Runout',
  total_runout: 'Total Runout',
};

function symbolLabel(type: string): string {
  return (
    SYMBOL_LABEL[type] ??
    type
      .split('_')
      .filter(Boolean)
      .map((w) => w[0]!.toUpperCase() + w.slice(1))
      .join(' ')
  );
}

const SOURCE_LABEL: Record<GdtCallout['source'], string> = {
  step_pmi: 'STEP model (semantic PMI)',
  drawing: 'Drawing',
};

export function gdtCalloutNodes(
  idPrefix: string,
  callouts: readonly GdtCallout[],
): GdtTreeNode[] {
  return callouts.map((c, i) => ({
    id: `${idPrefix}_${i}`,
    kind: 'feature',
    label: `${symbolLabel(c.type)} ±${c.toleranceMm}mm${c.datum ? ` (datum ${c.datum})` : ''}`,
    ...(c.faceIds.length > 0 ? { v2FeatureIds: c.faceIds } : {}),
    attrs: [
      { name: 'Tolerance', value: `±${c.toleranceMm} mm` },
      { name: 'Source', value: SOURCE_LABEL[c.source] },
      ...(c.datum ? [{ name: 'Datum', value: c.datum }] : []),
      ...(c.confidence != null
        ? [{ name: 'Confidence', value: `${Math.round(c.confidence * 100)}%` }]
        : []),
      {
        name: 'Highlight',
        value:
          c.faceIds.length > 0
            ? 'Click to highlight the toleranced face'
            : c.source === 'step_pmi'
              ? 'No face link for this callout in the model'
              : 'A drawing callout has no 3D face to highlight',
      },
    ],
  }));
}
