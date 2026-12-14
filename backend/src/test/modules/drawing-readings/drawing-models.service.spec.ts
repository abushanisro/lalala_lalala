import { BadRequestException } from '@nestjs/common';

import { DrawingModelsService } from '../../../modules/drawing-readings/drawing-models.service';
import { AUDIT_ACTIONS, type AuditAction } from '../../../common/audit/audit-actions';
import { cadEngineHttp } from '../../../common/resilience/engine-http';

type Row = Record<string, unknown>;

/** drawing_models in memory, behind the few query shapes the service uses. */
function table() {
  const rows: Row[] = [];
  let n = 0;
  const query = (filters: Array<(r: Row) => boolean> = [], patch: Row | null = null, insert: Row | null = null) => {
    const q: Record<string, unknown> = {};
    const matching = () => rows.filter(r => filters.every(f => f(r)));
    q.select = () => q;
    q.eq = (k: string, v: unknown) => query([...filters, r => r[k] === v], patch, insert);
    q.is = (k: string, v: unknown) => query([...filters, r => (r[k] ?? null) === v], patch, insert);
    q.not = (k: string) => query([...filters, r => r[k] != null], patch, insert);
    q.in = (k: string, values: unknown[]) => query([...filters, r => values.includes(r[k])], patch, insert);
    q.order = () => q;
    q.limit = async () => ({ data: [...matching()].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 1), error: null });
    q.single = async () => {
      if (insert) {
        const row = { id: `m${++n}`, created_at: new Date(Date.now() + n).toISOString(), approved_at: null, approved_by: null, adopted_at: null, step_path: null, reason: null, ...insert };
        rows.push(row);
        return { data: { ...row }, error: null };
      }
      const hit = matching()[0];
      if (!hit) return { data: null, error: { message: 'no row' } };
      Object.assign(hit, patch);
      return { data: { ...hit }, error: null };
    };
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: matching(), error: null }).then(ok);
    return q;
  };
  const profiles: Row[] = [];
  return {
    rows,
    // One table of builds; the people's names are asked of `user_profiles`, whose rows a test puts in `profiles`.
    profiles,
    client: { from: (name?: string) => (name === 'user_profiles'
      ? { select: () => ({ in: async (k: string, values: unknown[]) => ({ data: profiles.filter(p => values.includes(p[k])), error: null }) }) }
      : { insert: (r: Row) => query([], null, r), update: (p: Row) => query([], p), select: () => query() }) },
  };
}

const drawingPath = 'u/p/bom-items/i1/2d/1_part.pdf';
const interpretation = { interpreter: 'd3i_1', sheetVersion: 'sheet_v3', isPartDrawing: true, views: [], form: {}, features: [], datums: [], questions: [], review: [] as string[] };
const millimetres = { unit: 'mm', status: 'stated', converted: false, mmPerUnit: 1, why: 'The drawing states millimetres (t4)', ok: true };
const inches = { unit: 'inch', status: 'stated', converted: true, mmPerUnit: 25.4, why: 'The drawing states inches (t4)', ok: true };
const engine = (status: string, reason: string | null, units: Record<string, unknown> | null = millimetres) => ({
  data: {
    version: 'd3b_3', status, reason, kind: 'revolve',
    verification: { version: 'd3v_2', mismatches: reason ? [reason] : [], views: [{ checked: true }], sizes: [{ ok: true }], ...(units ? { units } : {}) },
    flags: [], coordinates: [], measured: {}, stepBase64: Buffer.from('ISO-10303-21;').toString('base64'),
  },
});

const sheetPage = (page: number, kind: string, pxPerMm: number | null = null) => ({
  page, class: kind, readable: kind === 'vector' || kind === 'mixed', widthMm: 420, heightMm: 297, sheet: null,
  why: { strokes: kind === 'vector' ? 587 : 0, chords: 0, textLines: 27, pictures: pxPerMm ? 1 : 0, pictureShare: pxPerMm ? 0.6 : 0, pxPerMm }, pictures: [],
});
const documentOf = (...kinds: string[]) => ({
  version: 'doc_v1', sha256: 'c'.repeat(64), pageCount: kinds.length, classed: kinds.length,
  pages: kinds.map((kind, i) => sheetPage(i + 1, kind, kind === 'bitmap' ? 11.8 : null)),
});

