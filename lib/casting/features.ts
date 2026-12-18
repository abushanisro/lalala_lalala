import { DIE_CAST_CATEGORIES } from "@/lib/features/die-casting-feature-tree";

export interface CastingWorkerFeature {
  id: string;
  type: string;
  parent: string | null;
  faces: number[];
  edges: Array<Array<[number, number, number]>>;
  parameters: Record<string, number>;
}

export interface CastingFeatureRow {
  feature: CastingWorkerFeature;
  label: string;
  parent: string | null;
}

export interface CastingTypeGroup {
  type: string;
  rows: CastingFeatureRow[];
}

export interface CastingCategoryGroup {
  key: string;
  label: string;
  types: CastingTypeGroup[];
  count: number;
}

export function groupCastingFeatures(
  features: readonly CastingWorkerFeature[],
): CastingCategoryGroup[] {
  const byType = new Map<string, CastingFeatureRow[]>();
  for (const feature of features) {
    const rows = byType.get(feature.type) ?? [];
    rows.push({ feature, label: feature.id, parent: feature.parent });
    byType.set(feature.type, rows);
  }
  const known = new Set<string>(DIE_CAST_CATEGORIES.flatMap((c) => c.types));
  const groups: CastingCategoryGroup[] = DIE_CAST_CATEGORIES.map((c) => {
    const types = c.types
      .map((type) => ({ type: type as string, rows: byType.get(type) ?? [] }))
      .filter((t) => t.rows.length > 0);
    return {
      key: c.key,
      label: c.label,
      types,
      count: types.reduce((n, t) => n + t.rows.length, 0),
    };
  });
  const other = [...byType.keys()]
    .filter((t) => !known.has(t))
    .map((type) => ({ type, rows: byType.get(type)! }));
  if (other.length > 0)
    groups.push({
      key: "other",
      label: "Other",
      types: other,
      count: other.reduce((n, t) => n + t.rows.length, 0),
    });
  return groups.filter((g) => g.count > 0);
}

export function castingFeatureProperties(
  row: CastingFeatureRow,
): { name: string; value: string }[] {
  const out = [{ name: "Name", value: row.label }];
  if (row.parent) out.push({ name: "Part of", value: row.parent });
  for (const [name, v] of Object.entries(row.feature.parameters)) {
    out.push({ name, value: Number.isInteger(v) ? String(v) : v.toFixed(2) });
  }
  out.push({ name: "Faces", value: String(row.feature.faces.length) });
  return out;
}
