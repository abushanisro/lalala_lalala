export interface TurnedGroove {
  diameterMm: number | null;
  depthMm: number | null;
  widthMm: number | null;
  grooves: number;
  faceIds: number[];
  featureIds: string[];
  lacks: string[];
}

const positive = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

export function turnedGrooveGroups(
  features: readonly unknown[] | null | undefined,
): TurnedGroove[] {
  const groups = new Map<string, TurnedGroove>();
  const seenFaces = new Map<TurnedGroove, Set<number>>();
  for (const f of (features ?? []) as any[]) {
    if (f?.feature_type !== 'Ring' || f?.variant !== 'groove') continue;
    const diameterMm = positive(f.diameter_mm);
    const occurrences: any[] =
      Array.isArray(f.occurrences) && f.occurrences.length > 0 ? f.occurrences : [{}];
    for (const o of occurrences) {
      const depthMm = positive(o?.depth_mm);
      const widthMm = positive(o?.width_mm);
      const lacks = [
        ...(diameterMm == null ? ['diameter'] : []),
        ...(depthMm == null ? ['depth'] : []),
        ...(widthMm == null ? ['width'] : []),
      ];
      const key = `${diameterMm}|${depthMm}|${widthMm}`;
      const g = groups.get(key) ?? {
        diameterMm,
        depthMm,
        widthMm,
        grooves: 0,
        faceIds: [],
        featureIds: [],
        lacks,
      };
      g.grooves += 1;
      let seen = seenFaces.get(g);
      if (!seen) seenFaces.set(g, (seen = new Set(g.faceIds)));
      for (const id of Array.isArray(o?.face_ids) ? o.face_ids : [])
        if (Number.isInteger(id) && !seen.has(id)) {
          seen.add(id);
          g.faceIds.push(id);
        }
      if (typeof f.id === 'string' && f.id && !g.featureIds.includes(f.id))
        g.featureIds.push(f.id);
      groups.set(key, g);
    }
  }
  return [...groups.values()];
}