function setup(part: Row = {}, drawing: { document?: Row | null; pages?: number } = {}) {
  const db = table();
  const item: Row = { id: 'i1', bomId: 'b1', name: 'Plate', file2dPath: drawingPath, materialGrade: 'AISI 304', familyClassification: 'stock_machining', ...part };
  const items = {
    findOne: jest.fn(async () => ({ ...item })),
    update: jest.fn(async (_id: string, patch: Row) => Object.assign(item, patch)),
    getProjectIdForBOM: jest.fn(async () => 'p'),
  };
  const files = {
    download: jest.fn(async () => Buffer.from('%PDF-1.7')),
    uploadFile: jest.fn(async () => ({ storagePath: 'u/p/bom-items/i1/3d/2_plate-from-drawing.step' })),
    getSignedUrl: jest.fn(async (p: string) => `https://signed/${p}`),
  };
  const interpretations = {
    documentOf: jest.fn(async () => drawing.document ?? null),
    interpretSheet: jest.fn(async () => ({ result: { status: 'interpreted', model: 'claude-x', sheet: {}, interpretation }, sheet: { version: 'sheet_v3', status: 'ok', pages: drawing.pages ?? 1 } })),
  };
  const materials = { resolveDensityKgM3: jest.fn(async () => 7930) };
  const analysisRuns = { start: jest.fn(async () => ({ ran: [] })) };
  // The audit trail keeps only the metadata keys listed for an action (audit-actions.ts) and drops the rest without a word: a key
  // this service writes and the list does not name would never reach a row. Here it fails the build instead.
  const listed = async (event: { action: string; meta?: Row }) => {
    const allowed: readonly string[] = AUDIT_ACTIONS[event.action as AuditAction];
    const dropped = Object.keys(event.meta ?? {}).filter(key => !allowed.includes(key));
    if (dropped.length > 0) throw new Error(`${event.action} would lose ${dropped.join(', ')}: not in AUDIT_ACTIONS`);
  };
  const audit = { record: jest.fn(listed), recordBestEffort: jest.fn(listed) };
  const database = { getUserClient: () => db.client, getPrivilegedClient: () => db.client };
  const previews = { ofFile: jest.fn(async (p: string) => ({ status: 'ready', modelUrl: `https://signed/${p.replace(/\.step$/, '.stl')}` })) };
  const service = new DrawingModelsService(database as never, items as never, files as never, interpretations as never, materials as never, analysisRuns as never, audit as never, previews as never);
  const caller = { userId: 'u', organizationId: 'o', accessToken: 't' };
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
  return { service, db, item, items, files, interpretations, materials, analysisRuns, audit, previews, caller, settle };
}

