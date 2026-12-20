import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ComponentInformationView } from '@/components/features/workspace/ComponentInformation';
import { ShownFeature } from '@/components/features/workspace/ShownFeature';
import type { ShownFeatures } from '@/lib/api/cost-studio-turns';

const text = (markup: string) => markup.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
const holes: ShownFeatures = {
  label: 'Simple holes Ø3.2 mm, blind',
  faces: [[1], [2], [3], [4], [5], [6], [7], [8]],
  occurrence: null,
  ids: ['f4'],
};
const nothing = () => undefined;

describe('the Component Information of the preview', () => {
  it('draws each figure under its name, in the order of the Summary tab', () => {
    const out = text(
      renderToStaticMarkup(
        createElement(ComponentInformationView, {
          component: {
            roughMassKg: 1.51,
            finishMassKg: 0.11,
            lengthMm: 83,
            widthMm: 66,
            heightMm: 65,
            surfaceAreaMm2: 19464.77,
            volumeMm3: 38354.17,
          },
        }),
      ),
    );
    expect(out).toBe(
      '|Rough Mass (kg)|1.51|Finish Mass (kg)|0.11|Length (mm)|83.00|Width (mm)|66.00|Height (mm)|65.00|Surface Area (mm^2)|19,464.77|Volume (mm^3)|38,354.17|',
    );
  });

  it('greys a figure the part does not have, and still names it', () => {
    const markup = renderToStaticMarkup(
      createElement(ComponentInformationView, {
        component: {
          roughMassKg: null,
          finishMassKg: 0.11,
          lengthMm: 83,
          widthMm: 66,
          heightMm: 65,
          surfaceAreaMm2: 19464.77,
          volumeMm3: 38354.17,
        },
      }),
    );
    expect(text(markup)).toContain('|Rough Mass (kg)|Not set|Finish Mass (kg)|0.11|');
    expect(markup.match(/text-muted-foreground">Not set</g)).toHaveLength(1);
  });
});

describe('the bar that names what the model lights up', () => {
  const bar = (shown: ShownFeatures | null) =>
    renderToStaticMarkup(createElement(ShownFeature, { shown, onShown: nothing }));

  it('draws nothing while nothing is lit: the list of features is gone from the preview', () => {
    expect(bar(null)).toBe('');
    expect(bar({ label: 'Nothing', faces: [], occurrence: null, ids: [] })).toBe('');
  });

  it('names what is lit, counts its occurrences, and keeps the step and the clear', () => {
    const all = bar(holes);
    expect(text(all)).toContain('|Shown in the model|Simple holes Ø3.2 mm, blind|');
    expect(text(all)).toContain('|All 8|');
    for (const action of ['Previous one', 'Next one', 'Clear the highlight'])
      expect(all).toContain(`aria-label="${action}"`);
    expect(text(bar({ ...holes, occurrence: 2 }))).toContain('|3 of 8|');
  });

  it('has no step for a single occurrence, only the clear', () => {
    const one = bar({
      label: 'Pockets',
      faces: [[9, 10]],
      occurrence: null,
      ids: ['f2'],
    });
    expect(one).not.toContain('aria-label="Next one"');
    expect(one).toContain('aria-label="Clear the highlight"');
  });
});
