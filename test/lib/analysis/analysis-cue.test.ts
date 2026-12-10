import { describe, expect, it } from 'vitest';

import { cueAnalysisStatus, isAnalysisStatusCued } from '@/lib/analysis/analysis-cue';

describe('the analysis status cue', () => {
  it('is on for the cue time after a blocked Apply asks for it, then off', () => {
    cueAnalysisStatus(1_000, 4_000);
    expect(isAnalysisStatusCued(1_000)).toBe(true);
    expect(isAnalysisStatusCued(4_999)).toBe(true);
    expect(isAnalysisStatusCued(5_000)).toBe(false);
  });
});
