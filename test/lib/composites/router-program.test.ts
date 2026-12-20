import { describe, expect, it } from 'vitest';

import { hasCompositeRouterProgram } from '@/lib/composites/router-program';

const laminate = { compositeLaminate: { router: { outline: [] } } };

describe('hasCompositeRouterProgram', () => {
  it('is true for a laminate costed as Composites whose analysis gives its router geometry', () => {
    expect(
      hasCompositeRouterProgram({
        scenarioOverrides: { processGroup: 'Composites' },
        featureGraph: { summary: laminate },
      }),
    ).toBe(true);
  });

  it('is false for another process, or a laminate measured before the router geometry', () => {
    expect(
      hasCompositeRouterProgram({
        scenarioOverrides: { processGroup: 'Stock Machining' },
        featureGraph: { summary: laminate },
      }),
    ).toBe(false);
    expect(
      hasCompositeRouterProgram({
        scenarioOverrides: { processGroup: 'Composites' },
        featureGraph: {
          summary: { compositeLaminate: { extractionVersion: 'composites-3' } },
        },
      }),
    ).toBe(false);
    expect(hasCompositeRouterProgram({})).toBe(false);
  });
});
