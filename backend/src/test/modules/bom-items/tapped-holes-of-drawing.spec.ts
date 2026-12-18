import {
  mergeThreads,
  tappedHolesOfDrawing,
  tappedHolesOfModel,
  threadSizeKey,
} from '../../../modules/bom-items/costing/machining/feature-holes';
import {
  nominalThreadDiameterMm,
  unifiedThreadSize,
} from '../../../modules/bom-items/costing/machining/thread-size';

const measured = [
  { diameterMm: 6.35, count: 13, depthMm: 12.7, through: false, thread: '1/4-20 insert' },
  {
    diameterMm: 4.826,
    count: 38,
    depthMm: 416.56,
    through: true,
    thread: '10-32 insert',
  },
  {
    diameterMm: 14.29,
    count: 2,
    depthMm: 32.2,
    through: false,
    thread: '9/16-18 UNF-2B',
  },
  { diameterMm: 7.87, count: 4, depthMm: 2.2, through: false, thread: null },
];
const drawn = { summary: { drawingMeasure: { holes: measured } } };

describe('a unified inch thread size, however it is written', () => {
  it('a number size reads with or without its sign', () => {
    expect(unifiedThreadSize('10-32 insert')).toEqual({
      diameterText: '#10 (0.19 in)',
      diameterMm: 4.826,
      threadsPerInch: 32,
      pitchMm: 0.794,
    });
    expect(unifiedThreadSize('#10-32 UNF-2B')).toEqual(unifiedThreadSize('10-32'));
    expect(nominalThreadDiameterMm('4-40')).toBe(2.845);
    expect(nominalThreadDiameterMm('8-32 insert')).toBe(4.166);
  });

  it('a number above the series is no thread size, and a fraction is still a fraction', () => {
    expect(unifiedThreadSize('14-20')).toBeNull();
    expect(nominalThreadDiameterMm('20-40')).toBeNull();
    expect(unifiedThreadSize('1/4-20 insert')).toMatchObject({
      diameterMm: 6.35,
      threadsPerInch: 20,
    });
    expect(unifiedThreadSize('9/16-18 UNF-2B')).toMatchObject({ threadsPerInch: 18 });
  });

  it('is one key whatever follows it, so one thread read twice is one thread', () => {
    expect(threadSizeKey('1/4-20 UNC-2B')).toEqual({ key: '1/4-20' });
    expect(threadSizeKey('1/4-20 insert')).toEqual({ key: '1/4-20' });
    expect(threadSizeKey('#10-32 UNF')).toEqual({ key: '10-32' });
    expect(threadSizeKey('M6×1.0 - 6H')).toEqual({ key: 'M6', pitchMm: 1 });
    expect(threadSizeKey('G1/4')).toEqual({ key: 'G1/4' });
    expect(threadSizeKey('')).toEqual({ key: 'size not given' });
  });
});

describe('the tapped holes of a part measured from its drawing', () => {
  it("are the measurement's threaded holes, each with its count and the depth the drawing states; a hole measured through the part carries no thread depth; a plain hole is none", () => {
    expect(tappedHolesOfDrawing(measured)).toEqual([
      {
        size: '1/4-20',
        count: 13,
        depthMm: 12.7,
        isThrough: false,
        occurrences: [],
        liveCount: 0,
      },
      { size: '10-32', count: 38, isThrough: true, occurrences: [], liveCount: 0 },
      {
        size: '9/16-18',
        count: 2,
        depthMm: 32.2,
        isThrough: false,
        occurrences: [],
        liveCount: 0,
      },
    ]);
    expect(tappedHolesOfDrawing(undefined)).toEqual([]);
    expect(
      tappedHolesOfDrawing([
        { thread: 'M6', count: 0 },
        { thread: '   ', count: 2 },
      ]),
    ).toEqual([]);
  });

  it("are the part's own tapped holes when it has no model", () => {
    expect(tappedHolesOfModel(drawn).map((t) => `${t.count} x ${t.size}`)).toEqual([
      '13 x 1/4-20',
      '38 x 10-32',
      '2 x 9/16-18',
    ]);
    expect(tappedHolesOfModel(null)).toEqual([]);
  });

  it("a model's own features still decide for a part that has them", () => {
    const modelled = {
      ...drawn,
      machining_features: {
        features: [
          {
            type: 'SimpleHole',
            variant: 'threaded',
            params: { spec: 'M6', diameter_mm: 5, depth_mm: 12 },
          },
        ],
      },
    };
    expect(tappedHolesOfModel(modelled).map((t) => `${t.count} x ${t.size}`)).toEqual([
      '1 x M6',
    ]);
  });

  it('merge with the same threads read by the drawing analysis, and are not counted twice', () => {
    const merged = mergeThreads(
      [{ size: '1/4-20 UNC', count: 13 }],
      tappedHolesOfDrawing(measured),
    );
    expect(merged.map((t) => `${t.count} x ${t.size}`).sort()).toEqual([
      '13 x 1/4-20',
      '2 x 9/16-18',
      '38 x 10-32',
    ]);
  });
});
