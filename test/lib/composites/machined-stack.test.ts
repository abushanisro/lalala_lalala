import { describe, expect, it } from 'vitest';

import { isMachinedFlatStack } from '@/lib/composites/machined-stack';

describe('isMachinedFlatStack', () => {
  it('is a flat stack with material to machine away', () => {
    expect(
      isMachinedFlatStack({
        compositeLaminate: { form: 'flat_stack', stack: { removedVolumeMm3: 4278.6 } },
      }),
    ).toBe(true);
  });

  it('is not a laminate shell, a stack with nothing to remove, or no laminate', () => {
    expect(
      isMachinedFlatStack({ compositeLaminate: { form: 'shell', stack: null } }),
    ).toBe(false);
    expect(
      isMachinedFlatStack({
        compositeLaminate: { form: 'flat_stack', stack: { removedVolumeMm3: 0 } },
      }),
    ).toBe(false);
    expect(isMachinedFlatStack(undefined)).toBe(false);
  });
});
