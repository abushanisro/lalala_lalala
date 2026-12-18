import {
  accuracyBy,
  accuracyOf,
  accuracyStudy,
  appliedLineOf,
  deviationPct,
  type AppliedLine,
  type TimeMeasurement,
} from '../../../../../../modules/bom-items/costing/shared/actuals/time-accuracy';

const m = (
  operation: string,
  machineClass: string | null,
  estimatedSec: number,
  actualSec: number,
): TimeMeasurement => ({ operation, machineClass, estimatedSec, actualSec });

describe('how far an estimate is from its measurement', () => {
  it('is the difference as a percentage of the measured time: positive when the estimate is the longer', () => {
    expect(deviationPct(660, 600)).toBeCloseTo(10, 10);
    expect(deviationPct(540, 600)).toBeCloseTo(-10, 10);
    expect(deviationPct(600, 600)).toBe(0);
  });
});

describe('the accuracy of the estimates over a set of measurements', () => {
  const rows = [
    m('3 Axis Mill', '3_axis_mill', 660, 600),
    m('3 Axis Mill', '3_axis_mill', 480, 600),
    m('Drilling', '3_axis_mill', 105, 100),
    m('Rough Turning', '2_axis_lathe', 300, 200),
  ];

  it('says the mean deviation with its sign, the mean size of a deviation, and how many estimates are within 10% and 20%', () => {
    expect(accuracyOf(rows)).toEqual({
      measurements: 4,
      meanDeviationPct: 11.3,
      meanAbsDeviationPct: 21.3,
      within10Pct: 2,
      within20Pct: 3,
      estimatedSec: 1545,
      actualSec: 1500,
    });
  });

  it('estimates that run long and short by the same amount have no mean bias, and still a mean error', () => {
    expect(accuracyOf([m('a', null, 110, 100), m('a', null, 90, 100)])).toMatchObject({
      meanDeviationPct: 0,
      meanAbsDeviationPct: 10,
    });
  });

  it('says nothing with no measurement, and leaves out a row with no time', () => {
    expect(accuracyOf([])).toBeNull();
    expect(accuracyOf([m('a', null, 0, 100), m('a', null, 100, 0)])).toBeNull();
    expect(accuracyOf([m('a', null, 0, 100), m('a', null, 110, 100)])?.measurements).toBe(
      1,
    );
  });

  it('is given per machine class and per operation, the group with the most measurements first', () => {
    expect(
      accuracyBy(rows, (row) => row.machineClass).map((g) => [
        g.key,
        g.measurements,
        g.meanDeviationPct,
      ]),
    ).toEqual([
      ['3_axis_mill', 3, -1.7],
      ['2_axis_lathe', 1, 50],
    ]);
    expect(
      accuracyBy(rows, (row) => row.operation).map((g) => [g.key, g.measurements]),
    ).toEqual([
      ['3 Axis Mill', 2],
      ['Drilling', 1],
      ['Rough Turning', 1],
    ]);
  });

  it('a measurement with no machine class is in the whole and in its operation, and in no machine group', () => {
    const study = accuracyStudy([...rows, m('Deburring', null, 60, 50)]);
    expect(study.overall?.measurements).toBe(5);
    expect(study.byMachineClass.map((g) => g.key)).toEqual([
      '3_axis_mill',
      '2_axis_lathe',
    ]);
    expect(study.byOperation.map((g) => g.key)).toContain('Deburring');
  });

  it('a study of nothing is empty, never a figure', () => {
    expect(accuracyStudy([])).toEqual({
      overall: null,
      byMachineClass: [],
      byOperation: [],
    });
  });
});

describe('the applied line a measurement belongs to', () => {
  const line = (
    operation: string,
    machineClass: string | null,
    cycleSec: number,
  ): AppliedLine => ({
    operation,
    machineClass,
    machineName: `${machineClass ?? 'bench'} one`,
    cycleSec,
    location: 'India',
    batchSize: 500,
  });
  const lines = [
    line('3 Axis Mill', '3_axis_mill', 594.2),
    line('Drilling', '3_axis_mill', 31.1),
    line('Part Setup', '3_axis_mill', 106),
    line('Part Setup', '5_axis_mill', 34),
    line('Deburring', null, 0),
  ];

  it("is the part's line of that operation, whatever the case it is typed in", () => {
    expect(appliedLineOf(lines, ' drilling ', null)).toMatchObject({
      operation: 'Drilling',
      machineClass: '3_axis_mill',
      cycleSec: 31.1,
    });
  });

  it('an operation applied as several rows on one machine is one line, its times added', () => {
    expect(
      appliedLineOf([...lines, line('Drilling', '3_axis_mill', 8.9)], 'Drilling', null)
        ?.cycleSec,
    ).toBeCloseTo(40, 10);
  });

  it('the same operation on two machines needs the machine named', () => {
    expect(appliedLineOf(lines, 'Part Setup', null)).toBeNull();
    expect(appliedLineOf(lines, 'Part Setup', '5_axis_mill')).toMatchObject({
      machineClass: '5_axis_mill',
      cycleSec: 34,
    });
  });

  it('there is none for an operation the part does not have, or has with no time', () => {
    expect(appliedLineOf(lines, 'Grinding', null)).toBeNull();
    expect(appliedLineOf(lines, 'Deburring', null)).toBeNull();
    expect(appliedLineOf(lines, 'Drilling', '5_axis_mill')).toBeNull();
  });
});
