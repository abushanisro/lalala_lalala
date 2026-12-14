import { UnprocessableEntityException } from '@nestjs/common';

import { cadEngineHttp } from '../../../common/resilience/engine-http';
import type { DrawingReadingView } from '../../../modules/bom-items/services/feature-tolerance.service';
import { DRAWING_PREFIX, GENERATED_PREFIX, NcProgramService } from '../../../modules/bom-items/services/nc-program.service';

jest.mock('../../../common/resilience/engine-http', () => ({
  ...jest.requireActual<Record<string, unknown>>('../../../common/resilience/engine-http'), cadEngineHttp: { post: jest.fn() },
}));
const post = cadEngineHttp.post as jest.Mock;

// A made-up milled part on a made-up mill. Every database read answers from `tables`; every write is recorded.
const MILL = { machine_name: 'Test Mill', machine_class: '3_axis_mill', location: 'India', specs: { rapid_traverse_mm_per_min: 30000, spindle_speed_rpm: 8000 } };
const LATHE = { ...MILL, machine_name: 'Test Lathe', machine_class: '2_axis_lathe' };

function fakeDb(tables: Record<string, unknown>, writes: { table: string; op: string; value?: unknown }[]) {
  const builder = (table: string) => {
    let op = 'select';
    let value: unknown;
    let id: unknown;
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'not', 'order', 'like', 'in']) b[m] = () => b;
    b.eq = (column: string, v: unknown) => { if (column === 'id') id = v; return b; };
    b.insert = (v: unknown) => { op = 'insert'; value = v; return b; };
    b.delete = () => { op = 'delete'; return b; };
    b.update = (v: unknown) => { op = 'update'; value = v; return b; };
    const answer = () => {
      if (op !== 'select') writes.push({ table, op, value });
      if (op === 'insert') return { data: { id: `new-${writes.length}`, file_name: (value as { file_name: string }).file_name, kind: 'mill', machine: {}, result: (value as { result: unknown }).result, total_s: 10, created_at: 'now' }, error: null };
      // A table given by id answers the row asked for (mhr_records: the machine of the line chosen).
      const t = tables[table] as { byId?: Record<string, unknown> } | undefined;
      if (t?.byId) return { data: t.byId[String(id)] ?? null, error: null };
      return { data: tables[table] ?? null, error: null };
    };
    b.single = async () => answer();
    b.maybeSingle = async () => {
      const r = answer();
      return { ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data };
    };
    b.then = (resolve: (v: unknown) => unknown) => Promise.resolve(answer()).then(resolve);
    return b;
  };
  const client = { from: builder };
  return { getUserClient: () => client, getPrivilegedClient: () => client };
}

function service(opts: { item?: Record<string, unknown>; machine?: Record<string, unknown>; lines?: unknown[]; machines?: Record<string, unknown>; earlier?: { id: string; file_name?: string; storage_path?: string }[]; reading?: Partial<DrawingReadingView> | null }) {
  const writes: { table: string; op: string; value?: unknown }[] = [];
  const item = { bomId: 'bom-1', fileStepPath: 'org/project/bom-items/item-1/3d/part.step', familyClassification: 'milled', materialGrade: 'Aluminium 6061', ...opts.item };
  const bomItems = { findOne: jest.fn(async () => item), getProjectIdForBOM: jest.fn(async () => 'project-1') };
  const files = {
    download: jest.fn(async () => Buffer.from('ISO-10303-21;')),
    uploadFile: jest.fn(async (f: { originalname: string }) => ({ storagePath: `stored/${f.originalname}` })),
    deleteFile: jest.fn(async () => undefined),
  };
  const db = fakeDb({
    process_cost_records: opts.lines ?? [{ mhr_id: 'mhr-1', machine_name: 'Test Mill', machine_class: ((opts.machine ?? MILL) as { machine_class?: string }).machine_class, cycle_time: 10 }],
    mhr_records: opts.machines ? { byId: opts.machines } : (opts.machine ?? MILL),
    bom_item_nc_programs: opts.earlier ?? [],
  }, writes);
  const drawings = { drawingReadingView: jest.fn(async () => (opts.reading === undefined || opts.reading === null ? null : { holes: [], features: [], questions: [], ...opts.reading })) };
  const svc = new NcProgramService(bomItems as never, files as never, db as never, drawings as never);
  return { svc, writes, files, bomItems };
}

const GENERATION = {
  version: 'cam-gen-1', material_group: 'aluminium', tools: [{ number: 1 }], stock_mm: [104, 84, 33],
  volumes_mm3: { stock: 1, part: 1, to_remove: 1, reached: 1 }, unreached_pct: 2.5, holes: { drilled: 5, found: 5 },
  assumptions: ['cutting data for aluminium'], warnings: ['threads are not modelled'],
  programs: [{ name: 'SETUP 1 - TOP', frame: 'top', gcode: '%\nO0001\n%\n' }, { name: 'SETUP 2 - BOTTOM, FLIPPED', frame: 'bottom', gcode: '%\nO0002\n%\n' }],
};
const input = { id: 'item-1', userId: 'user-1', organizationId: 'org-1', token: 'token' };

