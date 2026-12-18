export function meshNames(result: unknown): string[] {
  const parts = (
    result as {
      parts?: Array<{ glb?: unknown; casting?: { cores_glb?: unknown } | null }>;
    } | null
  )?.parts;
  if (!Array.isArray(parts)) return [];
  const names = parts
    .flatMap((p) => [p?.glb, p?.casting?.cores_glb])
    .filter(
      (n): n is string =>
        typeof n === 'string' && /^parts\/[A-Za-z0-9._-]+\.glb$/.test(n),
    );
  return [...new Set(names)];
}

export const meshKey = (outputPrefix: string, name: string): string =>
  `${outputPrefix}/${name.replace(/^parts\//, '')}`;
