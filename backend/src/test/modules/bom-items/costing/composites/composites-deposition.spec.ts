import {
  firstOrderSeconds,
  plyAngles,
  plyCourses,
  rampSeconds,
  type DepositionHead,
} from '../../../../../modules/bom-items/costing/composites/composites-deposition';

const TAPE: DepositionHead = {
  bandMm: 300,
  unitMm: 300,
  laydownMmPerS: 1000,
  accelMmPerS2: 0,
  courseEndS: 0,
  turnaroundS: 5,
  minCourseMm: 0,
};
const TOWS: DepositionHead = { ...TAPE, bandMm: 203.2, unitMm: 12.7 };

describe('a ply laid course by course', () => {
  it('a 0° ply 1000 x 300 mm under a 300 mm tape is one 1000 mm course', () => {
    const p = plyCourses(1000, 300, 0, TAPE);
    expect(p.courses).toBe(1);
    expect(p.courseMm).toBeCloseTo(1000, 6);
    expect(p.laidAreaMm2).toBeCloseTo(300_000, 3);
    expect(p.turnaroundS).toBe(0);
  });

  it('the same ply at 90° is four 300 mm courses; the last tape course overhangs by 200 mm, the tows stop at the edge', () => {
    const tape = plyCourses(1000, 300, 90, TAPE);
    expect(tape.courses).toBe(4);
    expect(tape.courseMm).toBeCloseTo(1200, 6);
    expect(tape.laidAreaMm2).toBeCloseTo(4 * 300 * 300, 3);
    expect(tape.turnaroundS).toBe(15);
    const tows = plyCourses(1000, 300, 90, TOWS);
    expect(tows.courses).toBe(5);
    expect(tows.laidAreaMm2).toBeCloseTo(79 * 12.7 * 300, 3);
  });

  it("at 45° the head travels each course's full extent along the fibres, start of its first edge to end of its last", () => {
    const tape = plyCourses(1000, 300, 45, TAPE);
    expect(tape.courses).toBe(4);
    expect(tape.courseMm).toBeCloseTo(512.1 + 724.3 + 531.4 + 30.9, 0);
    expect(tape.turnaroundS).toBe(15);
  });

  it('at 45° the tape is cut at the ply edges by the head knife (no more than the ply), the tows square at each tow end (2% more)', () => {
    const tape = plyCourses(1000, 300, 45, TAPE);
    const tows = plyCourses(1000, 300, 45, TOWS);
    expect(tape.laidAreaMm2 / 300_000).toBeCloseTo(1, 3);
    expect(tows.laidAreaMm2 / 300_000).toBeCloseTo(1.018, 3);
  });

  it('a band, tow or ply of no width plans nothing, never loops', () => {
    for (const bad of [
      plyCourses(1000, 300, 0, { ...TAPE, bandMm: 0 }),
      plyCourses(1000, 300, 0, { ...TAPE, bandMm: -150, unitMm: -150 }),
      plyCourses(1000, 300, 0, { ...TOWS, unitMm: 0 }),
      plyCourses(0, 300, 45, TAPE),
    ])
      expect(bad).toMatchObject({ courses: 0, sec: 0, laidAreaMm2: 0, courseLengthsMm: [] });
  });

  it('a narrow ply: one course, the whole tape width laid for a 31.6 mm ply, the tows only as many as cover it', () => {
    const tape = plyCourses(31.6, 31.6, 0, { ...TAPE, bandMm: 305, unitMm: 305 });
    const tows = plyCourses(31.6, 31.6, 0, TOWS);
    expect(tape.laidAreaMm2).toBeCloseTo(31.6 * 305, 3);
    expect(tows.laidAreaMm2).toBeCloseTo(31.6 * 3 * 12.7, 3);
  });

  it('a course shorter than the head can lay is laid at its minimum length', () => {
    const p = plyCourses(31.6, 31.6, 0, { ...TOWS, minCourseMm: 100 });
    expect(p.courseMm).toBe(100);
    expect(p.laidAreaMm2).toBeCloseTo(100 * 3 * 12.7, 3);
  });

  it('each course ramps up to speed and down: length / speed + speed / acceleration, or 2 sqrt(length / acceleration) when short', () => {
    expect(rampSeconds(1000, 1000, 2000)).toBeCloseTo(1 + 0.5, 9);
    expect(rampSeconds(100, 1000, 2000)).toBeCloseTo(2 * Math.sqrt(100 / 2000), 9);
    expect(rampSeconds(100, 1000, 0)).toBeCloseTo(0.1, 9);
    const p = plyCourses(1000, 300, 90, { ...TAPE, accelMmPerS2: 2000, courseEndS: 3 });
    expect(p.layingS).toBeCloseTo(4 * 2 * Math.sqrt(300 / 2000), 6);
    expect(p.courseEndS).toBe(12);
    expect(p.sec).toBeCloseTo(p.layingS + 12 + 15, 6);
  });
});

describe('the ply angles when the model carries no ply book', () => {
  it('every count from 1 to 200: symmetric about the mid-plane and as many +45° as -45°', () => {
    for (let n = 1; n <= 200; n++) {
      const a = plyAngles(n);
      expect(a).toHaveLength(n);
      expect(a).toEqual([...a].reverse());
      expect(a.filter((x) => x === 45).length).toBe(a.filter((x) => x === -45).length);
    }
  });

  it('5 plies: [45/-45/0]s, the mid-plane ply at 0°', () => {
    expect(plyAngles(5)).toEqual([45, -45, 0, -45, 45]);
  });

  it('12 plies: [0/45/-45/90/0/90]s', () => {
    expect(plyAngles(12)).toEqual([0, 45, -45, 90, 0, 90, 90, 0, 90, -45, 45, 0]);
  });
});

describe('a ply laid by hand, by the first-order law of NASA CR-4737 Table 3-1', () => {
  it('a 1 m² woven ply takes 4.4 min, a 784 mm² one 6.8 s: the time grows with the ply, not by a step per area band', () => {
    expect(firstOrderSeconds(1, 37.1, 0.0856) / 60).toBeCloseTo(4.38, 2);
    expect(firstOrderSeconds(784e-6, 37.1, 0.0856)).toBeCloseTo(6.85, 2);
    expect(firstOrderSeconds(0, 37.1, 0.0856)).toBe(0);
  });
});
