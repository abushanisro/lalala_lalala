import {
  passPlan,
  surfaceGrindTime,
  traverseGrindTime,
} from '../../../../../../modules/bom-items/costing/machining/operation/grinding-time';

describe('grinding time as the grinder runs it', () => {
  it('plans rough passes to the finish stock, whole finish passes through it, then spark-out', () => {
    expect(passPlan(0.2, 0.05, 0.01, 2)).toEqual({
      finishStockMm: 0.01,
      roughPasses: 4,
      finishPasses: 1,
      sparkOutPasses: 2,
    });
    expect(passPlan(0.16, 0.05, 0.01, 0).roughPasses).toBe(3);
    expect(passPlan(0.005, 0.05, 0.01, 1)).toEqual({
      finishStockMm: 0.005,
      roughPasses: 0,
      finishPasses: 1,
      sparkOutPasses: 1,
    });
  });

  it('surface: levels x strokes across face and wheel x a stroke past both ends', () => {
    const t = surfaceGrindTime({
      lengthMm: 100,
      widthMm: 40,
      stockMm: 0.2,
      roughDownfeedMm: 0.05,
      finishDownfeedMm: 0.01,
      crossfeedMm: 15,
      tableSpeedMMin: 18,
      wheelWidthMm: 20,
      overtravelMm: 10,
      sparkOutPasses: 2,
    });
    expect(t.levels).toBe(4 + 1 + 2);
    expect(t.strokes).toBe(4);
    expect(t.strokeS).toBeCloseTo(120 / 300, 9);
    expect(t.eachS).toBeCloseTo(7 * 4 * 0.4, 9);
    expect(
      surfaceGrindTime({
        lengthMm: 100,
        widthMm: 40,
        stockMm: 0.2,
        roughDownfeedMm: 0.05,
        finishDownfeedMm: 0.01,
        crossfeedMm: 15,
        tableSpeedMMin: 18,
        wheelWidthMm: null,
        overtravelMm: 10,
        sparkOutPasses: 2,
      }).strokes,
    ).toBe(3);
  });

  it('traverse: rough passes at the rough feed, finish and spark-out at the finish feed, at the work speed of the diameter', () => {
    const t = traverseGrindTime({
      diameterMm: 50,
      lengthMm: 80,
      stockMm: 0.15,
      roughInfeedMm: 0.05,
      finishInfeedMm: 0.01,
      roughAxialFeedMmRev: 0.5,
      finishAxialFeedMmRev: 0.2,
      workSpeedMMin: 20,
      sparkOutPasses: 2,
    });
    const rpm = 20000 / (Math.PI * 50);
    expect(t.plan.roughPasses).toBe(3);
    expect(t.eachS).toBeCloseTo(
      3 * (80 / (rpm * 0.5)) * 60 + 3 * (80 / (rpm * 0.2)) * 60,
      9,
    );
  });
});
