import { NotFoundException } from '@nestjs/common';

import { FeatureToleranceService } from '../../../modules/bom-items/services/feature-tolerance.service';
import { fakeClient } from '../../support/fake-db-client';

import type { DatabaseService } from '../../../common/database/database.service';

/** A tolerance as the page sends it: a reading's own, already checked once (absent values are null). */
const hole = { kind: 'size', stated: '2X Ø8 ±0.01', characteristic: null, nominalMm: 8, diameter: true, bandMm: 0.02, fit: null, count: 2, unsure: false };

describe("what the reading of a part's drawing states of its tolerances, kept with the part", () => {
  const service = (found: unknown = { id: 'item-1', organization_id: 'org-1' }) => {
    const db = fakeClient((call) => ({ data: call.op === 'select' ? found : null, error: null }));
    const database = { getUserClient: () => db.client } as unknown as DatabaseService;
    return { db, tolerances: new FeatureToleranceService(database, {} as never, {} as never) };
  };

  it('is kept on the part as the person who made it, with the reader it is of, each tolerance checked again', async () => {
    const { db, tolerances } = service();
    const answer = await tolerances.keepDrawingReading('item-1', { tolerances: [hole, { ...hole, bandMm: 9 }, 'Ø8'], generalTolerance: '  ISO 2768-mK ' }, 'their-token');
    // A band wider than its dimension, and a thing that is no tolerance, are left out and counted.
    expect(answer).toEqual({ kept: 1, leftOut: 2 });
    const update = db.calls.find((call) => call.op === 'update')!;
    expect(update).toMatchObject({ table: 'bom_items', filters: [['id', 'item-1']] });
    expect(update.payload).toEqual({ drawing_reading: {
      reader: '3', tolerances: [hole], generalTolerance: 'ISO 2768-mK', holes: [], unsure: [], material: null, shape: null, keptAt: expect.any(String) as string,
    } });
  });

  it('keeps the hole callouts, the unclear values and the material as written beside the tolerances', async () => {
    const { db, tolerances } = service();
    const answer = await tolerances.keepDrawingReading('item-1', {
      tolerances: [], holes: [{ diameterMm: 6.6, depthMm: null, count: 4, thread: null }, { diameterMm: -1, count: 1 }],
      unsure: ['  Datum B is faint ', 7], material: ' AL 6061-T6 ',
    }, 'their-token');
    expect(answer).toEqual({ kept: 1, leftOut: 1 });
    expect(db.calls.find((call) => call.op === 'update')!.payload).toMatchObject({ drawing_reading: {
      holes: [{ diameterMm: 6.6, depthMm: null, count: 4, thread: null }], unsure: ['Datum B is faint'], material: 'AL 6061-T6',
    } });
  });

  it("is read back for the part's Drawing tab, a reading kept before holes were read stating none", async () => {
    const { tolerances } = service({ id: 'item-1', organization_id: 'org-1', drawing_reading: { reader: '3', tolerances: [hole], generalTolerance: 'ISO 2768-mK', keptAt: '2026-12-06T00:00:00Z' } });
    await expect(tolerances.drawingReadingView('item-1', 'their-token')).resolves.toEqual({
      source: 'part', tolerances: [hole], generalTolerance: 'ISO 2768-mK', holes: [], shape: null, unsure: [], notes: [], material: null, finish: null, readAt: '2026-12-06T00:00:00Z',
    });
  });

  it('keeps an empty reading as one that states nothing, and takes anything that is no reading as that', async () => {
    for (const body of [{}, null, 'text', { tolerances: 'none', generalTolerance: 7 }]) {
      const { db, tolerances } = service();
      await expect(tolerances.keepDrawingReading('item-1', body, 'their-token')).resolves.toEqual({ kept: 0, leftOut: 0 });
      expect(db.calls.find((call) => call.op === 'update')!.payload).toMatchObject({ drawing_reading: { tolerances: [], generalTolerance: null } });
    }
  });

  it('writes nothing for a part the person cannot read', async () => {
    const { db, tolerances } = service(null);
    await expect(tolerances.keepDrawingReading('item-9', { tolerances: [hole] }, 'their-token')).rejects.toBeInstanceOf(NotFoundException);
    expect(db.calls.some((call) => call.op === 'update')).toBe(false);
  });
});
