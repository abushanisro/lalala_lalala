import { createHash } from 'crypto';

export function stableFaceHash(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

function candidateHashes(key: string): string[] {
  const parts = key.split('|');
  let keys: string[][] = [[]];
  for (const p of parts) {
    const options = p === '0.000' || p === '-0.000' ? ['0.000', '-0.000'] : [p];
    keys = keys.flatMap((k) => options.map((o) => [...k, o]));
  }
  return keys.map((k) => stableFaceHash(k.join('|')));
}

export function castingFaceBridge(
  faceKeys: readonly string[] | null | undefined,
  stableFaceIds: Readonly<Record<string, string>> | null | undefined,
): Map<number, number> | null {
  if (!faceKeys?.length || !stableFaceIds || Object.keys(stableFaceIds).length === 0)
    return null;
  const cadByHash = new Map<string, number[]>();
  for (const [id, hash] of Object.entries(stableFaceIds)) {
    const n = Number(id);
    if (Number.isInteger(n)) cadByHash.set(hash, [...(cadByHash.get(hash) ?? []), n]);
  }
  const candidates = faceKeys.map((k) => {
    const ids = new Set(candidateHashes(k).flatMap((h) => cadByHash.get(h) ?? []));
    return ids.size === 1 ? [...ids][0]! : null;
  });
  const claims = new Map<number, number>();
  for (const c of candidates) if (c != null) claims.set(c, (claims.get(c) ?? 0) + 1);
  const out = new Map<number, number>();
  candidates.forEach((c, i) => {
    if (c != null && claims.get(c) === 1) out.set(i, c);
  });
  return out;
}

export interface WorkerFeature {
  id: string;
  type: string;
  parent: string | null;
  faces: readonly number[];
  edgeFaces: readonly number[];
}

function workerFacesOf(
  id: string,
  all: readonly WorkerFeature[],
  childrenOf: Map<string, WorkerFeature[]>,
): number[] {
  const f = all.find((x) => x.id === id);
  if (!f) return [];
  const out = new Set<number>([...f.faces, ...f.edgeFaces]);
  for (const c of childrenOf.get(id) ?? [])
    for (const n of workerFacesOf(c.id, all, childrenOf)) out.add(n);
  return [...out];
}

export interface FeatureCadFaces {
  faces: number[];
  childFaces: Record<string, number[]>;
}

export function featureCadFaces(
  features: readonly WorkerFeature[],
  bridge: ReadonlyMap<number, number>,
): { byFeature: Map<string, FeatureCadFaces>; used: number; matched: number } {
  const childrenOf = new Map<string, WorkerFeature[]>();
  for (const f of features)
    if (f.parent) childrenOf.set(f.parent, [...(childrenOf.get(f.parent) ?? []), f]);
  const toCad = (faces: readonly number[]) =>
    [
      ...new Set(faces.map((n) => bridge.get(n)).filter((n): n is number => n != null)),
    ].sort((a, b) => a - b);
  const byFeature = new Map<string, FeatureCadFaces>();
  const used = new Set<number>();
  for (const f of features) {
    const own = workerFacesOf(f.id, features, childrenOf);
    own.forEach((n) => used.add(n));
    const faces = toCad(own);
    if (faces.length === 0) continue;
    const workerByType = new Map<string, number[]>();
    const walk = (id: string) => {
      for (const c of childrenOf.get(id) ?? []) {
        workerByType.set(c.type, [
          ...(workerByType.get(c.type) ?? []),
          ...workerFacesOf(c.id, features, childrenOf),
        ]);
        walk(c.id);
      }
    };
    walk(f.id);
    const childFaces: Record<string, number[]> = {};
    for (const [type, ws] of workerByType) {
      const cad = toCad(ws);
      if (cad.length > 0) childFaces[type] = cad;
    }
    byFeature.set(f.id, { faces, childFaces });
  }
  const matched = [...used].filter((n) => bridge.has(n)).length;
  return { byFeature, used: used.size, matched };
}
