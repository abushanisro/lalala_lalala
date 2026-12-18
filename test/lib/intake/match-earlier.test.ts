import { describe, expect, it } from 'vitest';

import {
  addsToDrawn,
  matchEarlier,
  modelOnlyParts,
  type EarlierPart,
} from '@/lib/intake/plan';

const drawn = (itemId: string, name: string, partNumber: string): EarlierPart => ({
  itemId,
  name,
  partNumber,
  grade: 'Aluminum, ANSI 6061',
  processGroup: 'Machining',
  location: 'India',
  annualVolume: 100,
  productionLifeYears: 3,
});
const models = (...names: string[]) => modelOnlyParts(names, () => true).parts;

describe('matchEarlier', () => {
  it('sets a revision at the end aside, and never takes P1 for P10', () => {
    const earlier = [
      drawn('A', 'Plate', 'XP-P1'),
      drawn('B', 'Cover', 'XP-P10'),
      drawn('C', 'Shaft', 'XP-P11'),
    ];
    const got = matchEarlier(
      models('XP-P10-R2.step', 'XP-P1 rev B.step', 'XP-P11_Rev.03.stp'),
      earlier,
      false,
    );
    expect(got.map((p) => p.earlier?.itemId)).toEqual(['B', 'A', 'C']);
    expect(
      got.every(
        (p) => p.grade === 'Aluminum, ANSI 6061' && p.processGroup === 'Machining',
      ),
    ).toBe(true);
  });

  it('gives each drawn part once, by its name too, and leaves a model of none as it was', () => {
    const earlier = [drawn('A', 'Front Housing', 'FH-7')];
    const got = matchEarlier(
      models('front_housing.step', 'FRONT-HOUSING-copy.step', 'lid.step'),
      earlier,
      true,
    );
    expect(got[0]).toMatchObject({
      name: 'Front Housing',
      earlier: { itemId: 'A', name: 'Front Housing', attach: true },
    });
    expect(got[1]?.earlier).toBeUndefined();
    expect(got[2]).toMatchObject({ name: 'lid', grade: null, processGroup: null });
  });

  it('passes over an uncosted part named as the file for the drawn part it is of', () => {
    const copy = {
      ...drawn('X', 'XP-P01-R2', 'XP-P01-R2-ab12-1'),
      grade: null,
      processGroup: null,
    };
    const got = matchEarlier(
      models('XP-P01-R2.STEP'),
      [copy, drawn('A', 'Ring 1', 'XP-P01')],
      false,
    );
    expect(got[0]).toMatchObject({
      grade: 'Aluminum, ANSI 6061',
      processGroup: 'Machining',
      earlier: { itemId: 'A', name: 'Ring 1' },
    });
  });

  it('keeps a sheet\'s own number ("SPACER-01" is not a revision)', () => {
    const got = matchEarlier(
      models('SPACER-01.step', 'SPACER-02.step'),
      [drawn('B', 'Spacer 2', 'SPACER-02'), drawn('A', 'Spacer 1', 'SPACER-01')],
      false,
    );
    expect(got.map((p) => p.earlier?.itemId)).toEqual(['A', 'B']);
  });
});

describe('addsToDrawn', () => {
  it('is what the person asks when they say to add or match the models to the drawn parts', () => {
    for (const said of [
      'add this 3D also in the 2D',
      'match these models with the drawings',
      'attach to the existing parts',
      'put them in the same BOM',
    ]) {
      expect(addsToDrawn(said)).toBe(true);
    }
  });
  it('is not asked for by other words, or by asking for a separate quote', () => {
    for (const said of [
      'now do same for this new',
      '',
      'quote these 3D models separately from the 2D',
      'cost them in a new BOM, apart from the drawings',
    ]) {
      expect(addsToDrawn(said)).toBe(false);
    }
  });
});
