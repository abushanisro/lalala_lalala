import { describe, expect, it } from 'vitest';

import {
  boundDimensionText,
  MAX_DIMENSION_TEXT_CHARS,
} from '@/lib/server/dimension-text-bounds';

describe('boundDimensionText', () => {
  it('keeps an ordinary callout as it is, trimmed', () => {
    expect(boundDimensionText('  ⌀20 +0.10/-0.05 ')).toBe('⌀20 +0.10/-0.05');
  });

  it('cuts a very long run, so the patterns match it in a short time', () => {
    const bounded = boundDimensionText('1'.repeat(200_000) + 'x');
    expect(bounded).toHaveLength(MAX_DIMENSION_TEXT_CHARS);
    const started = Date.now();
    /\d+\.?\d*\s*[+]\s*\d+\.?\d*\s*\/?\s*[-−]\s*\d+\.?\d*/.test(bounded);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
