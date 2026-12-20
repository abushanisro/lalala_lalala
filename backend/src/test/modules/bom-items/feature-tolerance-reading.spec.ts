import { NotFoundException } from '@nestjs/common';

import { FeatureToleranceService } from '../../../modules/bom-items/services/feature-tolerance.service';
import { fakeClient } from '../../support/fake-db-client';

import type { DatabaseService } from '../../../common/database/database.service';

const hole = {
  kind: 'size',
  stated: '2X Ø8 ±0.01',
  characteristic: null,
  nominalMm: 8,
  diameter: true,
  bandMm: 0.02,
  fit: null,
  count: 2,
  unsure: false,
};

describe("what the reading of a part's drawing states of its tolerances, kept with the part", () => {
  const service = (found: unknown = { id: 'item-1', organization_id: 'org-1' }) => {
    const db = fakeClient((call) => ({
      data: call.op === 'select' ? found : null,
      error: null,
    }));
    const database = { getUserClient: () => db.client } as unknown as DatabaseService;
    return {
      db,
      tolerances: new FeatureToleranceService(database, {} as never, {} as never),
    };
  };

  it('is kept on the part as the person who made it, with the reader it is of, each tolerance checked again', async () => {
    const { db, tolerances } = service();
    const answer = await tolerances.keepDrawingReading(
      'item-1',
      {
        tolerances: [hole, { ...hole, bandMm: 9 }, 'Ø8'],
        generalTolerance: '  ISO 2768-mK ',
      },
      'their-token',
    );
    expect(answer).toEqual({ kept: 1, leftOut: 2 });
    const update = db.calls.find((call) => call.op === 'update')!;
    expect(update).toMatchObject({ table: 'bom_items', filters: [['id', 'item-1']] });
    expect(update.payload).toEqual({
      drawing_reading: {
        reader: '9',
        tolerances: [hole],
        generalTolerance: 'ISO 2768-mK',
        holes: [],
        unsure: [],
        material: null,
        shape: null,
        features: [],
        questions: [],
        weightG: null,
        dimensionCount: null,
        keptAt: expect.any(String) as string,
      },
    });
  });

  it('keeps the hole callouts, the unclear values and the material as written beside the tolerances', async () => {
    const { db, tolerances } = service();
    const answer = await tolerances.keepDrawingReading(
      'item-1',
      {
        tolerances: [],
        holes: [
          { diameterMm: 6.6, depthMm: null, count: 4, thread: null },
          { diameterMm: -1, count: 1 },
        ],
        unsure: ['  Datum B is faint ', 7],
        material: ' AL 6061-T6 ',
      },
      'their-token',
    );
    expect(answer).toEqual({ kept: 1, leftOut: 1 });
    expect(db.calls.find((call) => call.op === 'update')!.payload).toMatchObject({
      drawing_reading: {
        holes: [{ diameterMm: 6.6, depthMm: null, count: 4, thread: null }],
        unsure: ['Datum B is faint'],
        material: 'AL 6061-T6',
      },
    });
  });

  it('keeps the machining reading with what was kept of the first, each feature and question checked again', async () => {
    const kept = {
      reader: '4',
      tolerances: [hole],
      generalTolerance: null,
      holes: [],
      unsure: ['x'],
      material: 'AL 6061',
      shape: { kind: 'block', lengthMm: 100, widthMm: 80, heightMm: 30 },
      keptAt: '2026-12-08T00:00:00Z',
    };
    const { db, tolerances } = service({
      id: 'item-1',
      organization_id: 'org-1',
      drawing_reading: kept,
    });
    const pocket = {
      kind: 'pocket',
      face: 'top',
      lengthMm: 40,
      widthMm: 30,
      depthMm: 8,
      through: false,
      cornerRadiusMm: 0,
      count: 1,
      stated: '',
      unsure: false,
    };
    const question = {
      question: 'How deep?',
      options: [
        { label: '8 mm', reason: 'section' },
        { label: '12 mm', reason: 'note' },
      ],
      recommended: 0,
    };
    await expect(
      tolerances.keepMachiningReading(
        'item-1',
        { features: [pocket, { kind: 'dragon' }], questions: [question] },
        'their-token',
      ),
    ).resolves.toEqual({ features: 1, questions: 1, leftOut: 1 });
    expect(db.calls.find((call) => call.op === 'update')!.payload).toEqual({
      drawing_reading: {
        reader: '4',
        tolerances: [hole],
        generalTolerance: null,
        holes: [],
        unsure: ['x'],
        material: 'AL 6061',
        shape: kept.shape,
        features: [{ ...pocket, cornerRadiusMm: null }],
        questions: [question],
        machining: '1',
        weightG: null,
        dimensionCount: null,
        keptAt: expect.any(String) as string,
      },
    });
  });

  it('refuses a machining reading for a part whose drawing was never read', async () => {
    const { db, tolerances } = service({
      id: 'item-1',
      organization_id: 'org-1',
      drawing_reading: null,
    });
    jest
      .spyOn(
        tolerances as unknown as { latestReading: () => Promise<null> },
        'latestReading',
      )
      .mockResolvedValue(null);
    await expect(
      tolerances.keepMachiningReading(
        'item-1',
        { features: [], questions: [] },
        'their-token',
      ),
    ).rejects.toMatchObject({ response: { code: 'drawing_not_read' } });
    expect(db.calls.some((call) => call.op === 'update')).toBe(false);
  });

  it("keeps the count of the drawing's dimensions, and states it for the part's inspection", async () => {
    const fresh = service();
    await fresh.tolerances.keepDrawingReading(
      'item-1',
      { tolerances: [], dimensionCount: 42 },
      'their-token',
    );
    expect(fresh.db.calls.find((call) => call.op === 'update')?.payload).toMatchObject({
      drawing_reading: { dimensionCount: 42 },
    });
    const counted = service({
      id: 'item-1',
      organization_id: 'org-1',
      drawing_reading: {
        reader: '9',
        tolerances: [],
        keptAt: '2026-12-17T00:00:00Z',
        dimensionCount: 42,
      },
    });
    await expect(
      counted.tolerances.drawingInspection('item-1', 'their-token'),
    ).resolves.toEqual({ dimensionCount: 42, tolerances: [] });
    await expect(
      counted.tolerances.drawingReadingView('item-1', 'their-token'),
    ).resolves.toMatchObject({ dimensionCount: 42 });
  });

  it('a reading made before dimensions were counted states none, and one kept again without its count keeps the count it had', async () => {
    const earlier = service({
      id: 'item-1',
      organization_id: 'org-1',
      drawing_reading: { reader: '7', tolerances: [], keptAt: '2026-12-15T00:00:00Z' },
    });
    await expect(
      earlier.tolerances.drawingInspection('item-1', 'their-token'),
    ).resolves.toEqual({ dimensionCount: null, tolerances: [] });
    const counted = service({
      id: 'item-1',
      organization_id: 'org-1',
      drawing_reading: {
        reader: '9',
        tolerances: [],
        keptAt: '2026-12-17T00:00:00Z',
        dimensionCount: 42,
      },
    });
    await counted.tolerances.keepDrawingReading(
      'item-1',
      { tolerances: [] },
      'their-token',
    );
    expect(counted.db.calls.find((call) => call.op === 'update')?.payload).toMatchObject({
      drawing_reading: { dimensionCount: 42 },
    });
  });

  it('keeps the weight the drawing states, and reads it back; what is no weight is none', async () => {
    const stated = service({
      id: 'item-1',
      organization_id: 'org-1',
      drawing_reading: {
        reader: '7',
        tolerances: [],
        keptAt: '2026-12-15T00:00:00Z',
        weightG: 133_000,
      },
    });
    await expect(
      stated.tolerances.drawingReadingView('item-1', 'their-token'),
    ).resolves.toMatchObject({ weightG: 133_000 });
    const none = service({
      id: 'item-1',
      organization_id: 'org-1',
      drawing_reading: {
        reader: '7',
        tolerances: [],
        keptAt: '2026-12-15T00:00:00Z',
        weightG: -4,
      },
    });
    await expect(
      none.tolerances.drawingReadingView('item-1', 'their-token'),
    ).resolves.toMatchObject({ weightG: null });
  });

  it('a reading that states no overall form keeps the form the part already has, and says so; one that states a form replaces it', async () => {
    const block = { kind: 'block', lengthMm: 64, widthMm: 47, heightMm: 45 };
    const part = {
      id: 'item-1',
      organization_id: 'org-1',
      drawing_reading: {
        reader: '5',
        tolerances: [],
        shape: block,
        keptAt: '2026-12-11T00:00:00Z',
      },
    };
    const again = service(part);
    await again.tolerances.keepDrawingReading(
      'item-1',
      { tolerances: [], shape: null, unsure: ['Overall size not dimensioned.'] },
      'their-token',
    );
    expect(again.db.calls.find((call) => call.op === 'update')!.payload).toMatchObject({
      drawing_reading: {
        shape: block,
        unsure: [
          'Overall size not dimensioned.',
          'The overall size is the one the part already had: this reading of the drawing states none.',
        ],
      },
    });
    const restated = service(part);
    const plate = { kind: 'block', lengthMm: 100, widthMm: 50, heightMm: 10 };
    await restated.tolerances.keepDrawingReading(
      'item-1',
      { tolerances: [], shape: plate, unsure: [] },
      'their-token',
    );
    expect(restated.db.calls.find((call) => call.op === 'update')!.payload).toMatchObject(
      { drawing_reading: { shape: plate, unsure: [] } },
    );
    const none = service();
    await none.tolerances.keepDrawingReading(
      'item-1',
      { tolerances: [], shape: null },
      'their-token',
    );
    expect(none.db.calls.find((call) => call.op === 'update')!.payload).toMatchObject({
      drawing_reading: { shape: null, unsure: [] },
    });
  });

  it("is read back for the part's Drawing tab, a reading kept before holes were read stating none", async () => {
    const { tolerances } = service({
      id: 'item-1',
      organization_id: 'org-1',
      drawing_reading: {
        reader: '3',
        tolerances: [hole],
        generalTolerance: 'ISO 2768-mK',
        keptAt: '2026-12-06T00:00:00Z',
      },
    });
    await expect(tolerances.drawingReadingView('item-1', 'their-token')).resolves.toEqual(
      {
        source: 'part',
        sheet: null,
        tolerances: [hole],
        generalTolerance: 'ISO 2768-mK',
        holes: [],
        shape: null,
        features: [],
        questions: [],
        reader: '3',
        machining: null,
        unsure: [],
        notes: [],
        material: null,
        finish: null,
        readAt: '2026-12-06T00:00:00Z',
        weightG: null,
        dimensionCount: null,
      },
    );
  });

  it('keeps an empty reading as one that states nothing, and takes anything that is no reading as that', async () => {
    for (const body of [{}, null, 'text', { tolerances: 'none', generalTolerance: 7 }]) {
      const { db, tolerances } = service();
      await expect(
        tolerances.keepDrawingReading('item-1', body, 'their-token'),
      ).resolves.toEqual({ kept: 0, leftOut: 0 });
      expect(db.calls.find((call) => call.op === 'update')!.payload).toMatchObject({
        drawing_reading: { tolerances: [], generalTolerance: null },
      });
    }
  });

  it('writes nothing for a part the person cannot read', async () => {
    const { db, tolerances } = service(null);
    await expect(
      tolerances.keepDrawingReading('item-9', { tolerances: [hole] }, 'their-token'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(db.calls.some((call) => call.op === 'update')).toBe(false);
  });
});
