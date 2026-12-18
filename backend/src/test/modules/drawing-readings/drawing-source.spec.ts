import {
  featuresFrom,
  holesFrom,
} from '../../../modules/drawing-readings/drawing-reading';
import {
  holesWithSources,
  type SheetReading,
} from '../../../modules/drawing-readings/drawing-sheet-reading';

describe('where on the drawing a hole or a feature is called out', () => {
  const hole = { diameterMm: 10, depthMm: 20, count: 2, thread: null, face: 'top' };
  const pocket = {
    kind: 'pocket',
    face: 'top',
    lengthMm: 80,
    widthMm: 40,
    depthMm: 10,
    through: false,
    cornerRadiusMm: 0,
    count: 1,
    stated: 'pocket',
    unsure: false,
  };

  it('is kept with the hole and the feature: the sheet and the view as the sheet names it', () => {
    expect(
      holesFrom([{ ...hole, sheet: 3, view: 'SECTION F-F' }]).holes[0],
    ).toMatchObject({ diameterMm: 10, sheet: 3, view: 'SECTION F-F' });
    expect(
      featuresFrom([{ ...pocket, sheet: 2, view: 'DETAIL C' }]).features[0],
    ).toMatchObject({ kind: 'pocket', sheet: 2, view: 'DETAIL C' });
  });

  it('is left out when the reading does not say: a sheet of 0, an empty view, or a reading made before they were kept', () => {
    const [unsaid] = holesFrom([{ ...hole, sheet: 0, view: '' }]).holes;
    expect(unsaid).not.toHaveProperty('sheet');
    expect(unsaid).not.toHaveProperty('view');
    const [older] = featuresFrom([pocket]).features;
    expect(older).not.toHaveProperty('sheet');
    expect(older).not.toHaveProperty('view');
    expect(holesFrom([{ ...hole, sheet: 2.5, view: 'A' }]).holes[0]).toEqual({
      diameterMm: 10,
      depthMm: 20,
      count: 2,
      thread: null,
      face: 'top',
      view: 'A',
    });
  });

  it('survives being kept and read back: a kept reading is parsed by the same rule', () => {
    const kept = JSON.parse(
      JSON.stringify(featuresFrom([{ ...pocket, sheet: 4, view: 'VIEW H-H' }]).features),
    ) as unknown;
    expect(featuresFrom(kept).features[0]).toMatchObject({ sheet: 4, view: 'VIEW H-H' });
  });

  describe("a joined reading's holes take their sheet and view from the sheets' own readings", () => {
    const sheetHole = (over: Record<string, unknown>) => ({
      stated: 'x',
      mark: null,
      diameterMm: 10,
      depthMm: null,
      through: true,
      count: 2,
      thread: null,
      face: null,
      view: 'SECTION F-F',
      reference: false,
      unsure: false,
      ...over,
    });
    const sheet = (page: number, holes: unknown[]): SheetReading =>
      ({
        page,
        units: 'mm',
        views: [],
        items: [],
        holes,
        features: [],
        tolerances: [],
        generalTolerance: null,
        notes: [],
        unsure: [],
      }) as unknown as SheetReading;
    const joined = [
      { diameterMm: 10, depthMm: null, count: 2, thread: null },
      { diameterMm: 6.35, depthMm: 7.2, count: 4, thread: '1/4-20 insert' },
      { diameterMm: 5, depthMm: null, count: 1, thread: null },
    ];

    it('names the one sheet that calls the hole out, by its diameter, and the view it is in there', () => {
      const out = holesWithSources(joined, [
        sheet(2, [sheetHole({})]),
        sheet(3, [sheetHole({ diameterMm: 5, view: null })]),
      ]);
      expect(out[0]).toMatchObject({ diameterMm: 10, sheet: 2, view: 'SECTION F-F' });
      expect(out[2]).toEqual({
        diameterMm: 5,
        depthMm: null,
        count: 1,
        thread: null,
        sheet: 3,
      });
    });

    it('leaves a hole without one when no sheet calls it out by its size, when several do, or when the callout only points at another view', () => {
      const out = holesWithSources(joined, [
        sheet(2, [sheetHole({}), sheetHole({ mark: '7', diameterMm: null })]),
        sheet(4, [sheetHole({ view: 'DETAIL R' })]),
        sheet(5, [sheetHole({ diameterMm: 5, reference: true })]),
      ]);
      expect(out).toEqual(joined);
    });
  });
});
