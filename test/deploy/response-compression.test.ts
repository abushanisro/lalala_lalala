import { describe, expect, it } from 'vitest';

import nextConfig from '../../next.config';

describe('responses to the browser are compressed', () => {
  it('Next.js compresses what it serves, BFF responses included', () => {
    expect(nextConfig.compress).not.toBe(false);
  });
});
