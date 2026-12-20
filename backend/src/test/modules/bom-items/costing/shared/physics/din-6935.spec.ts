import {
  din6935Allowance,
  din6935Compensation,
  din6935DevelopedLength,
  din6935KFactor,
} from '../../../../../../modules/bom-items/costing/shared/physics/din-6935';

describe('DIN 6935: where the neutral fibre lies', () => {
  it('is (0.65 + 0.5 lg(r/s)) / 2 below r/s 5 and the middle of the sheet from 5 on', () => {
    expect(din6935KFactor(2, 2)).toBeCloseTo(0.325, 6);
    expect(din6935KFactor(4, 2)).toBeCloseTo(0.4002575, 6);
    expect(din6935KFactor(1, 2)).toBeCloseTo(0.2497425, 6);
    expect(din6935KFactor(10, 2)).toBe(0.5);
    expect(din6935KFactor(40, 2)).toBe(0.5);
  });

  it('never leaves the sheet: a sharp corner puts it on the inside face', () => {
    expect(din6935KFactor(0, 2)).toBe(0);
    expect(din6935KFactor(0.01, 2)).toBe(0);
  });
});

describe('DIN 6935: bend allowance and compensation value', () => {
  it('a 90 deg bend at r = s = 2: arc 4.163 mm, v = arc - 2 (r + s)', () => {
    expect(din6935Allowance(90, 2, 2)).toBeCloseTo((Math.PI / 2) * 2.65, 6);
    expect(din6935Compensation(90, 2, 2)).toBeCloseTo((Math.PI / 2) * 2.65 - 8, 6);
  });

  it('an opening over 90 deg measures to the outside sharp: (r + s) tan(angle / 2)', () => {
    const arc = (Math.PI / 4) * 2.65;
    expect(din6935Compensation(45, 2, 2)).toBeCloseTo(
      arc - 2 * 4 * Math.tan(Math.PI / 8),
      6,
    );
  });

  it('a bend under 15 deg needs no compensation', () => {
    expect(din6935Compensation(10, 2, 2)).toBe(0);
  });
});

describe('din6935DevelopedLength', () => {
  const l90 = [{ angleDeg: 90, insideRadiusMm: 2, count: 1 }];
  const expected = 80 + (Math.PI / 2) * 2.65 - 8;

  it('an L of 50 x 30 outside, 2 mm thick, R2', () => {
    const out = din6935DevelopedLength([50, 30], l90, 2, 'outside');
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.lengthMm).toBeCloseTo(expected, 3);
      expect(out.bends[0]).toMatchObject({ kFactor: 0.325, allowanceMm: 4.163 });
    }
  });

  it('gives the same blank from inside sizes and from the straight lengths', () => {
    const inside = din6935DevelopedLength([48, 28], l90, 2, 'inside');
    const tangent = din6935DevelopedLength([46, 26], l90, 2, 'tangent');
    expect(inside.ok && inside.lengthMm).toBeCloseTo(expected, 3);
    expect(tangent.ok && tangent.lengthMm).toBeCloseTo(expected, 3);
  });

  it('a Z of three legs counts each bend', () => {
    const z = din6935DevelopedLength(
      [40, 25, 40],
      [{ angleDeg: 90, insideRadiusMm: 2, count: 2 }],
      2,
      'outside',
    );
    expect(z.ok && z.lengthMm).toBeCloseTo(105 + 2 * ((Math.PI / 2) * 2.65 - 8), 3);
  });

  it('refuses rather than guesses', () => {
    expect(din6935DevelopedLength([50], l90, 2, 'outside')).toEqual({
      ok: false,
      why: '1 straight length was read for 1 bend (a strip with 1 bend has 2)',
    });
    expect(din6935DevelopedLength([50, 30], l90, 0, 'outside').ok).toBe(false);
    expect(din6935DevelopedLength([50, 30], [], 2, 'outside').ok).toBe(false);
    expect(
      din6935DevelopedLength(
        [3, 3],
        [{ angleDeg: 90, insideRadiusMm: 10, count: 1 }],
        2,
        'outside',
      ),
    ).toMatchObject({ ok: false });
  });
});