/** The engine's answer to /cam/nc-times: every program sent, timed as `result` on every machine asked for. */
function timesAnswer(form: unknown, result: Record<string, unknown>) {
  const text = (form as { getBuffer?: () => Buffer } | undefined)?.getBuffer?.().toString('latin1') ?? '';
  const programs = (text.match(/name="programs"/g) ?? []).length;
  const keys = (JSON.parse(/name="machines"\r\n\r\n(.*)\r\n/.exec(text)?.[1] ?? '[]') as { key: string }[]).map((m) => m.key);
  return { data: { programs: Array.from({ length: programs }, () => ({ name: 'p', times: Object.fromEntries(keys.map((k) => [k, { ...result }])) })) } };
}

beforeEach(() => post.mockReset());

describe('NC programs generated from a part\'s 3D model', () => {
  it('plans on the engine with the part\'s cutting group and the machine\'s spindle limit, then times and keeps every setup', async () => {
    post.mockImplementation((url: string, form: unknown) => Promise.resolve(url.endsWith('/cam/generate') ? { data: GENERATION } : timesAnswer(form, { total_s: 10, complete: true })));
    const { svc, writes } = service({});
    const kept = await svc.generate(input);

    expect(post.mock.calls.map((c) => (c[0] as string).replace(/^.*(\/cam\/)/, '$1'))).toEqual(['/cam/generate', '/cam/nc-times']);
    const inserts = writes.filter((w) => w.op === 'insert').map((w) => w.value as { file_name: string; result: { generated: Record<string, unknown> } });
    expect(inserts.map((r) => r.file_name)).toEqual([`${GENERATED_PREFIX}1-top.nc`, `${GENERATED_PREFIX}2-bottom-flipped.nc`]);
    expect(inserts[0].result.generated).toMatchObject({ setup: 'SETUP 1 - TOP', setupIndex: 1, setups: 2, materialGroup: 'aluminium', unreachedPct: 2.5 });
    expect(inserts[0].result.generated.assumptions).toContain("spindle held to Test Mill's 8,000 rpm (machine record: spindle_speed_rpm)");
    expect(kept).toHaveLength(2);
  });

  it('times a part of more setups than one engine call takes in several calls, every setup kept in order', async () => {
    const programs = Array.from({ length: 35 }, (_, i) => ({ name: `SETUP ${i + 1} - INDEXED`, frame: 'indexed', gcode: `%\nO${i + 1}\n%\n` }));
    post.mockImplementation((url: string, form: unknown) => Promise.resolve(url.endsWith('/cam/generate') ? { data: { ...GENERATION, programs } } : timesAnswer(form, { total_s: 10, complete: true })));
    const { svc, writes } = service({});
    const kept = await svc.generate(input);
    const sizes = post.mock.calls.filter((c) => (c[0] as string).endsWith('/cam/nc-times'))
      .map((c) => ((c[1] as { getBuffer: () => Buffer }).getBuffer().toString('latin1').match(/name="programs"/g) ?? []).length);
    expect(sizes).toEqual([24, 11]);
    expect(kept).toHaveLength(35);
    const inserts = writes.filter((w) => w.op === 'insert').map((w) => w.value as { result: { generated: { setupIndex: number } } });
    expect(inserts.map((r) => r.result.generated.setupIndex)).toEqual(Array.from({ length: 35 }, (_, i) => i + 1));
  });

  it('generates a part once when it is asked again while it runs (the panel, the analysis run and an Apply), and again after', async () => {
    post.mockImplementation((url: string, form: unknown) => Promise.resolve(url.endsWith('/cam/generate') ? { data: GENERATION } : timesAnswer(form, { total_s: 10 })));
    const { svc } = service({});
    const [first, second] = await Promise.all([svc.generate(input), svc.generate({ ...input, token: 'another' })]);
    expect(second).toBe(first);
    expect(post.mock.calls.filter((c) => (c[0] as string).endsWith('/cam/generate'))).toHaveLength(1);
    await svc.generate(input);                                                                     // the first is over: a new one runs
    expect(post.mock.calls.filter((c) => (c[0] as string).endsWith('/cam/generate'))).toHaveLength(2);
  });

  it('replaces the part\'s earlier generated programs, after the new ones are timed', async () => {
    const order: string[] = [];
    post.mockImplementation((url: string, form: unknown) => { order.push(url.replace(/^.*\/cam\//, '')); return Promise.resolve(url.endsWith('/cam/generate') ? { data: GENERATION } : timesAnswer(form, { total_s: 10 })); });
    const { svc, writes } = service({ earlier: [{ id: 'old-1', file_name: `${GENERATED_PREFIX}1-top.nc`, storage_path: 'stored/old.nc' }] });
    await svc.generate(input);
    const ops = writes.map((w) => w.op);
    expect(ops.indexOf('delete')).toBeGreaterThan(-1);
    expect(ops.indexOf('delete')).toBeLessThan(ops.indexOf('insert'));
    expect(order).toEqual(['generate', 'nc-times']);
  });

  it('a timing that fails leaves the earlier programs as they were', async () => {
    post.mockImplementation(async (url: string) => {
      if (url.endsWith('/cam/generate')) return { data: GENERATION };
      throw Object.assign(new Error('bad'), { response: { status: 422, data: { detail: 'unreadable' } } });
    });
    const { svc, writes } = service({ earlier: [{ id: 'old-1', file_name: `${GENERATED_PREFIX}1-top.nc` }] });
    await expect(svc.generate(input)).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(writes.filter((w) => w.op !== 'select')).toEqual([]);
  });

  it('on a lathe asks the engine to turn the part, and times each op as a lathe program', async () => {
    const forms: string[] = [];
    post.mockImplementation(async (url: string, form: { getBuffer?: () => Buffer }) => {
      forms.push(form.getBuffer ? form.getBuffer().toString('latin1') : '');
      return url.endsWith('/cam/generate') ? { data: GENERATION } : timesAnswer(form, { total_s: 10 });
    });
    const { svc, writes } = service({ machine: LATHE, item: { familyClassification: 'turned' } });
    await svc.generate(input);
    expect(forms[0]).toMatch(/name="kind"\r\n\r\nlathe/);
    expect(forms[1]).toMatch(/name="kind"\r\n\r\nlathe/);
    expect(writes.filter((w) => w.op === 'insert').every((w) => (w.value as { kind: string }).kind === 'lathe')).toBe(true);
  });

  it('sends the drawing\'s tapped threads and the spindle\'s power to the mill, and leaves external threads out', async () => {
    const forms: string[] = [];
    post.mockImplementation((url: string, form: { getBuffer?: () => Buffer }) => {
      forms.push(form.getBuffer ? form.getBuffer().toString('latin1') : '');
      return Promise.resolve(url.endsWith('/cam/generate') ? { data: GENERATION } : timesAnswer(form, { total_s: 10 }));
    });
    const drawingIntelligence = { threads: [
      { size: 'M6', count: 4 },                                   // pitch not written: ISO 261 coarse, 1.0
      { size: 'M10x1.25', pitch: 1.25, count: 2, lengthMm: 12 },
      { size: '1/4-20', count: 1 },                               // unified: 25.4 / 20 = 1.27
      { size: 'M20', count: 1, threadKind: 'external' },          // a thread on a shaft is not tapped
      { size: 'G 1/4', count: 1 },                                // a pipe thread size this cannot read
    ] };
    const { svc, writes } = service({ item: { drawingIntelligence }, machine: { ...MILL, specs: { ...MILL.specs, spindle_power_kw: 11 } } });
    await svc.generate(input);
    const threads: unknown = JSON.parse(/name="threads"\r\n\r\n(.*)\r\n/.exec(forms[0])?.[1] ?? 'null');
    expect(threads).toEqual([
      { size: 'M6', nominal_mm: 6, pitch_mm: 1, count: 4 },
      { size: 'M10x1.25', nominal_mm: 10, pitch_mm: 1.25, count: 2, length_mm: 12 },
      { size: '1/4-20', nominal_mm: 6.35, pitch_mm: 1.27, count: 1 },
    ]);
    expect(forms[0]).toMatch(/name="spindle_kw"\r\n\r\n11\r\n/);
    const kept = writes.find((w) => w.op === 'insert')?.value as { result: { generated: { assumptions: string[] } } } | undefined;
    expect(kept?.result.generated.assumptions).toContain('threads whose size could not be read, not tapped: G 1/4');
  });

  it('sends no threads when the part has no read drawing, so the engine says tapping was not generated', async () => {
    const forms: string[] = [];
    post.mockImplementation((url: string, form: { getBuffer?: () => Buffer }) => {
      forms.push(form.getBuffer ? form.getBuffer().toString('latin1') : '');
      return Promise.resolve(url.endsWith('/cam/generate') ? { data: GENERATION } : timesAnswer(form, { total_s: 10 }));
    });
    await service({}).svc.generate(input);
    expect(forms[0]).not.toMatch(/name="threads"/);
    expect(forms[0]).not.toMatch(/name="spindle_kw"/);
  });

  it('sends the model\'s tapped holes with no drawing, each size at the diameter the model draws it (a thread insert\'s wider drill too)', async () => {
    const forms: string[] = [];
    post.mockImplementation((url: string, form: { getBuffer?: () => Buffer }) => {
      forms.push(form.getBuffer ? form.getBuffer().toString('utf8') : '');
      return Promise.resolve(url.endsWith('/cam/generate') ? { data: GENERATION } : timesAnswer(form, { total_s: 10 }));
    });
    const hole = (id: string, diameter: number, spec: string, variant = 'threaded') => ({ id, type: 'SimpleHole', variant, params: { diameter_mm: diameter, spec, depth_mm: 10 } });
    const featureGraph = { machining_features: { features: [
      hole('b1', 4.976, 'M6×1.0'), hole('b2', 4.976, 'M6×1.0'),       // M6 at its tap drill
      hole('b3', 6.502, 'M6×1.0'),                                    // M6 thread insert: 6.5 mm
      hole('b4', 8.382, 'M10×1.5'),
      hole('b5', 12, '', 'blind'),                                     // a plain hole is not tapped
    ] } };
    await service({ item: { featureGraph } }).svc.generate(input);
    const threads: unknown = JSON.parse(/name="threads"\r\n\r\n(.*)\r\n/.exec(forms[0])?.[1] ?? 'null');
    expect(threads).toEqual([
      { size: 'M6×1.0', nominal_mm: 6, pitch_mm: 1, count: 2, drill_mm: 4.976 },
      { size: 'M6×1.0', nominal_mm: 6, pitch_mm: 1, count: 1, drill_mm: 6.502 },
      { size: 'M10×1.5', nominal_mm: 10, pitch_mm: 1.5, count: 1, drill_mm: 8.382 },
    ]);
  });

  it('takes a size the model tapped from the model (its holes and drill) with the drawing\'s pitch and length, and the drawing\'s other sizes', async () => {
    const forms: string[] = [];
    post.mockImplementation((url: string, form: { getBuffer?: () => Buffer }) => {
      forms.push(form.getBuffer ? form.getBuffer().toString('utf8') : '');
      return Promise.resolve(url.endsWith('/cam/generate') ? { data: GENERATION } : timesAnswer(form, { total_s: 10 }));
    });
    const featureGraph = { machining_features: { features: Array.from({ length: 3 }, (_, i) => ({ id: `b${i}`, type: 'SimpleHole', variant: 'threaded', params: { diameter_mm: 8.8, spec: 'M10×1.5' } })) } };
    const drawingIntelligence = { threads: [{ size: 'M10x1.25', pitch: 1.25, count: 1, lengthMm: 12 }, { size: 'M4', count: 2 }] };
    await service({ item: { featureGraph, drawingIntelligence } }).svc.generate(input);
    const threads: unknown = JSON.parse(/name="threads"\r\n\r\n(.*)\r\n/.exec(forms[0])?.[1] ?? 'null');
    expect(threads).toEqual([
      { size: 'M10x1.25', nominal_mm: 10, pitch_mm: 1.25, count: 3, length_mm: 12, drill_mm: 8.8 },
      { size: 'M4', nominal_mm: 4, pitch_mm: 0.7, count: 2 },
    ]);
  });

  it('plans a lathe + mill route on its lathe, though the mill\'s line runs longer: the part is turned, not milled whole', async () => {
    const forms: string[] = [];
    post.mockImplementation(async (url: string, form: { getBuffer?: () => Buffer }) => {
      forms.push(form.getBuffer ? form.getBuffer().toString('latin1') : '');
      return url.endsWith('/cam/generate') ? { data: GENERATION } : timesAnswer(form, { total_s: 10 });
    });
    // As Apply writes the route: every line notes it, and the route is named by its lathe's class.
    const notes = 'auto_fill_from_route:2_axis_lathe';
    const { svc, writes } = service({
      item: { familyClassification: 'turned' },
      lines: [
        { mhr_id: 'mill', machine_name: 'Test Mill', machine_class: '3_axis_mill', cycle_time: 400, notes },
        { mhr_id: 'lathe', machine_name: 'Test Lathe', machine_class: '2_axis_lathe', cycle_time: 60, notes },
      ],
      machines: { mill: MILL, lathe: LATHE },
    });
    await svc.generate(input);
    expect(forms[0]).toMatch(/name="kind"\r\n\r\nlathe/);
    const inserts = writes.filter((w) => w.op === 'insert').map((w) => w.value as { kind: string; machine: { name: string } });
    expect(inserts.length).toBeGreaterThan(0);
    expect(inserts.every((r) => r.kind === 'lathe' && r.machine.name === 'Test Lathe')).toBe(true);
  });

  it('mills from the piece the quote buys: the costing\'s stock goes to the engine, and none when the costing chooses none', async () => {
    const forms: string[] = [];
    post.mockImplementation((url: string, form: { getBuffer?: () => Buffer }) => {
      forms.push(form.getBuffer ? form.getBuffer().toString('utf8') : '');
      return Promise.resolve(url.endsWith('/cam/generate') ? { data: GENERATION } : timesAnswer(form, { total_s: 10 }));
    });
    const { svc } = service({});
    const camStockOf = jest.fn(async () => ({ form: 'rectangular_bar', sizesMm: [600, 450, 590.55] as [number, number, number] }));
    Object.assign(svc, { moduleRef: { get: () => ({ camStockOf }) } });
    await svc.generate(input);
    expect(forms[0]).toMatch(/name="stock_mm"\r\n\r\n\[600,450,590.55\]\r\n/);
    camStockOf.mockResolvedValueOnce(null as never);
    forms.length = 0;
    await svc.generate(input);
    expect(forms[0]).not.toMatch(/name="stock_mm"/);
  });

  it('turns from the bar or tube the quote buys: the lathe is asked for its stock, and a tube\'s bore goes with it', async () => {
    const forms: string[] = [];
    post.mockImplementation((url: string, form: { getBuffer?: () => Buffer }) => {
      forms.push(form.getBuffer ? form.getBuffer().toString('utf8') : '');
      return Promise.resolve(url.endsWith('/cam/generate') ? { data: { ...GENERATION, kind: 'lathe' } } : timesAnswer(form, { total_s: 10 }));
    });
    const { svc } = service({ machine: LATHE, item: { familyClassification: 'turned' } });
    const camStockOf = jest.fn(async (..._asked: unknown[]) => ({ form: 'round_tube', sizesMm: [90, 90, 26.4] as [number, number, number], boreMm: 60 }));
    Object.assign(svc, { moduleRef: { get: () => ({ camStockOf }) } });
    await svc.generate(input);
    expect(camStockOf.mock.calls[0]?.[3]).toBe('lathe');
    expect(forms[0]).toMatch(/name="stock_mm"\r\n\r\n\[90,90,26.4\]\r\n/);
    expect(forms[0]).toMatch(/name="stock_bore_mm"\r\n\r\n60\r\n/);
  });

  it('plans a part with no saved cost for the machine of the route an Apply would write, so its first cost has its cutting time', async () => {
    post.mockImplementation((url: string, form: unknown) => Promise.resolve(url.endsWith('/cam/generate') ? { data: GENERATION } : timesAnswer(form, { total_s: 10 })));
    const { svc, writes } = service({ lines: [], machines: { 'mhr-route': MILL } });
    const camMachineOf = jest.fn(async () => 'mhr-route');
    Object.assign(svc, { moduleRef: { get: () => ({ camStockOf: async () => null, camMachineOf }) } });
    await svc.generate(input);
    expect(camMachineOf).toHaveBeenCalledWith('item-1', 'user-1', 'token', undefined);
    expect(writes.filter((w) => w.table === 'bom_item_nc_programs' && w.op === 'insert')).toHaveLength(2);
    // With no route to take a machine from either (no place the part is made in), there is still nothing to time on.
    camMachineOf.mockResolvedValueOnce(null as never);
    await expect(svc.generate(input)).rejects.toThrow("this part's applied route has no CNC mill or lathe");
  });

  it('plans on the new route\'s machine, not the saved cost\'s, when asked to (a part whose family the analysis has just changed)', async () => {
    const asked: string[] = [];
    post.mockImplementation((url: string, form: { getBuffer?: () => Buffer }) => {
      if (url.endsWith('/cam/generate')) asked.push(/name="kind"\r\n\r\n(\w+)/.exec(form.getBuffer ? form.getBuffer().toString('utf8') : '')?.[1] ?? '');
      return Promise.resolve(url.endsWith('/cam/generate') ? { data: GENERATION } : timesAnswer(form, { total_s: 10 }));
    });
    // Its saved cost lines are a lathe's (it was costed as a turned part); the route an Apply would write now is a mill's.
    const { svc } = service({ lines: [{ mhr_id: 'mhr-lathe', machine_name: 'Old Lathe', machine_class: LATHE.machine_class, cycle_time: 10 }], machines: { 'mhr-lathe': LATHE, 'mhr-route': MILL } });
    const camMachineOf = jest.fn(async () => 'mhr-route');
    Object.assign(svc, { moduleRef: { get: () => ({ camStockOf: async () => null, camMachineOf }) } });
    await svc.generateOnNewRoute(input);
    expect(asked).toEqual(['mill']);
    // Left to its saved lines, it is planned on the lathe they name.
    await svc.generate(input);
    expect(asked).toEqual(['mill', 'lathe']);
    // With no route to take a machine from, the saved lines' machine is all there is.
    camMachineOf.mockResolvedValue(null as never);
    await svc.generateOnNewRoute(input);
    expect(asked).toEqual(['mill', 'lathe', 'lathe']);
  });

  it('sends what the drawing asks of the milling (precision), and nothing when it asks nothing', async () => {
    const forms: string[] = [];
    post.mockImplementation(async (url: string, form: unknown) => {
      if (url.endsWith('/cam/generate')) {
        forms.push((form as { getBuffer: () => Buffer }).getBuffer().toString('latin1'));
        return { data: GENERATION };
      }
      return timesAnswer(form, { total_s: 60, complete: true, operations: [] });
    });
    const drawn = {
      surfaceFinishRa: 0.8, tightestToleranceMm: 0.04,
      drawingIntelligence: { clearanceHoles: [{ diameterMm: 8, tolerancePlus: 0.015, toleranceMinus: -0.005 }, { diameterMm: 5, tolerancePlus: 0, toleranceMinus: 0 }] },
    };
    const { svc } = service({ item: drawn });
    const getCapabilityRules = jest.fn(async () => ({ rules: { jigBorePositionToleranceMm: 0.0254 }, missing: [] }));
    Object.assign(svc, { moduleRef: { get: () => ({ camStockOf: async () => null, getCapabilityRules }) } });
    await svc.generate(input);
    const sent = JSON.parse(/name="precision"\r\n\r\n(.*)\r\n/.exec(forms[0] ?? '')?.[1] ?? 'null') as unknown;
    // The hole with no band is not sent; 0.04 is within the Reaming rule (above the jig-boring limit, within 0.05).
    expect(sent).toEqual({ ra_um: 0.8, tightest_mm: 0.04, holes: [{ diameter: 8, span: 0.02 }], ream_smallest: true });
    forms.length = 0;
    const plain = service({});
    Object.assign(plain.svc, { moduleRef: { get: () => ({ camStockOf: async () => null }) } });
    await plain.svc.generate(input);
    expect(forms[0]).not.toMatch(/name="precision"/);
  });

  it('refuses a part with no 3D model and no read drawing, and says what the engine could not do', async () => {
    await expect(service({ item: { fileStepPath: undefined, file3dPath: undefined } }).svc.generate(input)).rejects.toThrow(/no 3D model and no read drawing/);
    post.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 422, data: { detail: 'the model has no volume' } } }));
    await expect(service({}).svc.generate(input)).rejects.toThrow('Toolpaths could not be generated from this model: the model has no volume');
  });
});

