import {
  catalogPairs,
  type CatalogOperation,
} from '../../sheet-metal/operation/catalog-operation-resolver';
import type { PlasticFeature } from './plastic-catalog-operation-resolver';

export const MOLDING_PROCESSES: ReadonlySet<string> = new Set([
  'Injection Molding',
  'Reaction Injection Molding',
  'Structural Foam Molding',
  'Compression Molding',
  'Insert Injection Molding',
  'Multi-Shot Molding',
]);

const TOOLING_FEATURE_TYPES: ReadonlySet<string> = new Set([
  'SlideBundle',
  'LifterBundle',
  'ComboVoid',
]);

export interface ProcessIncompatibility {
  featureType: string;
  variant: string;
  count: number;
  featureIds: string[];
  kind: 'not_in_process_vocabulary' | 'no_operation_can_make';
  reason: string;
}

export interface RouteFeatureRecognition {
  process: string;
  vocabulary: string[];
  recognised: { featureType: string; count: number }[];
  incompatibilities: ProcessIncompatibility[];
  notAssessed: string[];
}

const countOf = (f: PlasticFeature): number =>
  f.attributes?.faces ?? f.attributes?.count ?? Math.max(1, f.occurrences.length);

export function catalogProcessName(raw: string): string | null {
  const [head] = raw.split(':');
  return head && !head.includes('//') ? head.trim() : null;
}

export function resolveRouteFeatureRecognition(input: {
  catalogRaw: readonly string[];
  features: readonly PlasticFeature[];
  notYetRecognized: readonly string[];
  operations: readonly CatalogOperation[];
}): RouteFeatureRecognition | null {
  const process = input.catalogRaw
    .map(catalogProcessName)
    .find((p): p is string => p != null && MOLDING_PROCESSES.has(p));
  if (!process) return null;

  const vocabulary = new Set<string>();
  for (const raw of input.catalogRaw) {
    if (catalogProcessName(raw) !== process) continue;
    const [top, inner] = catalogPairs(raw);
    if (top) vocabulary.add(top.featureType);
    if (top?.featureType === 'Stage' && inner) vocabulary.add(inner.featureType);
  }

  const recognised = new Map<string, number>();
  const incompatibilities: ProcessIncompatibility[] = [];
  for (const f of input.features) {
    if (vocabulary.has(f.feature_type)) {
      recognised.set(f.feature_type, (recognised.get(f.feature_type) ?? 0) + countOf(f));
    } else if (TOOLING_FEATURE_TYPES.has(f.feature_type)) {
      incompatibilities.push({
        featureType: f.feature_type,
        variant: f.variant ?? '',
        count: countOf(f),
        featureIds: [f.id],
        kind: 'not_in_process_vocabulary',
        reason: `The reference lists no ${f.feature_type} for ${process}: this process has no tooling for it, so a part with this feature cannot be made by it as the reference defines the process.`,
      });
    }
  }
  for (const op of input.operations) {
    if (op.status !== 'infeasible') continue;
    incompatibilities.push({
      featureType: op.featureType,
      variant: op.variant,
      count: op.count,
      featureIds: [...op.featureIds],
      kind: 'no_operation_can_make',
      reason: op.reason ?? `No operation of ${process} can make this feature.`,
    });
  }

  return {
    process,
    vocabulary: [...vocabulary].sort(),
    recognised: [...recognised]
      .map(([featureType, count]) => ({ featureType, count }))
      .sort((a, b) => a.featureType.localeCompare(b.featureType)),
    incompatibilities: incompatibilities.sort(
      (a, b) =>
        a.featureType.localeCompare(b.featureType) || a.variant.localeCompare(b.variant),
    ),
    notAssessed: input.notYetRecognized.filter((t) => vocabulary.has(t)).sort(),
  };
}