describe('DrawingModelsService', () => {
  let post: jest.SpyInstance;
  afterEach(() => post?.mockRestore());

  it('answers at once with the build building, then keeps a verified solid as the part model and costs the part again', async () => {
    const s = setup();
    post = jest.spyOn(cadEngineHttp, 'post').mockResolvedValue(engine('verified', null));
    const started = await s.service.build('i1', s.caller);
    expect(started.status).toBe('building');
    await s.settle();

    expect(post).toHaveBeenCalledWith(expect.stringMatching(/\/drawing\/build$/), expect.objectContaining({ name: 'Plate', densityGCm3: 7.93 }), expect.anything());
    expect(s.items.update).toHaveBeenCalledWith('i1', { file3dPath: 'u/p/bom-items/i1/3d/2_plate-from-drawing.step', fileStepPath: 'u/p/bom-items/i1/3d/2_plate-from-drawing.step' }, 'u', 't');
    expect(s.analysisRuns.start).toHaveBeenCalledWith({ bomItemId: 'i1', userId: 'u', organizationId: 'o', token: 't' });
    const latest = await s.service.latest('i1', s.caller);
    expect(latest).toMatchObject({ status: 'verified', adopted: true, current: true, versions: { sheet: 'sheet_v3', builder: 'd3b_3', verifier: 'd3v_2' } });
    expect(latest?.units).toEqual({ unit: 'mm', status: 'stated', converted: false, confirmed: true, why: 'The drawing states millimetres (t4)' });
    expect(s.audit.recordBestEffort).toHaveBeenCalledWith(expect.objectContaining({ action: 'drawing_model.adopted', meta: expect.objectContaining({ unit: 'mm', unitConfirmed: true }) }));
  });

  it('a drawing in inches whose unit is confirmed is the part model, and its unit is kept with the solid, its build and its adoption', async () => {
    const s = setup();
    post = jest.spyOn(cadEngineHttp, 'post').mockResolvedValue(engine('verified', null, inches));
    await s.service.build('i1', s.caller);
    await s.settle();
    expect(s.items.update).toHaveBeenCalledTimes(1);
    expect((await s.service.latest('i1', s.caller))?.units).toEqual({ unit: 'inch', status: 'stated', converted: true, confirmed: true, why: 'The drawing states inches (t4)' });
    const meta = expect.objectContaining({ unit: 'inch', unitStatus: 'stated', unitConverted: true, unitConfirmed: true });
    expect(s.audit.recordBestEffort).toHaveBeenCalledWith(expect.objectContaining({ action: 'drawing_model.built', meta }));
    expect(s.audit.recordBestEffort).toHaveBeenCalledWith(expect.objectContaining({ action: 'drawing_model.adopted', meta }));
  });

  it.each([
    ['answers no unit record (an engine from before the unit contract)', null, /did not say what unit/],
    ['could not tell the unit', { unit: null, status: 'unknown', converted: false, mmPerUnit: null, ok: false, why: 'The drawing does not state its unit, and it states no scale' }, /does not state its unit/],
    ['inferred inches from the scale', { ...inches, status: 'inferred', ok: false, why: 'The drawing does not state its unit; the scale shows inches' }, /shows inches/],
    ['found both units stated', { ...inches, status: 'mixed', ok: false, why: 'The drawing states both millimetres and inches (dual dimensions)' }, /both millimetres and inches/],
    ['found the solid 25.4 times off the paper', { ...millimetres, ok: false, why: 'The drawing states millimetres (t4)' }, /states millimetres/],
  ])('a solid the engine calls verified but whose engine %s never becomes the part model on its own', async (_name, units, reason) => {
    const s = setup();
    post = jest.spyOn(cadEngineHttp, 'post').mockResolvedValue(engine('verified', null, units));
    await s.service.build('i1', s.caller);
    await s.settle();
    // Not the part's model: analysis, CAM and cost keep running from the drawing's measurement, not from this solid.
    expect(s.items.update).not.toHaveBeenCalled();
    expect(s.analysisRuns.start).not.toHaveBeenCalled();
    expect(s.audit.recordBestEffort).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'drawing_model.adopted' }));
    const latest = await s.service.latest('i1', s.caller);
    expect(latest).toMatchObject({ status: 'needs_review', adopted: false });
    expect(latest?.reason).toMatch(reason);
    expect(latest?.units?.confirmed ?? false).toBe(false);
  });

  it('a solid whose unit an engineer must confirm becomes the part model only by an approval, recorded with its unit', async () => {
    const s = setup();
    const inferred = { ...inches, status: 'inferred', ok: false, why: 'The drawing does not state its unit; the scale shows inches' };
    post = jest.spyOn(cadEngineHttp, 'post').mockResolvedValue(engine('needs_review', inferred.why, inferred));
    await s.service.build('i1', s.caller);
    await s.settle();
    expect(s.items.update).not.toHaveBeenCalled();
    const approved = await s.service.approve('i1', s.caller);
    expect(approved).toMatchObject({ status: 'needs_review', adopted: true, units: { unit: 'inch', status: 'inferred', converted: true, confirmed: false } });
    expect(s.audit.record).toHaveBeenCalledWith(expect.objectContaining({
      action: 'drawing_model.approved', actor: { kind: 'user', userId: 'u' }, meta: expect.objectContaining({ unit: 'inch', unitStatus: 'inferred', unitConfirmed: false }),
    }));
    expect(s.audit.recordBestEffort).toHaveBeenCalledWith(expect.objectContaining({ action: 'drawing_model.adopted', meta: expect.objectContaining({ approved: true, unitStatus: 'inferred' }) }));
    expect(s.analysisRuns.start).toHaveBeenCalledTimes(1);
  });

  it('keeps a solid the verifier left for review beside the part, which keeps its drawing-measured cost, until an engineer approves it', async () => {
    const s = setup();
    post = jest.spyOn(cadEngineHttp, 'post').mockResolvedValue(engine('needs_review', 'the front view v1: 3 of its 40 lines are not on the solid'));
    await s.service.build('i1', s.caller);
    await s.settle();
    expect(s.items.update).not.toHaveBeenCalled();
    expect(s.analysisRuns.start).not.toHaveBeenCalled();
    // the solid is shown from its mesh, made by the model preview queue as soon as it was stored: an engineer approves what they see
    expect(s.previews.ofFile).toHaveBeenCalledWith('u/p/bom-items/i1/3d/2_plate-from-drawing.step', 'o', 'u');
    expect(await s.service.latest('i1', s.caller)).toMatchObject({
      status: 'needs_review', adopted: false, stepUrl: 'https://signed/u/p/bom-items/i1/3d/2_plate-from-drawing.step',
      preview: { status: 'ready', modelUrl: 'https://signed/u/p/bom-items/i1/3d/2_plate-from-drawing.stl' },
    });

    const approved = await s.service.approve('i1', s.caller);
    expect(approved).toMatchObject({ status: 'needs_review', adopted: true });
    expect(approved.approvedAt).not.toBeNull();
    expect(s.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'drawing_model.approved', actor: { kind: 'user', userId: 'u' }, meta: expect.objectContaining({ mismatches: 1 }) }));
    expect(s.analysisRuns.start).toHaveBeenCalledTimes(1);
  });

  it('a verified solid is still kept for review when the interpretation has something for an engineer', async () => {
    const s = setup();
    s.interpretations.interpretSheet.mockResolvedValueOnce({ result: { status: 'interpreted', model: 'claude-x', sheet: {}, interpretation: { ...interpretation, review: ['t9 is a reference size'] } }, sheet: { version: 'sheet_v3', status: 'ok' } } as never);
    post = jest.spyOn(cadEngineHttp, 'post').mockResolvedValue(engine('verified', null));
    await s.service.build('i1', s.caller);
    await s.settle();
    expect(await s.service.latest('i1', s.caller)).toMatchObject({ status: 'needs_review', adopted: false, reason: "The drawing's interpretation needs an engineer: t9 is a reference size" });
    expect(s.items.update).not.toHaveBeenCalled();
  });

  it("the engine's refusal is kept as the reason nothing was built", async () => {
    const s = setup();
    post = jest.spyOn(cadEngineHttp, 'post').mockRejectedValue(Object.assign(new Error('422'), { isAxiosError: true, response: { status: 422, data: { detail: 'the profile view v2 has no closed outline' } } }));
    await s.service.build('i1', s.caller);
    await s.settle();
    expect(await s.service.latest('i1', s.caller)).toMatchObject({ status: 'not_built', reason: 'the profile view v2 has no closed outline', stepUrl: null, preview: null });
    expect(s.previews.ofFile).not.toHaveBeenCalled();
    expect(s.files.uploadFile).not.toHaveBeenCalled();
  });

  it('a drawing that is not a vector PDF is not sent to be built', async () => {
    const s = setup();
    s.interpretations.interpretSheet.mockResolvedValueOnce({ result: { status: 'not_vector', reason: 'The sizes are outlines, not text.', sheetVersion: 'sheet_v3' }, sheet: null } as never);
    post = jest.spyOn(cadEngineHttp, 'post');
    await s.service.build('i1', s.caller);
    await s.settle();
    expect(post).not.toHaveBeenCalled();
    expect(await s.service.latest('i1', s.caller)).toMatchObject({ status: 'not_vector', reason: 'The sizes are outlines, not text.' });
  });

  it('classes every page of the file first and keeps the record with the build: a drawing of one sheet is the part model as before', async () => {
    const s = setup({}, { document: documentOf('vector') });
    post = jest.spyOn(cadEngineHttp, 'post').mockResolvedValue(engine('verified', null));
    await s.service.build('i1', s.caller);
    await s.settle();

    expect(s.interpretations.documentOf).toHaveBeenCalledTimes(1);
    expect(s.db.rows[0].document).toMatchObject({ version: 'doc_v1', sha256: 'c'.repeat(64), pageCount: 1 });
    const latest = await s.service.latest('i1', s.caller);
    expect(latest).toMatchObject({ status: 'verified', adopted: true });
    expect(latest?.document).toEqual({ pageCount: 1, read: 1, pages: [{ page: 1, class: 'vector', readable: true, pxPerMm: null, sheet: null }] });
    expect(s.audit.recordBestEffort).toHaveBeenCalledWith(expect.objectContaining({ action: 'drawing_model.built', meta: expect.objectContaining({ status: 'verified', pages: 1, unreadSheets: 0 }) }));
  });

  it.each([
    ['another sheet of CAD lines', { document: documentOf('vector', 'vector'), pages: 2 }, 'Only sheet 1 of the drawing was read: sheet 2 is not checked against this solid.', 1],
    ['a sheet that is a picture and a page of notes', { document: documentOf('vector', 'bitmap', 'text_only'), pages: 3 }, 'Only sheet 1 of the drawing was read: sheets 2 and 3 are not checked against this solid.', 2],
    ['sheets the engine could not class', { document: null, pages: 3 }, 'Only sheet 1 of the drawing was read: sheets 2 and 3 are not checked against this solid.', 2],
    ['more pages than the sheet reader counted', { document: documentOf('vector', 'vector', 'vector'), pages: 1 }, 'Only sheet 1 of the drawing was read: sheets 2 and 3 are not checked against this solid.', 2],
  ])('a solid the engine verified is never the part model by itself when the drawing has %s', async (_what, drawing, reason, unread) => {
    const s = setup({}, drawing);
    post = jest.spyOn(cadEngineHttp, 'post').mockResolvedValue(engine('verified', null));
    await s.service.build('i1', s.caller);
    await s.settle();

    expect(await s.service.latest('i1', s.caller)).toMatchObject({ status: 'needs_review', reason, adopted: false });
    expect(s.items.update).not.toHaveBeenCalled();
    expect(s.analysisRuns.start).not.toHaveBeenCalled();
    expect(s.audit.recordBestEffort).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'drawing_model.adopted' }));
    expect(s.audit.recordBestEffort).toHaveBeenCalledWith(expect.objectContaining({ action: 'drawing_model.built', meta: expect.objectContaining({ status: 'needs_review', unreadSheets: unread }) }));

    // An engineer who has the whole drawing approves it: only then is it the part's model.
    expect(await s.service.approve('i1', s.caller)).toMatchObject({ status: 'needs_review', adopted: true });
    expect(s.analysisRuns.start).toHaveBeenCalledTimes(1);
  });

  it('a build that fails after the pages were classed still keeps what each sheet is', async () => {
    const s = setup({}, { document: documentOf('vector', 'bitmap'), pages: 2 });
    s.interpretations.interpretSheet.mockRejectedValueOnce(new Error('the model did not answer'));
    post = jest.spyOn(cadEngineHttp, 'post');
    await s.service.build('i1', s.caller);
    await s.settle();

    const latest = await s.service.latest('i1', s.caller);
    expect(latest).toMatchObject({ status: 'failed', reason: 'The solid could not be built: build it again.' });
    expect(latest?.document?.pages.map(page => page.class)).toEqual(['vector', 'bitmap']);
    expect(s.audit.recordBestEffort).toHaveBeenCalledWith(expect.objectContaining({ action: 'drawing_model.built', meta: expect.objectContaining({ status: 'failed', pages: 2 }) }));
  });

  it('a second sheet that is blank holds nothing back', async () => {
    const s = setup({}, { document: documentOf('vector', 'blank'), pages: 2 });
    post = jest.spyOn(cadEngineHttp, 'post').mockResolvedValue(engine('verified', null));
    await s.service.build('i1', s.caller);
    await s.settle();
    expect(await s.service.latest('i1', s.caller)).toMatchObject({ status: 'verified', adopted: true });
  });

  it('a drawing whose sheets are pictures is not built, and the build says what each sheet is', async () => {
    const s = setup({}, { document: documentOf('bitmap', 'bitmap', 'bitmap') });
    s.interpretations.interpretSheet.mockResolvedValueOnce({ result: { status: 'not_vector', reason: 'The page has no drawn lines to read: it is a picture of a drawing.', sheetVersion: 'sheet_v3' }, sheet: null } as never);
    post = jest.spyOn(cadEngineHttp, 'post');
    await s.service.build('i1', s.caller);
    await s.settle();

    expect(post).not.toHaveBeenCalled();
    const latest = await s.service.latest('i1', s.caller);
    expect(latest).toMatchObject({ status: 'not_vector', stepUrl: null });
    expect(latest?.document?.pages).toEqual([1, 2, 3].map(page => ({ page, class: 'bitmap', readable: false, pxPerMm: 11.8, sheet: null })));
    expect(s.audit.recordBestEffort).toHaveBeenCalledWith(expect.objectContaining({ action: 'drawing_model.built', meta: expect.objectContaining({ status: 'not_vector', pages: 3, unreadSheets: null }) }));
  });

  it('refuses a part with its own model, a second build while one runs, and an approval with nothing to approve', async () => {
    await expect(setup({ file3dPath: 'own.step', fileStepPath: 'own.step' }).service.build('i1', { userId: 'u', organizationId: 'o', accessToken: 't' })).rejects.toBeInstanceOf(BadRequestException);
    const s = setup();
    post = jest.spyOn(cadEngineHttp, 'post').mockReturnValue(new Promise(() => undefined));
    await s.service.build('i1', s.caller);
    await expect(s.service.build('i1', s.caller)).rejects.toThrow('A solid is already being built');
    await expect(s.service.approve('i1', s.caller)).rejects.toThrow('no solid built from this part');
  });
  describe('where the part\'s geometry comes from', () => {
    it('a verified solid that became the part\'s model is reconstructed and verified, with its build, its checker and its unit', async () => {
      const s = setup();
      post = jest.spyOn(cadEngineHttp, 'post').mockResolvedValue(engine('verified', null, inches));
      await s.service.build('i1', s.caller);
      await s.settle();
      expect(await s.service.geometryOf('i1', s.caller)).toEqual({
        state: 'reconstructed', says: 'Built from the drawing and verified against it.',
        reconstruction: expect.objectContaining({ validation: 'verified', builder: 'd3b_3', verifier: 'd3v_2', unit: 'inch', unitConverted: true, approvedBy: null, approvedAt: null, fromCurrentDrawing: true }),
      });
    });

    it('a solid an engineer approved names the engineer and the day', async () => {
      const s = setup();
      s.db.profiles.push({ user_id: 'u', display_name: 'R. Engineer' });
      post = jest.spyOn(cadEngineHttp, 'post').mockResolvedValue(engine('needs_review', 'a size could not be measured'));
      await s.service.build('i1', s.caller);
      await s.settle();
      expect((await s.service.geometryOf('i1', s.caller)).state).toBe('drawing_only');   // waiting for an engineer: not the part's model
      await s.service.approve('i1', s.caller);
      const geometry = await s.service.geometryOf('i1', s.caller);
      expect(geometry.state).toBe('reconstructed');
      expect(geometry.reconstruction).toMatchObject({ validation: 'approved', approvedBy: { id: 'u', name: 'R. Engineer' } });
      expect(geometry.says).toMatch(/^Built from the drawing, approved by R\. Engineer on \d{4}-\d{2}-\d{2}\.$/);
    });

    it('a model uploaded over a reconstructed one makes the part native again, with nothing told to anybody', async () => {
      const s = setup();
      post = jest.spyOn(cadEngineHttp, 'post').mockResolvedValue(engine('verified', null));
      await s.service.build('i1', s.caller);
      await s.settle();
      Object.assign(s.item, { file3dPath: 'u/p/bom-items/i1/3d/9_uploaded.step', fileStepPath: 'u/p/bom-items/i1/3d/9_uploaded.step' });
      expect(await s.service.geometryOf('i1', s.caller)).toEqual({ state: 'native', says: "The customer's own CAD model.", reconstruction: null });
    });
  });
});
