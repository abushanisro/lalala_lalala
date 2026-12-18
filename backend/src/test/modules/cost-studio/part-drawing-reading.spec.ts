import { partDrawingReading } from '../../../modules/cost-studio/part-drawing-reading';

import type { DrawingReadingView } from '../../../modules/bom-items/services/feature-tolerance.service';

const view = (over: Partial<DrawingReadingView> = {}): DrawingReadingView =>
  ({
    source: 'drawing',
    tolerances: [],
    generalTolerance: 'ISO 2768-m',
    holes: [],
    shape: { kind: 'block', lengthMm: 120, widthMm: 80, heightMm: 16 },
    features: [],
    questions: [],
    reader: '7',
    machining: '2',
    unsure: [],
    notes: [],
    material: 'AL 6061-T6',
    finish: null,
    readAt: null,
    weightG: null,
    ...over,
  }) as DrawingReadingView;

describe("what a part's drawing states, as the chat reads it", () => {
  it('counts the holes and the threaded ones over every callout, and says where each is called out', () => {
    const reading = partDrawingReading(
      view({
        holes: [
          {
            diameterMm: 4.2,
            depthMm: 8.3,
            count: 6,
            thread: '8-32 insert',
            face: 'left',
            sheet: 2,
            view: 'Section A-A',
          },
          {
            diameterMm: 5,
            depthMm: null,
            count: 4,
            thread: 'M6',
            face: 'top',
            sheet: 1,
            view: null,
          },
          {
            diameterMm: 10,
            depthMm: null,
            count: 2,
            thread: null,
            face: 'top',
            sheet: null,
            view: null,
          },
        ] as never,
      }),
    );
    expect(reading).toMatchObject({
      holeCount: 12,
      threadedHoleCount: 10,
      material: 'AL 6061-T6',
      generalTolerance: 'ISO 2768-m',
      overallForm: { kind: 'block', lengthMm: 120 },
    });
    expect(reading.holes).toEqual([
      {
        diameterMm: 4.2,
        depthMm: 8.3,
        through: false,
        count: 6,
        thread: '8-32 insert',
        face: 'left',
        calledOutOn: 'sheet 2, Section A-A',
      },
      {
        diameterMm: 5,
        depthMm: null,
        through: true,
        count: 4,
        thread: 'M6',
        face: 'top',
        calledOutOn: 'sheet 1',
      },
      {
        diameterMm: 10,
        depthMm: null,
        through: true,
        count: 2,
        thread: null,
        face: 'top',
      },
    ]);
  });

  it('says no hole is threaded when the drawing calls out none', () => {
    expect(
      partDrawingReading(
        view({
          holes: [
            {
              diameterMm: 10,
              depthMm: null,
              count: 2,
              thread: null,
              face: 'top',
              sheet: 1,
              view: null,
            },
          ] as never,
        }),
      ),
    ).toMatchObject({ holeCount: 2, threadedHoleCount: 0 });
    expect(partDrawingReading(view())).toMatchObject({
      holeCount: 0,
      threadedHoleCount: 0,
      holes: [],
      machinedFeatures: [],
    });
  });

  it('gives the machined features with their sizes, and marks what was not read clearly', () => {
    const reading = partDrawingReading(
      view({
        features: [
          {
            kind: 'pocket',
            count: 2,
            lengthMm: 40,
            widthMm: 20,
            depthMm: 5,
            through: false,
            stated: '2X POCKET 40 x 20 x 5 DEEP',
            unsure: true,
            face: 'top',
            sheet: 1,
            view: 'Top',
          },
        ] as never,
        unsure: ['The depth of the pocket is not dimensioned.'],
        notes: ['Deburr all edges.'],
      }),
    );
    expect(reading.machinedFeatures).toEqual([
      {
        kind: 'pocket',
        count: 2,
        lengthMm: 40,
        widthMm: 20,
        depthMm: 5,
        through: false,
        stated: '2X POCKET 40 x 20 x 5 DEEP',
        notReadClearly: true,
        calledOutOn: 'sheet 1, Top',
      },
    ]);
    expect(reading.notReadClearly).toEqual([
      'The depth of the pocket is not dimensioned.',
    ]);
    expect(reading.notes).toEqual(['Deburr all edges.']);
  });
});
