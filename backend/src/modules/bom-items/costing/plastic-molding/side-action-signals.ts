import { ALONG_PULL_MAX_DEG } from './operation/plastic-catalog-operation-resolver';
import type { PlasticFeatureGraph } from './operation/plastic-catalog-operations.service';

export interface SideActionSignals {
  undercutFeatures: number;
  slideBundles: number;
  slideOrLifterBundles: number;
  blocks: { slide: BlockSizes; lifter: BlockSizes; unsized: number };
  maxSlideStrokeMm: number | null;
  maxSlideStrokeBundleId: string | null;
  blockBundleIds: { slide: string[]; lifter: string[] };
}

export type BlockSize = 'small' | 'medium' | 'large';
export type BlockSizes = Record<BlockSize, number>;
const SIZES: ReadonlySet<string> = new Set(['small', 'medium', 'large']);

const HOLES: ReadonlySet<string> = new Set(['SimpleHole', 'MultiStepHole']);

export function sideActionSignals(
  graph: PlasticFeatureGraph | null | undefined,
): SideActionSignals | null {
  if (
    !graph ||
    graph.schema !== 'plastic_feature_graph_v1' ||
    !Array.isArray(graph.items)
  )
    return null;
  if (graph.not_yet_recognized.includes('Void')) return null;
  let undercutFeatures = 0;
  let slideBundles = 0;
  let slideOrLifterBundles = 0;
  const blocks = {
    slide: { small: 0, medium: 0, large: 0 },
    lifter: { small: 0, medium: 0, large: 0 },
    unsized: 0,
  };
  let maxSlideStrokeMm: number | null = null;
  let maxSlideStrokeBundleId: string | null = null;
  const blockBundleIds = { slide: [] as string[], lifter: [] as string[] };
  const sized = (kind: 'slide' | 'lifter', size: unknown, id: unknown) => {
    if (typeof size === 'string' && SIZES.has(size)) {
      blocks[kind][size as BlockSize] += 1;
      if (typeof id === 'string') blockBundleIds[kind].push(id);
    } else blocks.unsized += 1;
  };
  for (const f of graph.items) {
    if (f.feature_type === 'Void' || f.feature_type === 'ComboVoid')
      undercutFeatures += 1;
    else if (
      HOLES.has(f.feature_type) &&
      (f.attributes?.angle_to_pull_deg ?? 0) > ALONG_PULL_MAX_DEG
    )
      undercutFeatures += 1;
    else if (f.feature_type === 'SlideBundle') {
      slideBundles += 1;
      sized('slide', f.attributes?.size_class, f.id);
      const stroke = f.attributes?.stroke_mm;
      if (typeof stroke === 'number' && stroke > 0 && stroke > (maxSlideStrokeMm ?? 0)) {
        maxSlideStrokeMm = stroke;
        maxSlideStrokeBundleId = typeof f.id === 'string' ? f.id : null;
      }
    } else if (f.feature_type === 'LifterBundle') {
      slideOrLifterBundles += 1;
      sized('lifter', f.attributes?.size_class, f.id);
    }
  }
  return {
    undercutFeatures,
    slideBundles,
    slideOrLifterBundles,
    blocks,
    maxSlideStrokeMm,
    maxSlideStrokeBundleId,
    blockBundleIds,
  };
}