describe('a part\'s programs re-timed on each mill its routes are priced on (timeOn)', () => {
  const MILL_ID = '11111111-1111-4111-8111-111111111111';
  const program = (byMachine?: Record<string, unknown>) => ({
    id: 'p-1', file_name: `${GENERATED_PREFIX}1-top.nc`, kind: 'mill', storage_path: 'stored/p1.nc', machine: { name: 'Generating Mill' },
    result: { total_s: 600, complete: true, operations: [{ label: 'ROUGH', total_s: 600 }], ...(byMachine ? { byMachine } : {}) },
  });
  function timer(rows: unknown[], machine = MILL) {
    const writes: { table: string; op: string; value?: unknown }[] = [];
    const files = { download: jest.fn(() => Promise.resolve(Buffer.from('G1 X1 F100'))) };
    const db = fakeDb({ bom_item_nc_programs: rows, mhr_records: [{ id: MILL_ID, ...machine }] }, writes);
    return { svc: new NcProgramService({} as never, files as never, db as never, {} as never), writes, files };
  }

  it('times each program on the machine, with its top spindle speed, and keeps the time with the program', async () => {
    post.mockImplementation((_url: string, form: unknown) => Promise.resolve(timesAnswer(form, { total_s: 900, complete: true, operations: [{ label: 'ROUGH', total_s: 900 }], warnings: [{ code: 'spindle_limit' }] })));
    const { svc, writes } = timer([program()]);
    const [row] = await svc.timeOn('item-1', 'token', [MILL_ID]);
    const calls = post.mock.calls as unknown[][];
    const form = calls[0]?.[1] as { _streams?: unknown[] };
    expect(String(form._streams?.join(''))).toContain('"spindle_limit_rpm":8000');
    const kept = (row as { result: { byMachine: Record<string, { total_s: number; machineName: string; spindleHeld: boolean }> } }).result.byMachine[MILL_ID];
    expect(kept).toMatchObject({ total_s: 900, machineName: 'Test Mill', spindleHeld: true });
    expect(writes.filter((w) => w.op === 'update')).toHaveLength(1);
  });

  it('a program already timed on the machine as it is now is not timed again', async () => {
    const { svc, writes, files } = timer([program()]);
    post.mockImplementation((_url: string, f: unknown) => Promise.resolve(timesAnswer(f, { total_s: 900, complete: true, operations: [] })));
    const [first] = await svc.timeOn('item-1', 'token', [MILL_ID]);
    post.mockClear();
    const again = timer([first]);
    await again.svc.timeOn('item-1', 'token', [MILL_ID]);
    expect(post).not.toHaveBeenCalled();
    expect(again.writes.filter((w) => w.op === 'update')).toHaveLength(0);
    expect(files.download).toHaveBeenCalledTimes(1);
    expect(writes).toHaveLength(1);
  });

  it('a machine with no rapid traverse on its record, or an engine that does not answer, leaves the program untimed on it', async () => {
    const noRapid = timer([program()], { ...MILL, specs: { spindle_speed_rpm: 8000 } } as typeof MILL);
    await noRapid.svc.timeOn('item-1', 'token', [MILL_ID]);
    expect(post).not.toHaveBeenCalled();
    post.mockRejectedValue(new Error('down'));
    const down = timer([program()]);
    const [row] = await down.svc.timeOn('item-1', 'token', [MILL_ID]);
    expect((row as { result: { byMachine?: Record<string, unknown> } }).result.byMachine?.[MILL_ID]).toBeUndefined();
  });
});

