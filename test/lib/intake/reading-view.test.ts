import { describe, expect, it } from 'vitest';

import { pointsView, readingSections } from '@/lib/intake/reading-view';

describe('the chat layout of a drawing reading', () => {
  it('splits the short form into a title and its points', () => {
    expect(
      pointsView('Housing (H-1)\n- Material: 6061.\n- Size: block 10 × 20 × 30 mm.'),
    ).toEqual({
      title: 'Housing (H-1)',
      bullets: ['Material: 6061.', 'Size: block 10 × 20 × 30 mm.'],
    });
  });

  it('lays the whole reading out in sections', () => {
    const full =
      'This is Housing (H-1). Prismatic block with bored holes. It names no material. Overall: Block 584.2 × 584.2 × 416.56 mm, 29 holes.' +
      ' Tolerances: 1.000 ±.001, Ø1.560 +.020/-.005 (×2), ⊕ Ø.005 A B C (×2); general ISO 2768-mH; .XX ± .01, ANGLES ± 1°. To check: .130 ±.003 (×4), ⌓ .004 A (×2).' +
      ' Not clear to me: Material says SEE NOTES. The .130 ±.003 count is uncertain. Ø.180 hole not listed.';
    const s = readingSections(full);
    expect(s.summary).toEqual([
      'This is Housing (H-1).',
      'Prismatic block with bored holes.',
    ]);
    expect(s.material).toBeNull();
    expect(s.size).toBe('Block 584.2 × 584.2 × 416.56 mm, 29 holes');
    expect(s.tolerances).toEqual([
      '1.000 ±.001',
      'Ø1.560 +.020/-.005 (×2)',
      '⊕ Ø.005 A B C (×2)',
    ]);
    expect(s.general).toBe('ISO 2768-mH; .XX ± .01, ANGLES ± 1°');
    expect(s.toCheck).toEqual(['.130 ±.003 (×4)', '⌓ .004 A (×2)']);
    expect(s.unclear).toEqual([
      'Material says SEE NOTES.',
      'The .130 ±.003 count is uncertain.',
      'Ø.180 hole not listed.',
    ]);
  });

  it('keeps a stated material and a reading with no tolerances', () => {
    const s = readingSections(
      'This is a bracket. Material on the drawing: AISI 304. Overall: Plate 100 × 50 × 3 mm.',
    );
    expect(s.material).toBe('AISI 304');
    expect(s.tolerances).toEqual([]);
    expect(s.general).toBeNull();
    expect(s.unclear).toEqual([]);
  });
});
