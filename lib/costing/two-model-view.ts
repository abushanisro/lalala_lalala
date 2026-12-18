import type { BOMItem, CostSummaryDto } from '@/lib/api/hooks/useBOMItems';
import type { FeatureGraph } from '@/lib/types/manufacturing';

export const TWO_MODEL_PROCESS_GROUP = '2-Model Machining';
export const AS_SUPPLIED_STEP = 'Source Component: As Supplied';

export type SourceComponentSummary = NonNullable<CostSummaryDto['sourceComponent']>;

export function asSuppliedFaceIdsOf(
  cost: Pick<CostSummaryDto, 'sourceComponent'> | null | undefined,
): number[] {
  return cost?.sourceComponent?.asSuppliedFaceIds ?? [];
}

export function isTwoModelPart(
  item: Pick<BOMItem, 'scenarioOverrides'>,
  cost: Pick<CostSummaryDto, 'family'> | null | undefined,
): boolean {
  return (
    item.scenarioOverrides?.processGroup === TWO_MODEL_PROCESS_GROUP ||
    cost?.family === 'two_model'
  );
}

export interface AsSuppliedOccurrence {
  featureId: string;
  featureType: string;
  occurrenceIndex: number;
  faceIds: number[];
}

export function asSuppliedOccurrences(
  fg: Pick<FeatureGraph, 'feature_graph_v2'> | null | undefined,
  asSuppliedFaceIds: readonly number[] | null | undefined,
): AsSuppliedOccurrence[] {
  if (!asSuppliedFaceIds?.length) return [];
  const set = new Set(asSuppliedFaceIds);
  return (fg?.feature_graph_v2?.features ?? []).flatMap((f) =>
    f.occurrences.flatMap((o, i) => {
      const faces = o.face_ids;
      return faces.length > 0 && faces.every((id) => set.has(id))
        ? [
            {
              featureId: f.id,
              featureType: f.feature_type,
              occurrenceIndex: i,
              faceIds: faces,
            },
          ]
        : [];
    }),
  );
}
