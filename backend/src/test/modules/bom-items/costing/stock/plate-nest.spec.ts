import { gridNest } from '../../../../../modules/bom-items/costing/stock/plate-nest';

const PLATE = { lengthMm: 914.4, widthMm: 457.2 };

describe('gridNest', () => {
  it('fits n parts and n - 1 gaps along a side, with no margin at the edge', () => {
    expect(gridNest(PLATE, { lengthMm: 163.7, widthMm: 46.2 }, 0.889, 0)).toEqual({
      partsPerPlate: 45,
      along: 5,
      across: 9,
      rotated: false,
    });
  });

  it('is the count the sawn blanks of a plate were always nested by', () => {
    const k = 0.889;
    const count = (l: number, w: number) =>
      Math.floor((PLATE.lengthMm + k + 1e-9) / (l + k)) *
      Math.floor((PLATE.widthMm + k + 1e-9) / (w + k));
    for (const [l, w] of [
      [163.7, 46.2],
      [35.4, 26.4],
      [300, 200],
      [914.4, 457.2],
      [457.2, 914.4],
      [915, 10],
      [50, 458],
    ] as const) {
      expect(gridNest(PLATE, { lengthMm: l, widthMm: w }, k, 0).partsPerPlate).toBe(
        Math.max(count(l, w), count(w, l)),
      );
    }
  });

  it("keeps the margin to the plate's edge on both sides", () => {
    expect(gridNest(PLATE, { lengthMm: 159.5, widthMm: 42 }, 10, 10)).toEqual({
      partsPerPlate: 40,
      along: 5,
      across: 8,
      rotated: false,
    });
    const short = { lengthMm: 430, widthMm: 457.2 };
    expect(gridNest(short, { lengthMm: 100, widthMm: 437.2 }, 10, 10)).toEqual({
      partsPerPlate: 3,
      along: 3,
      across: 1,
      rotated: false,
    });
    expect(gridNest(short, { lengthMm: 100, widthMm: 437.3 }, 10, 10).partsPerPlate).toBe(
      0,
    );
    expect(gridNest(short, { lengthMm: 100, widthMm: 437.3 }, 10, 0).partsPerPlate).toBe(
      4,
    );
  });

  it('turns the parts when that makes more of them', () => {
    expect(gridNest(PLATE, { lengthMm: 163.7, widthMm: 46.2 }, 26, 0)).toEqual({
      partsPerPlate: 26,
      along: 13,
      across: 2,
      rotated: true,
    });
  });

  it('makes no part of a rectangle that fits neither way', () => {
    expect(gridNest(PLATE, { lengthMm: 920, widthMm: 100 }, 5, 0).partsPerPlate).toBe(0);
    expect(gridNest(PLATE, { lengthMm: 500, widthMm: 460 }, 5, 0).partsPerPlate).toBe(0);
    expect(gridNest(PLATE, { lengthMm: 900, widthMm: 450 }, 10, 0).partsPerPlate).toBe(1);
    expect(gridNest(PLATE, { lengthMm: 900, widthMm: 450 }, 10, 10).partsPerPlate).toBe(
      0,
    );
  });
});