describe('NC programs planned from the 2D drawing of a part with no 3D model', () => {
  const noModel = { fileStepPath: undefined, file3dPath: undefined };
  const BLOCK = { kind: 'block' as const, lengthMm: 200, widthMm: 120, heightMm: 40 };
  const DRAWN = { ...GENERATION, version: 'cam-draw-1', source: 'drawing', programs: [{ name: 'SETUP 1 - TOP', frame: 'drawing', gcode: '%\nO0001\n%\n' }] };

  it('sends the kept form, holes and features to the engine, and keeps each setup timed as an estimate under its own name', async () => {
    const bodies: unknown[] = [];
    post.mockImplementation((url: string, body: unknown) => {
      bodies.push(body);
      return Promise.resolve(url.endsWith('/cam/generate-from-drawing') ? { data: DRAWN } : timesAnswer(body, { total_s: 90, complete: true }));
    });
    const reading = {
      shape: BLOCK,
      holes: [{ diameterMm: 6.8, depthMm: 15, count: 4, thread: 'M8', face: 'top' as const }],
      features: [{ kind: 'pocket' as const, face: null, lengthMm: 60, widthMm: 40, depthMm: 10, through: false, cornerRadiusMm: 5, count: 1, stated: 'pocket 60 x 40 x 10', unsure: false }],
      questions: [{ question: 'Is the pocket 10 mm deep?', options: [], recommended: 0 }],
    };
    const { svc, writes } = service({ item: noModel, reading });
    await svc.generate(input);

    expect(post.mock.calls.map((c) => (c[0] as string).replace(/^.*(\/cam\/)/, '$1'))).toEqual(['/cam/generate-from-drawing', '/cam/nc-times']);
    expect(bodies[0]).toMatchObject({
      form: { kind: 'block', length_mm: 200, width_mm: 120, height_mm: 40 }, material: 'aluminium', max_rpm: 8000,
      features: [
        { kind: 'hole', face: 'top', count: 4, diameter_mm: 6.8, depth_mm: 15, thread: { size: 'M8', nominal_mm: 8, pitch_mm: 1.25 } },
        { kind: 'pocket', face: 'top', count: 1, length_mm: 60, width_mm: 40, depth_mm: 10, corner_radius_mm: 5 },
      ],
    });
    const inserts = writes.filter((w) => w.op === 'insert').map((w) => w.value as { file_name: string; kind: string; result: { generated: { source: string; assumptions: string[] } } });
    expect(inserts.map((r) => [r.file_name, r.kind])).toEqual([[`${DRAWING_PREFIX}1-top.nc`, 'mill']]);
    expect(inserts[0]?.result.generated.source).toBe('drawing');
    expect(inserts[0]?.result.generated.assumptions).toEqual(expect.arrayContaining([
      '1 hole or feature specification show no face on the drawing: machined from the top',
      '1 question on the drawing still open, planned from what the drawing states: Is the pocket 10 mm deep?',
    ]));
  });

  it('replaces every earlier generated program, from the model or the drawing, and keeps the shop\'s own', async () => {
    post.mockImplementation((url: string, body: unknown) => Promise.resolve(url.endsWith('/cam/generate-from-drawing') ? { data: DRAWN } : timesAnswer(body, { total_s: 90 })));
    const earlier = [
      { id: 'm-1', file_name: `${GENERATED_PREFIX}1-top.nc`, storage_path: 'a' },
      { id: 'd-1', file_name: `${DRAWING_PREFIX}1-top.nc`, storage_path: 'b' },
      { id: 'shop', file_name: 'O1000.nc', storage_path: 'c' },
    ];
    const { svc, writes } = service({ item: noModel, reading: { shape: BLOCK }, earlier });
    const removed: string[] = [];
    const remove = jest.spyOn(svc, 'remove').mockImplementation(async (_input, programId) => { removed.push(programId); });
    await svc.generate(input);
    expect(removed).toEqual(['m-1', 'd-1']);
    expect(writes.some((w) => w.op === 'insert')).toBe(true);
    remove.mockRestore();
  });

  it('refuses when the drawing gives no overall size, a sheet part, or a turned part on a mill, before asking the engine', async () => {
    await expect(service({ item: noModel, reading: { shape: null } }).svc.generate(input)).rejects.toThrow(/does not give its overall size/);
    await expect(service({ item: noModel, reading: { shape: { kind: 'sheet', lengthMm: 100, widthMm: 50, thicknessMm: 2 } } }).svc.generate(input)).rejects.toThrow(/sheet part/);
    const turned = { kind: 'turned' as const, segments: [{ diameterMm: 40, lengthMm: 80 }], boreDiameterMm: null };
    await expect(service({ item: noModel, reading: { shape: turned } }).svc.generate(input)).rejects.toThrow(/applied route has no CNC lathe/);
    expect(post).not.toHaveBeenCalled();
  });

  it('times the drawing plan on the route\'s CNC mill, not on a longer line\'s saw that runs no NC program', async () => {
    post.mockImplementation((url: string, body: unknown) => Promise.resolve(url.endsWith('/cam/generate-from-drawing') ? { data: DRAWN } : timesAnswer(body, { total_s: 90, complete: true })));
    const saw = { machine_name: 'Test Saw', machine_class: 'band_saw', location: 'India', specs: {} };
    const { svc, writes } = service({
      item: noModel,
      reading: { shape: BLOCK, holes: [{ diameterMm: 6.8, depthMm: 15, count: 4, thread: 'M8', face: 'top' as const }] },
      lines: [
        { mhr_id: 'saw', machine_name: 'Test Saw', machine_class: 'band_saw', cycle_time: 2000 },
        { mhr_id: 'mill', machine_name: 'Test Mill', machine_class: '3_axis_mill', cycle_time: 300 },
      ],
      machines: { saw, mill: MILL },
    });
    await svc.generate(input);
    const inserts = writes.filter((w) => w.op === 'insert').map((w) => w.value as { machine: { name: string } });
    expect(inserts.length).toBeGreaterThan(0);
    expect(inserts.every((r) => r.machine.name === 'Test Mill')).toBe(true);
  });

  it('refuses a chosen machine that runs no NC program', async () => {
    const saw = { machine_name: 'Test Saw', machine_class: 'band_saw', location: 'India', specs: { rapid_traverse_mm_per_min: 30000 } };
    const { svc } = service({ machines: { saw } });
    await expect(svc.generate(input, 'saw')).rejects.toThrow(/Test Saw \(band saw\) does not run an NC program: choose a CNC mill or lathe/);
  });

  it('plans a turned part on a lathe from its diameters, and says the features off its axis are not in the estimate', async () => {
    const bodies: unknown[] = [];
    post.mockImplementation((url: string, body: unknown) => {
      bodies.push(body);
      return Promise.resolve(url.endsWith('/cam/generate-from-drawing') ? { data: DRAWN } : timesAnswer(body, { total_s: 90 }));
    });
    const turned = { kind: 'turned' as const, segments: [{ diameterMm: 40, lengthMm: 80 }, { diameterMm: 30, lengthMm: 20 }], boreDiameterMm: 12, boreDepthMm: 30 };
    const { svc, writes } = service({ item: noModel, machine: LATHE, reading: { shape: turned, holes: [{ diameterMm: 5, depthMm: null, count: 2, thread: null, face: 'front' }] } });
    await svc.generate(input);
    expect(bodies[0]).toMatchObject({ form: { kind: 'turned', segments: [{ diameter_mm: 40, length_mm: 80 }, { diameter_mm: 30, length_mm: 20 }], bore_diameter_mm: 12, bore_depth_mm: 30 }, features: [] });
    const kept = writes.find((w) => w.op === 'insert')?.value as { kind: string; result: { generated: { assumptions: string[] } } };
    expect(kept.kind).toBe('lathe');
    expect(kept.result.generated.assumptions[0]).toMatch(/1 hole or feature specification across or off the axis of this turned part are not turned/);
  });
});

