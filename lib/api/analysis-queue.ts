// The server shares its background CAD analysis capacity between organizations: it answers 429 (the organization's share is in use) or
// 503 (the server is full) when a start is refused. A box that takes many files at once must therefore not start them all together.
// This keeps at most `MAX_PARALLEL_ANALYSES` of one browser's analyses running (below the server's default share of 8, which other
// people of the same organization also use), and starts a refused one again after a pause instead of failing the file.

export const MAX_PARALLEL_ANALYSES = 4;
const BUSY_RETRY_BASE_MS = 3000;
const BUSY_RETRIES = 6;

const waiting: (() => void)[] = [];
let running = 0;

async function takeSlot(): Promise<void> {
  if (running < MAX_PARALLEL_ANALYSES) {
    running += 1;
    return;
  }
  await new Promise<void>((resolve) => waiting.push(resolve));
}

function giveSlot(): void {
  const next = waiting.shift();
  if (next) next(); // the slot passes straight to the next file
  else running -= 1;
}

/** Runs `work` when one of this browser's analysis slots is free. */
export async function inAnalysisSlot<T>(work: () => Promise<T>): Promise<T> {
  await takeSlot();
  try {
    return await work();
  } finally {
    giveSlot();
  }
}

/** True for the answers that mean "busy, try again shortly": 429 and 503. */
export function isServerBusy(error: unknown): boolean {
  const status = (error as { statusCode?: number } | null)?.statusCode;
  return status === 429 || status === 503;
}

/** Calls `start`; when the server says it is busy, waits and calls it again (up to BUSY_RETRIES times). */
export async function startWhenFree<T>(start: () => Promise<T>, sleep: (ms: number) => Promise<void>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await start();
    } catch (error) {
      if (!isServerBusy(error) || attempt >= BUSY_RETRIES) throw error;
      await sleep(BUSY_RETRY_BASE_MS * (attempt + 1));
    }
  }
}
