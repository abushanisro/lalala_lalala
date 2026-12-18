import { describe, expect, it } from 'vitest';

import type { Entry } from '@/lib/intake/conversation';
import type { IntakeResult } from '@/lib/intake/run';
import { partPagePath, shownPart, workspaceParts } from '@/lib/workspace/workspace';

const result = (id: number, over: Partial<IntakeResult>): Entry => ({
  kind: 'result',
  id,
  result: { projectId: 'P1', bomId: 'B1', parts: [], cadImported: 0, ...over },
});
const said: Entry = { kind: 'say', id: 1, text: 'This is a bracket.' };

describe('workspaceParts', () => {
  it('is empty until the conversation makes a part, and for CAD files alone', () => {
    expect(workspaceParts([])).toEqual([]);
    expect(workspaceParts([said])).toEqual([]);
    expect(workspaceParts([said, result(2, { cadImported: 3 })])).toEqual([]);
  });

  it('gives the parts a build made with where they are, the costed ones first, and leaves out a part that was never created', () => {
    const made = result(2, {
      parts: [
        { file: 'a.png', itemId: 'I1', costed: false, detail: 'Created without a cost.' },
        { file: 'b.png', itemId: null, costed: false, detail: 'Could not be created.' },
        { file: 'c.png', itemId: 'I3', costed: true, detail: 'Costed.' },
      ],
    });
    expect(workspaceParts([said, made])).toEqual([
      {
        itemId: 'I3',
        projectId: 'P1',
        bomId: 'B1',
        file: 'c.png',
        costed: true,
        detail: 'Costed.',
      },
      {
        itemId: 'I1',
        projectId: 'P1',
        bomId: 'B1',
        file: 'a.png',
        costed: false,
        detail: 'Created without a cost.',
      },
    ]);
  });

  it("puts the newest build's parts first, each part once, and comes back the same for a conversation opened again", () => {
    const first = result(2, {
      parts: [{ file: 'a.png', itemId: 'I1', costed: true, detail: '' }],
    });
    const second = result(5, {
      projectId: 'P2',
      bomId: 'B2',
      parts: [
        { file: 'd.png', itemId: 'I4', costed: true, detail: '' },
        { file: 'a.png', itemId: 'I1', costed: true, detail: '' },
      ],
    });
    const restored: Entry = { ...second, restored: true } as Entry;
    expect(
      workspaceParts([first, said, second]).map((p) => [p.itemId, p.projectId]),
    ).toEqual([
      ['I4', 'P2'],
      ['I1', 'P2'],
    ]);
    expect(workspaceParts([first, said, restored])).toEqual(
      workspaceParts([first, said, second]),
    );
  });
});

describe('the part that is shown', () => {
  const parts = workspaceParts([
    result(1, {
      parts: [
        { file: 'a.png', itemId: 'I1', costed: true, detail: '' },
        { file: 'b.png', itemId: 'I2', costed: true, detail: '' },
      ],
    }),
  ]);

  it('is the chosen one while the conversation has it, else the first, and none when there is none', () => {
    expect(shownPart(parts, 'I2')?.itemId).toBe('I2');
    expect(shownPart(parts, null)?.itemId).toBe('I1');
    expect(shownPart(parts, 'gone')?.itemId).toBe('I1');
    expect(shownPart([], 'I1')).toBeNull();
  });

  it("leads to the part's own Manufacturing Intelligence page", () => {
    expect(partPagePath({ projectId: 'P1', bomId: 'B1', itemId: 'I2' })).toBe(
      '/projects/P1/bom/B1/items/I2/manufacturing-intelligence',
    );
  });
});
