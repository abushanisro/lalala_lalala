import { describe, expect, it } from 'vitest';

import { noteGroups, plainNote } from '@/lib/intake/plain-note';

describe("a reader's note, in plain words", () => {
  it('names no field of the reading and no empty value as the reader stores it', () => {
    expect(
      plainNote('tightestToleranceMm is taken from size tolerances (1.000 ±.001).'),
    ).toBe('The tightest tolerance is taken from size tolerances (1.000 ±.001).');
    expect(plainNote('The depths are unclear, so the depth is left null.')).toBe(
      'The depths are unclear, so the depth is left out.',
    );
    expect(plainNote('The counterbore depth is left unknown (null).')).toBe(
      'The counterbore depth is left unknown.',
    );
    expect(
      plainNote('No hole diameter is on the drawing, so the diameter is given as 0.'),
    ).toBe('No hole diameter is on the drawing, so the diameter is left out.');
  });

  it("says a callout's symbols in words, and leaves Ø", () => {
    expect(plainNote('Sheet 2 callout reads ⌴Ø2.3775/2.3755 ↧6.87.')).toBe(
      'Sheet 2 callout reads counterbore Ø2.3775/2.3755 depth 6.87.',
    );
    expect(plainNote('The ⌓ .004 A entries are combined.')).toBe(
      'The profile .004 A entries are combined.',
    );
    expect(plainNote('⌖ Ø.010Ⓜ D')).toBe('position Ø.010 at maximum material D');
  });

  it('leaves a note that has neither as it is', () => {
    expect(plainNote('View and section letters on most sheets are garbled.')).toBe(
      'View and section letters on most sheets are garbled.',
    );
  });
});

describe("the reader's notes in two lists", () => {
  it('puts what the drawing does not give first, and how the rest was read second, each note once', () => {
    const groups = noteGroups([
      'Material and heat treatment say SEE NOTES, but the notes are not on any sheet, so material is not given.',
      'Overall size is read as 23.00 × 23.00 by 16.40 high.',
      'Item 12: the 6X on sheet 9 is on a section view, so its face is unknown.',
      'The Ø1.79 bore is read as drilled from the back (FARSIDE).',
      '2 hole callouts were not usable, so they are left out.',
      'Item 11: no length is in the item list, so the depth is left null.',
    ]);
    expect(groups.missing).toEqual([
      'Material and heat treatment say SEE NOTES, but the notes are not on any sheet, so material is not given.',
      'Item 12: the 6X on sheet 9 is on a section view, so its face is unknown.',
      '2 hole callouts were not usable, so they are left out.',
      'Item 11: no length is in the item list, so the depth is left out.',
    ]);
    expect(groups.assumed).toEqual([
      'Overall size is read as 23.00 × 23.00 by 16.40 high.',
      'The Ø1.79 bore is read as drilled from the back (FARSIDE).',
    ]);
  });
});
