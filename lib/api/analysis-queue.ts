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
  if (next) next();
  else running -= 1;
}

export async function inAnalysisSlot<T>(work: () => Promise<T>): Promise<T> {
  await takeSlot();
  try {
    return await work();
  } finally {
    giveSlot();
  }
}

export function isServerBusy(error: unknown): boolean {
  const status = (error as { statusCode?: number } | null)?.statusCode;
  return status === 429 || status === 503;
}

export async function startWhenFree<T>(
  start: () => Promise<T>,
  sleep: (ms: number) => Promise<void>,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await start();
    } catch (error) {
      if (!isServerBusy(error) || attempt >= BUSY_RETRIES) throw error;
      await sleep(BUSY_RETRY_BASE_MS * (attempt + 1));
    }
  }
}
