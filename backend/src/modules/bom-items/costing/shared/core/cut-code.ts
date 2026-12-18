export function cutCodeFamilyOf(
  families: ReadonlySet<string>,
  cutCode: number | null,
): string | null {
  if (cutCode == null || !Number.isFinite(cutCode)) return null;
  const family = String(Math.trunc(cutCode));
  return families.has(family) ? family : null;
}

const GENERAL_MATERIAL_GROUPS: ReadonlySet<string> = new Set([
  'Ferrous & Non-Ferrous',
  'Plastic & Rubber',
]);

export function preferredCutCode(
  rows: readonly { cutCode: number | null; group: string | null }[],
): number | null {
  const coded = rows.filter(
    (r): r is { cutCode: number; group: string | null } =>
      r.cutCode != null && Number.isFinite(r.cutCode),
  );
  const general = coded.find(
    (r) => r.group != null && GENERAL_MATERIAL_GROUPS.has(r.group),
  );
  if (general) return general.cutCode;
  const byFamily = new Map<number, number[]>();
  for (const r of coded)
    byFamily.set(Math.trunc(r.cutCode), [
      ...(byFamily.get(Math.trunc(r.cutCode)) ?? []),
      r.cutCode,
    ]);
  const best = [...byFamily.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0] - b[0])
    .at(0);
  return best ? Math.min(...best[1]) : null;
}