describe("all the part's setups' toolpaths, read together", () => {
  const LIMITS = { rapid_mm_min: 30000, max_feed_mm_min: 10000, accel_mm_s2: 2000, junction_deviation_mm: 0.01, tool_change_s: 1.8 };
  const row = (id: string, file: string, setup: number | null, kind = 'mill') => ({
    id, file_name: file, storage_path: `stored/${file}`, kind, machine: { name: 'Test Mill', limits: LIMITS }, result: setup == null ? {} : { generated: { setup_index: setup } },
  });

  it('asks the engine once for every generated mill setup, in setup order, each on its own machine, and names each by its program', async () => {
    post.mockImplementation((_url: string, form: unknown) => {
      const text = (form as { getBuffer: () => Buffer }).getBuffer().toString('latin1');
      const names = Array.from(text.matchAll(/filename="([^"]+)"/g), (m: RegExpMatchArray) => m[1]);
      return Promise.resolve({ data: { toolpaths: names.map((n) => ({ frame: 'model', name: n })) } });
    });
    const { svc, files } = service({ earlier: [
      row('p2', `${GENERATED_PREFIX}2-bottom.nc`, 2), row('p1', `${GENERATED_PREFIX}1-top.nc`, 1),
      row('u1', 'shop-program.nc', null), row('l1', `${GENERATED_PREFIX}1-lathe.nc`, 1, 'lathe'),
    ] as never });
    const out = await svc.toolpaths(input);

    expect(post).toHaveBeenCalledTimes(1);
    const [url, form] = post.mock.calls[0] as [string, { getBuffer: () => Buffer }];
    expect(url.endsWith('/cam/nc-toolpaths')).toBe(true);
    const text = form.getBuffer().toString('latin1');
    expect(JSON.parse(/name="machines"\r\n\r\n(.*)\r\n/.exec(text)?.[1] ?? '[]')).toEqual([LIMITS, LIMITS]);
    expect(out.toolpaths.map((t) => [t.programId, (t.toolpath as { name: string }).name])).toEqual([
      ['p1', `${GENERATED_PREFIX}1-top.nc`], ['p2', `${GENERATED_PREFIX}2-bottom.nc`],
    ]);
    expect(files.download).toHaveBeenCalledTimes(2);
  });

  it('says the engine is busy, and nothing more, when it refuses the call', async () => {
    post.mockRejectedValue({ response: { status: 429, data: { detail: 'Rate limit exceeded: 10 per 1 minute' } } });
    const { svc } = service({ earlier: [row('p1', `${GENERATED_PREFIX}1-top.nc`, 1)] as never });
    await expect(svc.toolpaths(input)).rejects.toThrow('The CAD engine is busy and did not read the toolpaths: try again in a minute.');
  });

  it('asks nothing of the engine for a part with no generated setup', async () => {
    const { svc } = service({ earlier: [row('u1', 'shop-program.nc', null)] as never });
    expect(await svc.toolpaths(input)).toEqual({ toolpaths: [] });
    expect(post).not.toHaveBeenCalled();
  });
});
