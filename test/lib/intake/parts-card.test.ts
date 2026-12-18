import { describe, expect, it } from 'vitest';

import type { Entry } from '@/lib/intake/conversation';
import { partsCardBom, partsCardStep } from '@/lib/intake/parts-card';
import type { IntakeResult } from '@/lib/intake/run';

const result = (over: Partial<IntakeResult>, id = 9): Entry => ({
  kind: 'result',
  id,
  result: { projectId: 'p', bomId: 'b', parts: [], cadImported: 0, ...over },
});
const step = (id: number, key: string): Entry => ({
  kind: 'step',
  id,
  key,
  title: key,
  state: 'done',
  detail: '',
});

describe("the BOM of the chat's parts card", () => {
  it('is the BOM of a build that costed parts from their drawings, as of one that imported a CAD file', () => {
    const drawing = result({
      parts: [
        {
          file: 'ring.pdf',
          itemId: 'i1',
          costed: true,
          detail: 'Costed from its drawing',
        },
      ],
    });
    expect(partsCardBom([drawing], null)).toEqual({ projectId: 'p', bomId: 'b' });
    expect(partsCardBom([result({ cadImported: 1, bomId: 'cad' })], null)).toEqual({
      projectId: 'p',
      bomId: 'cad',
    });
  });

  it("is the latest such build's, a CAD file being imported now first, and none when no part was made", () => {
    const first = result(
      {
        bomId: 'first',
        parts: [{ file: 'a.pdf', itemId: 'a', costed: true, detail: '' }],
      },
      1,
    );
    const second = result(
      {
        bomId: 'second',
        parts: [{ file: 'b.pdf', itemId: 'b', costed: false, detail: '' }],
      },
      2,
    );
    expect(partsCardBom([first, second], null)?.bomId).toBe('second');
    expect(partsCardBom([first], { projectId: 'p', bomId: 'importing' })?.bomId).toBe(
      'importing',
    );
    expect(
      partsCardBom(
        [result({ parts: [{ file: 'x.pdf', costed: false, detail: 'Not costed' }] })],
        null,
      ),
    ).toBeNull();
  });
});

describe('the step the card stands under', () => {
  it("is the last step of a CAD file's import or of a part made from a drawing, as a build keys them", () => {
    expect(
      partsCardStep([
        step(1, 'make:r1:project'),
        step(2, 'make:r1:part:ring.pdf'),
        step(3, 'make:r1:part:clamp.pdf'),
        step(4, 'make:r1:bom'),
      ]),
    ).toBe(3);
    expect(
      partsCardStep([step(1, 'make:r1:cad:box.step'), step(2, 'read:r1:box.step')]),
    ).toBe(1);
    expect(partsCardStep([step(1, 'read:r1:ring.pdf'), step(2, 'looked:r1:0')])).toBe(-1);
  });
});
