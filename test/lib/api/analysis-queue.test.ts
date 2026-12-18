import { describe, expect, it } from 'vitest';

import {
  inAnalysisSlot,
  isServerBusy,
  MAX_PARALLEL_ANALYSES,
  startWhenFree,
} from '@/lib/api/analysis-queue';

const busy = (statusCode: number) => Object.assign(new Error('busy'), { statusCode });

describe('inAnalysisSlot', () => {
  it('never runs more than the allowed number at once and finishes every file', async () => {
    let active = 0;
    let peak = 0;
    const gates: (() => void)[] = [];
    const jobs = Array.from({ length: 10 }, () =>
      inAnalysisSlot(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise<void>((resolve) => gates.push(resolve));
        active -= 1;
        return 'done';
      }),
    );
    for (let i = 0; i < 100 && gates.length < 10; i += 1) {
      await Promise.resolve();
      for (let gate = gates.shift(); gate; gate = gates.shift()) gate();
    }
    const results = await Promise.all(jobs);
    expect(results).toEqual(Array(10).fill('done'));
    expect(peak).toBeLessThanOrEqual(MAX_PARALLEL_ANALYSES);
  });

  it('gives the slot back when the work fails', async () => {
    await expect(inAnalysisSlot(() => Promise.reject(new Error('boom')))).rejects.toThrow(
      'boom',
    );
    await expect(inAnalysisSlot(() => Promise.resolve('next'))).resolves.toBe('next');
  });
});

describe('startWhenFree', () => {
  it('starts again after a busy answer and gives the result', async () => {
    let calls = 0;
    const waits: number[] = [];
    const result = await startWhenFree(
      () => {
        calls += 1;
        return calls < 3 ? Promise.reject(busy(429)) : Promise.resolve('job');
      },
      (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    );
    expect(result).toBe('job');
    expect(waits).toEqual([3000, 6000]);
  });

  it('does not retry other errors', async () => {
    let calls = 0;
    await expect(
      startWhenFree(
        () => {
          calls += 1;
          return Promise.reject(busy(400));
        },
        () => Promise.resolve(),
      ),
    ).rejects.toThrow('busy');
    expect(calls).toBe(1);
  });

  it('gives up after the retry limit', async () => {
    await expect(
      startWhenFree(
        () => Promise.reject(busy(503)),
        () => Promise.resolve(),
      ),
    ).rejects.toThrow('busy');
  });

  it('knows which answers mean busy', () => {
    expect([429, 503, 500, 400].map((c) => isServerBusy(busy(c)))).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});
