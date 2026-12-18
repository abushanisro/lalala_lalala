import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const PAGE = readFileSync(
  join(
    __dirname,
    '..',
    '..',
    'app/(dashboard)/projects/[id]/bom/[bomId]/items/[itemId]/manufacturing-intelligence/page.tsx',
  ),
  'utf8',
);

function bodyOf(opening: string): string {
  const start = PAGE.indexOf(opening);
  if (start < 0) throw new Error(`the page has no ${opening}`);
  const end = PAGE.indexOf('\n  };', start);
  return PAGE.slice(start, end);
}

describe('the model lights the latest thing asked for', () => {
  it("gives a tree row's visual first place on the model, which is why the two must clear each other", () => {
    expect(PAGE.replace(/\s+/g, ' ')).toContain(
      'highlightOccurrences={ operationVisual?.highlight ?? selectedV2Feature ?? facesInNoFeatureShown }',
    );
  });

  it("a highlight asked for by a card clears the tree row's visual and its label", () => {
    const handler = bodyOf('const onSelectHighlight = (node: FeatureNodeV2 | null) => {');
    expect(handler).toContain('setOperationVisual(null);');
    expect(handler).toContain('setVizLabel(null);');
    expect(handler).toContain('setSelectedDirectV2Feature(node);');
    expect(handler.indexOf('setOperationVisual(null);')).toBeLessThan(
      handler.indexOf('setSelectedDirectV2Feature(node);'),
    );
  });

  it("a click on a tree row still clears the card's highlight", () => {
    expect(PAGE).toMatch(
      /setSelectedDirectV2Feature\(null\);\s*\n\s*setPickedFeature\(null\);\s*\n\s*setPickedFace\(null\);\s*\n\s*setSelectedNodeId\(node\.id\);/,
    );
  });
});
