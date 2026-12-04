/**
 * Runs `fn` on every item with at most `limit` of them under way at once (a worker pool over a shared cursor): independent slow calls,
 * such as an AI reading or a parser per drawing, take about the time of the slowest batch instead of the sum of all of them, while the
 * service they call never sees more than `limit` at a time. `fn` handles its own errors; one that throws stops no other item, and the
 * first such error is thrown once every item has run.
 */
export async function forEachPooled<T>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  let failure: { error: unknown } | null = null;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      try {
        await fn(items[index] as T, index);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(Math.floor(limit), items.length)) }, worker));
  if (failure) throw (failure as { error: unknown }).error;
}

/** A pool size from the environment: a whole number from 1 to 16, else the default. */
export function poolSize(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 16 ? n : fallback;
}
