import type { FeatureNodeV2 } from '@/lib/types/manufacturing';
import { groupFeaturesByType } from './machining-feature-tree';

export interface GeometryFeatureRow {
  label: string;
  count: number;
  feature: FeatureNodeV2;
}

export interface GeometryFeatureGroup {
  type: string;
  label: string;
  count: number;
  rows: GeometryFeatureRow[];
}

export function featureTypeLabel(type: string): string {
  const words = type
    .replace(/V\d+$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase();
  if (!words) return type;
  const plural = /(s|x|z|ch|sh)$/.test(words) ? `${words}es` : `${words}s`;
  return plural.charAt(0).toUpperCase() + plural.slice(1);
}

const positive = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;

function sizeLabel(f: FeatureNodeV2): string | null {
  const diameter = positive(f.diameter_mm);
  const radius = positive(
    (f.occurrences[0] as { radius_mm?: unknown } | undefined)?.radius_mm,
  );
  if (radius != null) return `R${radius.toFixed(1)} mm`;
  return diameter != null ? `Ø${diameter.toFixed(1)} mm` : null;
}

export function geometryFeatureGroups(
  features: readonly FeatureNodeV2[],
): GeometryFeatureGroup[] {
  return groupFeaturesByType(features.filter((f) => f.occurrences.length > 0)).map(
    (g) => ({
      type: g.type,
      label: featureTypeLabel(g.type),
      count: g.occurrenceCount,
      rows: g.variants.flatMap((v) =>
        v.features.map((feature) => {
          const size = sizeLabel(feature);
          const variant = v.variant === 'default' ? null : v.variant;
          return {
            label: [size, variant].filter(Boolean).join(' · ') || 'default',
            count: feature.occurrences.length,
            feature,
          };
        }),
      ),
    }),
  );
}

export function featureCountSummary(features: readonly FeatureNodeV2[]): string[] {
  return geometryFeatureGroups(features)
    .sort((a, b) => b.count - a.count)
    .map((g) => `${g.count} ${g.label.toLowerCase()}`);
}
