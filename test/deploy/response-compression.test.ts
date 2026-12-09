import { describe, expect, it } from 'vitest';

import nextConfig from '../../next.config';

// QA BUG-10 (2026-12-03, 2026-12-08): GET /machine-rates/picker is ~2.4 MB of JSON when measured at the API itself. Browsers never
// read it there: every browser call goes through the BFF (/api/v1, lib/api/config.ts), and the Next.js server compresses what it
// sends. Measured on a production build (next build, next start) and the local USA list: 1.21 MB raw, 184 KB gzip, 143 KB brotli.
// The list stays whole on purpose (the process dialog's Process, Category and Machine pickers filter it in the browser), so the
// compression is what keeps it small, and turning it off would put the whole 2.4 MB on every user's connection again.
describe('responses to the browser are compressed', () => {
  it('Next.js compresses what it serves, BFF responses included', () => {
    expect(nextConfig.compress).not.toBe(false);
  });
});
