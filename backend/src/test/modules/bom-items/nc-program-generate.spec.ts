import { NotFoundException, UnprocessableEntityException } from '@nestjs/common';

import { cadEngineHttp } from '../../../common/resilience/engine-http';
import {
  GENERATED_PREFIX,
  NcProgramService,
} from '../../../modules/bom-items/services/nc-program.service';

jest.mock('../../../common/resilience/engine-http', () => ({
  ...jest.requireActual<Record<string, unknown>>(
    '../../../common/resilience/engine-http',
  ),
  cadEngineHttp: { post: jest.fn() },
}));
const post = cadEngineHttp.post as jest.Mock;

const MILL = {
  machine_name: 'Test Mill',
  machine_class: '3_axis_mill',
  location: 'India',
  specs: { rapid_traverse_mm_per_min: 30000, spindle_speed_rpm: 8000 },
};
const LATHE = { ...MILL, machine_name: 'Test Lathe', machine_class: '2_axis_lathe' };

function fakeDb(
  tables: Record<string, unknown>,
  writes: { table: string; op: string; value?: unknown }[],
) {
  const builder = (table: string) => {
    let op = 'select';
    let value: unknown;
    let id: unknown;
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'not', 'order', 'like', 'in']) b[m] = () => b;
    b.eq = (column: string, v: unknown) => {
      if (column === 'id') id = v;
      return b;
    };
    b.insert = (v: unknown) => {
      op = 'insert';
      value = v;
      return b;
    };
    b.delete = () => {
      op = 'delete';
      return b;
    };
    b.update = (v: unknown) => {
      op = 'update';
      value = v;
      return b;
    };
    const answer = () => {
      if (op !== 'select') writes.push({ table, op, value });
      if (op === 'insert')
        return {
          data: {
            id: `new-${writes.length}`,
            file_name: (value as { file_name: string }).file_name,
            kind: 'mill',
            machine: {},
            result: (value as { result: unknown }).result,
            total_s: 10,
            created_at: 'now',
          },
          error: null,
        };
      const t = tables[table] as { byId?: Record<string, unknown> } | undefined;
      if (t?.byId) return { data: t.byId[String(id)] ?? null, error: null };
      return { data: tables[table] ?? null, error: null };
    };
    b.single = async () => answer();
    b.maybeSingle = async () => {
      const r = answer();
      return { ...r, data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data };
    };
    b.then = (resolve: (v: unknown) => unknown) =>
      Promise.resolve(answer()).then(resolve);
    return b;
  };
  const client = { from: builder };
  return { getUserClient: () => client, getPrivilegedClient: () => client };
}

function service(opts: {
  item?: Record<string, unknown>;
  machine?: Record<string, unknown>;
  lines?: unknown[];
  machines?: Record<string, unknown>;
  earlier?: { id: string; file_name?: string; storage_path?: string }[];
}) {
  const writes: { table: string; op: string; value?: unknown }[] = [];
  const item = {
    bomId: 'bom-1',
    fileStepPath: 'org/project/bom-items/item-1/3d/part.step',
    familyClassification: 'milled',
    materialGrade: 'Aluminium 6061',
    ...opts.item,
  };
  const bomItems = {
    findOne: jest.fn(async () => item),
    getProjectIdForBOM: jest.fn(async () => 'project-1'),
  };
  const files = {
    download: jest.fn(async () => Buffer.from('ISO-10303-21;')),
    uploadFile: jest.fn(async (f: { originalname: string }) => ({
      storagePath: `stored/${f.originalname}`,
    })),
    deleteFile: jest.fn(async () => undefined),
  };
  const db = fakeDb(
    {
      process_cost_records: opts.lines ?? [
        {
          mhr_id: 'mhr-1',
          machine_name: 'Test Mill',
          machine_class: ((opts.machine ?? MILL) as { machine_class?: string })
            .machine_class,
          cycle_time: 10,
        },
      ],
      mhr_records: opts.machines ? { byId: opts.machines } : (opts.machine ?? MILL),
      bom_item_nc_programs: opts.earlier ?? [],
    },
    writes,
  );
  const svc = new NcProgramService(bomItems as never, files as never, db as never);
  return { svc, writes, files, bomItems };
}

const GENERATION = {
  version: 'cam-gen-1',
  material_group: 'aluminium',
  tools: [{ number: 1 }],
  stock_mm: [104, 84, 33],
  volumes_mm3: { stock: 1, part: 1, to_remove: 1, reached: 1 },
  unreached_pct: 2.5,
  holes: { drilled: 5, found: 5 },
  assumptions: ['cutting data for aluminium'],
  warnings: ['threads are not modelled'],
  programs: [
    {
      name: 'SETUP 1 - TOP',
      frame: 'top',
      gcode: '%\nO0001\n%\n',
      operations: [
        { operation: 'Rough Milling', faces: [] },
        { operation: 'Drilling', faces: [4, 6] },
      ],
    },
    { name: 'SETUP 2 - BOTTOM, FLIPPED', frame: 'bottom', gcode: '%\nO0002\n%\n' },
  ],
};
const input = { id: 'item-1', userId: 'user-1', organizationId: 'org-1', token: 'token' };

function timesAnswer(form: unknown, result: Record<string, unknown>) {
  const text =
    (form as { getBuffer?: () => Buffer } | undefined)
      ?.getBuffer?.()
      .toString('latin1') ?? '';
  const programs = (text.match(/name="programs"/g) ?? []).length;
  const keys = (
    JSON.parse(/name="machines"\r\n\r\n(.*)\r\n/.exec(text)?.[1] ?? '[]') as {
      key: string;
    }[]
  ).map((m) => m.key);
  return {
    data: {
      programs: Array.from({ length: programs }, () => ({
        name: 'p',
        times: Object.fromEntries(keys.map((k) => [k, { ...result }])),
      })),
    },
  };
}

beforeEach(() => post.mockReset());

const ROUTER = {
  machine_name: 'Test Router',
  machine_class: '3_axis_router',
  location: 'India',
  specs: { rapid_traverse_mm_per_min: 30000, spindle_speed_rpm: 24000 },
};
const LAMINATE_ROUTER = {
  frame: { u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1], lo: 0, hi: 12.8 },
  outline: [
    [
      [15.8, 0],
      [0, 15.8],
      [-15.8, 0],
      [0, -15.8],
      [15.8, 0],
    ],
  ],
  holes: [
    { id: 'hole-1', diameter_mm: 9.6, depth_mm: 12.8, center_uv: [0, 0], face_ids: [0] },
  ],
  cutouts: [],
  trim_face_ids: [3, 4],
};

describe("a composite laminate's router program, planned from its CAD features", () => {
  it('plans from the features (no model is read), then times and keeps it like any generated program', async () => {
    post.mockImplementation((url: string, body: unknown) =>
      Promise.resolve(
        url.endsWith('/cam/generate-features')
          ? {
              data: {
                ...GENERATION,
                version: 'cam-feat-1',
                material_group: 'composite',
                programs: [
                  {
                    name: 'SETUP 1 - ROUTER TABLE',
                    frame: 'top',
                    gcode: '%\nO0001\n%\n',
                    operations: [
                      { operation: 'Drilling', faces: [0] },
                      { operation: 'Perimeter Routering', faces: [3, 4] },
                    ],
                  },
                ],
              },
            }
          : timesAnswer(body, { total_s: 9, complete: true }),
      ),
    );
    const { svc, writes, files } = service({
      machine: ROUTER,
      item: {
        familyClassification: 'composite',
        scenarioOverrides: { processGroup: 'Composites', location: 'India' },
        featureGraph: { summary: { compositeLaminate: { router: LAMINATE_ROUTER } } },
      },
    });
    const kept = await svc.generate(input);
    const calls = post.mock.calls as unknown[][];
    const urls = calls.map((c) => String(c[0]).replace(/^.*(\/cam\/)/, '$1'));
    expect(urls).toEqual(['/cam/generate-features', '/cam/nc-times']);
    expect(calls[0]?.[1]).toMatchObject({
      frame: LAMINATE_ROUTER.frame,
      outline: LAMINATE_ROUTER.outline,
      holes: LAMINATE_ROUTER.holes,
      trim_face_ids: [3, 4],
      material: 'composite',
      max_rpm: 24000,
    });
    expect(files.download).not.toHaveBeenCalled();
    const inserts = writes
      .filter((w) => w.op === 'insert')
      .map(
        (w) =>
          w.value as {
            file_name: string;
            result: { generated: Record<string, unknown> };
          },
      );
    expect(inserts).toHaveLength(1);
    const insert = inserts[0];
    expect(insert.file_name).toBe(`${GENERATED_PREFIX}1-router-table.nc`);
    expect(insert.result.generated).toMatchObject({
      version: 'cam-feat-1',
      materialGroup: 'composite',
      operations: [
        { operation: 'Drilling', faces: [0] },
        { operation: 'Perimeter Routering', faces: [3, 4] },
      ],
    });
    expect(kept).toHaveLength(1);
  });

  it('a part costed as Composites whose analysis has no laminate outline gets no program: the whole shape is never milled', async () => {
    const { svc, writes, files } = service({
      machine: ROUTER,
      item: {
        familyClassification: 'composite',
        scenarioOverrides: { processGroup: 'Composites', location: 'India' },
        featureGraph: { summary: { compositeLaminate: { form: 'flat_stack' } } },
      },
    });
    await expect(svc.generate(input)).rejects.toMatchObject({
      response: { code: 'no_laminate_outline' },
    });
    expect(post).not.toHaveBeenCalled();
    expect(files.download).not.toHaveBeenCalled();
    expect(writes.filter((w) => w.op === 'insert')).toHaveLength(0);
  });

  it('a composite part not costed as Composites is planned from its model as before', async () => {
    post.mockImplementation((url: string, form: unknown) =>
      Promise.resolve(
        url.endsWith('/cam/generate')
          ? { data: GENERATION }
          : timesAnswer(form, { total_s: 10, complete: true }),
      ),
    );
    const { svc } = service({
      item: {
        scenarioOverrides: { processGroup: 'Stock Machining' },
        featureGraph: { summary: { compositeLaminate: { router: LAMINATE_ROUTER } } },
      },
    });
    await svc.generate(input);
    const calls = post.mock.calls as unknown[][];
    expect(calls.map((c) => String(c[0]).replace(/^.*(\/cam\/)/, '$1'))[0]).toBe(
      '/cam/generate',
    );
  });
});

describe("NC programs generated from a part's 3D model", () => {
  it("plans on the engine with the part's cutting group and the machine's spindle limit, then times and keeps every setup", async () => {
    post.mockImplementation((url: string, form: unknown) =>
      Promise.resolve(
        url.endsWith('/cam/generate')
          ? { data: GENERATION }
          : timesAnswer(form, { total_s: 10, complete: true }),
      ),
    );
    const { svc, writes } = service({});
    const kept = await svc.generate(input);

    expect(
      post.mock.calls.map((c) => (c[0] as string).replace(/^.*(\/cam\/)/, '$1')),
    ).toEqual(['/cam/generate', '/cam/nc-times']);
    const inserts = writes
      .filter((w) => w.op === 'insert')
      .map(
        (w) =>
          w.value as {
            file_name: string;
            result: { generated: Record<string, unknown> };
          },
      );
    expect(inserts.map((r) => r.file_name)).toEqual([
      `${GENERATED_PREFIX}1-top.nc`,
      `${GENERATED_PREFIX}2-bottom-flipped.nc`,
    ]);
    expect(inserts[0].result.generated).toMatchObject({
      setup: 'SETUP 1 - TOP',
      setupIndex: 1,
      setups: 2,
      materialGroup: 'aluminium',
      unreachedPct: 2.5,
    });
    expect(inserts[0].result.generated).toMatchObject({
      operations: [
        { operation: 'Rough Milling', faces: [] },
        { operation: 'Drilling', faces: [4, 6] },
      ],
    });
    expect(inserts[1].result.generated).toMatchObject({ operations: null });
    expect(inserts[0].result.generated.assumptions).toContain(
      "spindle held to Test Mill's 8,000 rpm (machine record: spindle_speed_rpm)",
    );
    expect(kept).toHaveLength(2);
  });

  it('times a part of more setups than one engine call takes in several calls, every setup kept in order', async () => {
    const programs = Array.from({ length: 35 }, (_, i) => ({
      name: `SETUP ${i + 1} - INDEXED`,
      frame: 'indexed',
      gcode: `%\nO${i + 1}\n%\n`,
    }));
    post.mockImplementation((url: string, form: unknown) =>
      Promise.resolve(
        url.endsWith('/cam/generate')
          ? { data: { ...GENERATION, programs } }
          : timesAnswer(form, { total_s: 10, complete: true }),
      ),
    );
    const { svc, writes } = service({});
    const kept = await svc.generate(input);
    const sizes = post.mock.calls
      .filter((c) => (c[0] as string).endsWith('/cam/nc-times'))
      .map(
        (c) =>
          (
            (c[1] as { getBuffer: () => Buffer })
              .getBuffer()
              .toString('latin1')
              .match(/name="programs"/g) ?? []
          ).length,
      );
    expect(sizes).toEqual([24, 11]);
    expect(kept).toHaveLength(35);
    const inserts = writes
      .filter((w) => w.op === 'insert')
      .map((w) => w.value as { result: { generated: { setupIndex: number } } });
    expect(inserts.map((r) => r.result.generated.setupIndex)).toEqual(
      Array.from({ length: 35 }, (_, i) => i + 1),
    );
  });

  it('generates a part once when it is asked again while it runs (the panel, the analysis run and an Apply), and again after', async () => {
    post.mockImplementation((url: string, form: unknown) =>
      Promise.resolve(
        url.endsWith('/cam/generate')
          ? { data: GENERATION }
          : timesAnswer(form, { total_s: 10 }),
      ),
    );
    const { svc } = service({});
    const [first, second] = await Promise.all([
      svc.generate(input),
      svc.generate({ ...input, token: 'another' }),
    ]);
    expect(second).toBe(first);
    expect(
      post.mock.calls.filter((c) => (c[0] as string).endsWith('/cam/generate')),
    ).toHaveLength(1);
    await svc.generate(input);
    expect(
      post.mock.calls.filter((c) => (c[0] as string).endsWith('/cam/generate')),
    ).toHaveLength(2);
  });

  it('does not hand a generation under way to a caller who cannot open the part', async () => {
    post.mockImplementation((url: string, form: unknown) =>
      Promise.resolve(
        url.endsWith('/cam/generate')
          ? { data: GENERATION }
          : timesAnswer(form, { total_s: 10 }),
      ),
    );
    const { svc, bomItems } = service({});
    const owner = svc.generate(input);
    (bomItems.findOne as jest.Mock).mockImplementation(
      async (_id: string, userId: string) => {
        if (userId === 'intruder') throw new NotFoundException('not found');
        return {
          bomId: 'bom-1',
          fileStepPath: 'org/project/bom-items/item-1/3d/part.step',
          familyClassification: 'milled',
          materialGrade: 'Aluminium 6061',
        };
      },
    );
    await expect(svc.generate({ ...input, userId: 'intruder' })).rejects.toThrow(
      NotFoundException,
    );
    await expect(owner).resolves.toBeDefined();
  });

  it("replaces the part's earlier generated programs, after the new ones are timed", async () => {
    const order: string[] = [];
    post.mockImplementation((url: string, form: unknown) => {
      order.push(url.replace(/^.*\/cam\//, ''));
      return Promise.resolve(
        url.endsWith('/cam/generate')
          ? { data: GENERATION }
          : timesAnswer(form, { total_s: 10 }),
      );
    });
    const { svc, writes } = service({
      earlier: [
        {
          id: 'old-1',
          file_name: `${GENERATED_PREFIX}1-top.nc`,
          storage_path: 'stored/old.nc',
        },
      ],
    });
    await svc.generate(input);
    const ops = writes.map((w) => w.op);
    expect(ops.indexOf('delete')).toBeGreaterThan(-1);
    expect(ops.indexOf('delete')).toBeLessThan(ops.indexOf('insert'));
    expect(order).toEqual(['generate', 'nc-times']);
  });

  it('a timing that fails leaves the earlier programs as they were', async () => {
    post.mockImplementation(async (url: string) => {
      if (url.endsWith('/cam/generate')) return { data: GENERATION };
      throw Object.assign(new Error('bad'), {
        response: { status: 422, data: { detail: 'unreadable' } },
      });
    });
    const { svc, writes } = service({
      earlier: [{ id: 'old-1', file_name: `${GENERATED_PREFIX}1-top.nc` }],
    });
    await expect(svc.generate(input)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(writes.filter((w) => w.op !== 'select')).toEqual([]);
  });

  it('on a lathe asks the engine to turn the part, and times each op as a lathe program', async () => {
    const forms: string[] = [];
    post.mockImplementation(async (url: string, form: { getBuffer?: () => Buffer }) => {
      forms.push(form.getBuffer ? form.getBuffer().toString('latin1') : '');
      return url.endsWith('/cam/generate')
        ? { data: GENERATION }
        : timesAnswer(form, { total_s: 10 });
    });
    const { svc, writes } = service({
      machine: LATHE,
      item: { familyClassification: 'turned' },
    });
    await svc.generate(input);
    expect(forms[0]).toMatch(/name="kind"\r\n\r\nlathe/);
    expect(forms[1]).toMatch(/name="kind"\r\n\r\nlathe/);
    expect(
      writes
        .filter((w) => w.op === 'insert')
        .every((w) => (w.value as { kind: string }).kind === 'lathe'),
    ).toBe(true);
  });

  it("plans and times a lathe's live tools at the live tool spindle's own top speed, and says so; a mill is sent none", async () => {
    const run = async (machine: typeof MILL, familyClassification: string) => {
      const forms: string[] = [];
      post.mockImplementation((url: string, form: { getBuffer: () => Buffer }) => {
        forms.push(form.getBuffer().toString('latin1'));
        return Promise.resolve(
          url.endsWith('/cam/generate')
            ? { data: GENERATION }
            : timesAnswer(form, { total_s: 10 }),
        );
      });
      const { svc, writes } = service({ machine, item: { familyClassification } });
      await svc.generate(input);
      const kept = writes.find((w) => w.op === 'insert')?.value as {
        result: { generated: { assumptions: string[] } };
      };
      return { forms, said: kept.result.generated.assumptions.join(' | ') };
    };
    const live = {
      ...MILL.specs,
      spindle_speed_rpm: 5000,
      live_tooling_speed_rpm: 10000,
    };

    const lathe = await run({ ...LATHE, specs: live }, 'turned');
    expect(lathe.forms[0]).toMatch(/name="max_rpm"\r\n\r\n5000/);
    expect(lathe.forms[0]).toMatch(/name="live_rpm"\r\n\r\n10000/);
    expect(lathe.forms[1]).toContain('"spindle_limit_rpm":5000,"live_limit_rpm":10000');
    expect(lathe.said).toContain(
      "live tools held to Test Lathe's 10,000 rpm (machine record: live_tooling_speed_rpm)",
    );

    const without = await run(LATHE, 'turned');
    expect(without.forms[0]).not.toContain('name="live_rpm"');
    expect(without.forms[1]).toContain('"live_limit_rpm":null');

    const mill = await run({ ...MILL, specs: live }, 'milled');
    expect(mill.forms[0]).not.toContain('name="live_rpm"');
    expect(mill.forms[1]).toContain('"live_limit_rpm":null');
    expect(mill.said).not.toContain('live tools');
  });

  it("sends the drawing's tapped threads and the spindle's power to the mill, and leaves external threads out", async () => {
    const forms: string[] = [];
    post.mockImplementation((url: string, form: { getBuffer?: () => Buffer }) => {
      forms.push(form.getBuffer ? form.getBuffer().toString('latin1') : '');
      return Promise.resolve(
        url.endsWith('/cam/generate')
          ? { data: GENERATION }
          : timesAnswer(form, { total_s: 10 }),
      );
    });
    const drawingIntelligence = {
      threads: [
        { size: 'M6', count: 4 },
        { size: 'M10x1.25', pitch: 1.25, count: 2, lengthMm: 12 },
        { size: '1/4-20', count: 1 },
        { size: 'M20', count: 1, threadKind: 'external' },
        { size: 'G 1/4', count: 1 },
      ],
    };
    const { svc, writes } = service({
      item: { drawingIntelligence },
      machine: { ...MILL, specs: { ...MILL.specs, spindle_power_kw: 11 } },
    });
    await svc.generate(input);
    const threads: unknown = JSON.parse(
      /name="threads"\r\n\r\n(.*)\r\n/.exec(forms[0])?.[1] ?? 'null',
    );
    expect(threads).toEqual([
      { size: 'M6', nominal_mm: 6, pitch_mm: 1, count: 4 },
      { size: 'M10x1.25', nominal_mm: 10, pitch_mm: 1.25, count: 2, length_mm: 12 },
      { size: '1/4-20', nominal_mm: 6.35, pitch_mm: 1.27, count: 1 },
    ]);
    expect(forms[0]).toMatch(/name="spindle_kw"\r\n\r\n11\r\n/);
    const kept = writes.find((w) => w.op === 'insert')?.value as
      { result: { generated: { assumptions: string[] } } } | undefined;
    expect(kept?.result.generated.assumptions).toContain(
      'threads whose size could not be read, not tapped: G 1/4',
    );
  });

  it('sends no threads when the part has no read drawing, so the engine says tapping was not generated', async () => {
    const forms: string[] = [];
    post.mockImplementation((url: string, form: { getBuffer?: () => Buffer }) => {
      forms.push(form.getBuffer ? form.getBuffer().toString('latin1') : '');
      return Promise.resolve(
        url.endsWith('/cam/generate')
          ? { data: GENERATION }
          : timesAnswer(form, { total_s: 10 }),
      );
    });
    await service({}).svc.generate(input);
    expect(forms[0]).not.toMatch(/name="threads"/);
    expect(forms[0]).not.toMatch(/name="spindle_kw"/);
  });

  it("sends the model's tapped holes with no drawing, each size at the diameter the model draws it (a thread insert's wider drill too)", async () => {
    const forms: string[] = [];
    post.mockImplementation((url: string, form: { getBuffer?: () => Buffer }) => {
      forms.push(form.getBuffer ? form.getBuffer().toString('utf8') : '');
      return Promise.resolve(
        url.endsWith('/cam/generate')
          ? { data: GENERATION }
          : timesAnswer(form, { total_s: 10 }),
      );
    });
    const hole = (id: string, diameter: number, spec: string, variant = 'threaded') => ({
      id,
      type: 'SimpleHole',
      variant,
      params: { diameter_mm: diameter, spec, depth_mm: 10 },
    });
    const featureGraph = {
      machining_features: {
        features: [
          hole('b1', 4.976, 'M6×1.0'),
          hole('b2', 4.976, 'M6×1.0'),
          hole('b3', 6.502, 'M6×1.0'),
          hole('b4', 8.382, 'M10×1.5'),
          hole('b5', 12, '', 'blind'),
        ],
      },
    };
    await service({ item: { featureGraph } }).svc.generate(input);
    const threads: unknown = JSON.parse(
      /name="threads"\r\n\r\n(.*)\r\n/.exec(forms[0])?.[1] ?? 'null',
    );
    expect(threads).toEqual([
      { size: 'M6×1.0', nominal_mm: 6, pitch_mm: 1, count: 2, drill_mm: 4.976 },
      { size: 'M6×1.0', nominal_mm: 6, pitch_mm: 1, count: 1, drill_mm: 6.502 },
      { size: 'M10×1.5', nominal_mm: 10, pitch_mm: 1.5, count: 1, drill_mm: 8.382 },
    ]);
  });

  it("takes a size the model tapped from the model (its holes and drill) with the drawing's pitch and length, and the drawing's other sizes", async () => {
    const forms: string[] = [];
    post.mockImplementation((url: string, form: { getBuffer?: () => Buffer }) => {
      forms.push(form.getBuffer ? form.getBuffer().toString('utf8') : '');
      return Promise.resolve(
        url.endsWith('/cam/generate')
          ? { data: GENERATION }
          : timesAnswer(form, { total_s: 10 }),
      );
    });
    const featureGraph = {
      machining_features: {
        features: Array.from({ length: 3 }, (_, i) => ({
          id: `b${i}`,
          type: 'SimpleHole',
          variant: 'threaded',
          params: { diameter_mm: 8.8, spec: 'M10×1.5' },
        })),
      },
    };
    const drawingIntelligence = {
      threads: [
        { size: 'M10x1.25', pitch: 1.25, count: 1, lengthMm: 12 },
        { size: 'M4', count: 2 },
      ],
    };
    await service({ item: { featureGraph, drawingIntelligence } }).svc.generate(input);
    const threads: unknown = JSON.parse(
      /name="threads"\r\n\r\n(.*)\r\n/.exec(forms[0])?.[1] ?? 'null',
    );
    expect(threads).toEqual([
      {
        size: 'M10x1.25',
        nominal_mm: 10,
        pitch_mm: 1.25,
        count: 3,
        length_mm: 12,
        drill_mm: 8.8,
      },
      { size: 'M4', nominal_mm: 4, pitch_mm: 0.7, count: 2 },
    ]);
  });

  it("plans a lathe + mill route on its lathe, though the mill's line runs longer: the part is turned, not milled whole", async () => {
    const forms: string[] = [];
    post.mockImplementation(async (url: string, form: { getBuffer?: () => Buffer }) => {
      forms.push(form.getBuffer ? form.getBuffer().toString('latin1') : '');
      return url.endsWith('/cam/generate')
        ? { data: GENERATION }
        : timesAnswer(form, { total_s: 10 });
    });
    const notes = 'auto_fill_from_route:2_axis_lathe';
    const { svc, writes } = service({
      item: { familyClassification: 'turned' },
      lines: [
        {
          mhr_id: 'mill',
          machine_name: 'Test Mill',
          machine_class: '3_axis_mill',
          cycle_time: 400,
          notes,
        },
        {
          mhr_id: 'lathe',
          machine_name: 'Test Lathe',
          machine_class: '2_axis_lathe',
          cycle_time: 60,
          notes,
        },
      ],
      machines: { mill: MILL, lathe: LATHE },
    });
    await svc.generate(input);
    expect(forms[0]).toMatch(/name="kind"\r\n\r\nlathe/);
    const inserts = writes
      .filter((w) => w.op === 'insert')
      .map((w) => w.value as { kind: string; machine: { name: string } });
    expect(inserts.length).toBeGreaterThan(0);
    expect(
      inserts.every((r) => r.kind === 'lathe' && r.machine.name === 'Test Lathe'),
    ).toBe(true);
  });

  it("mills from the piece the quote buys: the costing's stock goes to the engine, and none when the costing chooses none", async () => {
    const forms: string[] = [];
    post.mockImplementation((url: string, form: { getBuffer?: () => Buffer }) => {
      forms.push(form.getBuffer ? form.getBuffer().toString('utf8') : '');
      return Promise.resolve(
        url.endsWith('/cam/generate')
          ? { data: GENERATION }
          : timesAnswer(form, { total_s: 10 }),
      );
    });
    const { svc } = service({});
    const camStockOf = jest.fn(async () => ({
      form: 'rectangular_bar',
      sizesMm: [600, 450, 590.55] as [number, number, number],
    }));
    Object.assign(svc, { moduleRef: { get: () => ({ camStockOf }) } });
    await svc.generate(input);
    expect(forms[0]).toMatch(/name="stock_mm"\r\n\r\n\[600,450,590.55\]\r\n/);
    camStockOf.mockResolvedValueOnce(null as never);
    forms.length = 0;
    await svc.generate(input);
    expect(forms[0]).not.toMatch(/name="stock_mm"/);
  });

  it("turns from the bar or tube the quote buys: the lathe is asked for its stock, and a tube's bore goes with it", async () => {
    const forms: string[] = [];
    post.mockImplementation((url: string, form: { getBuffer?: () => Buffer }) => {
      forms.push(form.getBuffer ? form.getBuffer().toString('utf8') : '');
      return Promise.resolve(
        url.endsWith('/cam/generate')
          ? { data: { ...GENERATION, kind: 'lathe' } }
          : timesAnswer(form, { total_s: 10 }),
      );
    });
    const { svc } = service({ machine: LATHE, item: { familyClassification: 'turned' } });
    const camStockOf = jest.fn(async (..._asked: unknown[]) => ({
      form: 'round_tube',
      sizesMm: [90, 90, 26.4] as [number, number, number],
      boreMm: 60,
    }));
    Object.assign(svc, { moduleRef: { get: () => ({ camStockOf }) } });
    await svc.generate(input);
    expect(camStockOf.mock.calls[0]?.[3]).toBe('lathe');
    expect(forms[0]).toMatch(/name="stock_mm"\r\n\r\n\[90,90,26.4\]\r\n/);
    expect(forms[0]).toMatch(/name="stock_bore_mm"\r\n\r\n60\r\n/);
  });

  it('plans a part with no saved cost for the machine of the route an Apply would write, so its first cost has its cutting time', async () => {
    post.mockImplementation((url: string, form: unknown) =>
      Promise.resolve(
        url.endsWith('/cam/generate')
          ? { data: GENERATION }
          : timesAnswer(form, { total_s: 10 }),
      ),
    );
    const { svc, writes } = service({ lines: [], machines: { 'mhr-route': MILL } });
    const camMachineOf = jest.fn(async () => 'mhr-route');
    Object.assign(svc, {
      moduleRef: { get: () => ({ camStockOf: async () => null, camMachineOf }) },
    });
    await svc.generate(input);
    expect(camMachineOf).toHaveBeenCalledWith('item-1', 'user-1', 'token', undefined);
    expect(
      writes.filter((w) => w.table === 'bom_item_nc_programs' && w.op === 'insert'),
    ).toHaveLength(2);
    camMachineOf.mockResolvedValueOnce(null as never);
    await expect(svc.generate(input)).rejects.toThrow(
      "this part's applied route has no CNC mill or lathe",
    );
  });

  it("plans on the new route's machine, not the saved cost's, when asked to (a part whose family the analysis has just changed)", async () => {
    const asked: string[] = [];
    post.mockImplementation((url: string, form: { getBuffer?: () => Buffer }) => {
      if (url.endsWith('/cam/generate'))
        asked.push(
          /name="kind"\r\n\r\n(\w+)/.exec(
            form.getBuffer ? form.getBuffer().toString('utf8') : '',
          )?.[1] ?? '',
        );
      return Promise.resolve(
        url.endsWith('/cam/generate')
          ? { data: GENERATION }
          : timesAnswer(form, { total_s: 10 }),
      );
    });
    const { svc } = service({
      lines: [
        {
          mhr_id: 'mhr-lathe',
          machine_name: 'Old Lathe',
          machine_class: LATHE.machine_class,
          cycle_time: 10,
        },
      ],
      machines: { 'mhr-lathe': LATHE, 'mhr-route': MILL },
    });
    const camMachineOf = jest.fn(async () => 'mhr-route');
    Object.assign(svc, {
      moduleRef: { get: () => ({ camStockOf: async () => null, camMachineOf }) },
    });
    await svc.generateOnNewRoute(input);
    expect(asked).toEqual(['mill']);
    await svc.generate(input);
    expect(asked).toEqual(['mill', 'lathe']);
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
      surfaceFinishRa: 0.8,
      tightestToleranceMm: 0.04,
      drawingIntelligence: {
        clearanceHoles: [
          { diameterMm: 8, tolerancePlus: 0.015, toleranceMinus: -0.005 },
          { diameterMm: 5, tolerancePlus: 0, toleranceMinus: 0 },
        ],
      },
    };
    const { svc } = service({ item: drawn });
    const getCapabilityRules = jest.fn(async () => ({
      rules: { jigBorePositionToleranceMm: 0.0254 },
      missing: [],
    }));
    Object.assign(svc, {
      moduleRef: { get: () => ({ camStockOf: async () => null, getCapabilityRules }) },
    });
    await svc.generate(input);
    const sent = JSON.parse(
      /name="precision"\r\n\r\n(.*)\r\n/.exec(forms[0] ?? '')?.[1] ?? 'null',
    ) as unknown;
    expect(sent).toEqual({
      ra_um: 0.8,
      tightest_mm: 0.04,
      holes: [{ diameter: 8, span: 0.02 }],
      ream_smallest: true,
    });
    forms.length = 0;
    const plain = service({});
    Object.assign(plain.svc, {
      moduleRef: { get: () => ({ camStockOf: async () => null }) },
    });
    await plain.svc.generate(input);
    expect(forms[0]).not.toMatch(/name="precision"/);
  });

  it('plans nothing for a part with only a drawing (its cycle time comes from the calculators), and says what the engine could not do', async () => {
    const drawn = service({ item: { fileStepPath: undefined, file3dPath: undefined } });
    await expect(drawn.svc.generate(input)).rejects.toMatchObject({
      status: 400,
      response: { code: 'no_model_to_program' },
    });
    await expect(drawn.svc.generate(input)).rejects.toThrow(
      'This part has only a drawing: its cycle time comes from the calculators. CAM programs are planned from a 3D model.',
    );
    expect(post).not.toHaveBeenCalled();
    post.mockRejectedValueOnce(
      Object.assign(new Error('x'), {
        response: { status: 422, data: { detail: 'the model has no volume' } },
      }),
    );
    await expect(service({}).svc.generate(input)).rejects.toThrow(
      'Toolpaths could not be generated from this model: the model has no volume',
    );
  });
});

describe("the wire EDM program of the slots a part's route cuts by wire", () => {
  const WIRE = {
    machine_name: 'Test Wire',
    machine_class: 'wire_edm',
    location: 'India',
    specs: { wire_edm_tech: { threading_s: 15 } },
  };
  const WORK = {
    machineId: 'wire-1',
    wire: '0.25 mm brass',
    wireMm: 0.25,
    threadingS: 15,
    slots: [
      {
        key: 'slot-1#0',
        label: '20 mm slot x 6 mm through 6 mm',
        faces: [11, 12, 13, 14],
        thicknessMm: 6,
        passes: [
          { name: 'rough', feedMmMin: 4 },
          { name: 'skim 1', feedMmMin: 2 },
        ],
      },
    ],
  };
  const WIRE_GENERATION = {
    version: 'cam-wire-1',
    assumptions: ["the path is the slot's own outline"],
    not_generated: [],
    programs: [
      {
        name: 'wire-1',
        gcode: '%\nO0001 (WIRE EDM 1 OF 1)\nN1 (WIRE D0.25 - SLOT)\nM30\n%\n',
        axis: [0, 0, 1],
        operations: [
          {
            slot: 'slot-1#0',
            path_mm: 46.85,
            thickness_mm: 6,
            closed: true,
            passes: [{ name: 'rough', feed_mm_min: 4 }],
          },
        ],
      },
    ],
  };
  const answers =
    (generation: unknown, forms: Record<string, string>) =>
    (url: string, form: { getBuffer?: () => Buffer }) => {
      const what = url.replace(/^.*\/cam\//, '');
      forms[what] = form.getBuffer ? form.getBuffer().toString('utf8') : '';
      return Promise.resolve(
        what === 'generate-wire'
          ? { data: generation }
          : what === 'generate'
            ? { data: GENERATION }
            : timesAnswer(form, {
                total_s: 2200,
                operations: [{ index: 0, total_s: 2200, thread_s: 15 }],
              }),
      );
    };
  const withWork = (
    work: unknown,
    earlier: { id: string; file_name?: string; storage_path?: string }[] = [],
  ) => {
    const made = service({ machines: { 'mhr-1': MILL, 'wire-1': WIRE }, earlier });
    Object.assign(made.svc, {
      moduleRef: { get: () => ({ camWireWorkOf: jest.fn(() => Promise.resolve(work)) }) },
    });
    return made;
  };

  it("is written with the passes the cost line works out, timed on the route's wire EDM with its threading time, and kept as a wire program", async () => {
    const forms: Record<string, string> = {};
    post.mockImplementation(answers(WIRE_GENERATION, forms));
    const { svc, writes } = withWork(WORK);
    await svc.generateWire(input);
    const sent = JSON.parse(
      /name="slots"\r\n\r\n(.*)\r\n/.exec(forms['generate-wire'] ?? '')?.[1] ?? '[]',
    ) as unknown[];
    expect(sent).toEqual([
      {
        key: 'slot-1#0',
        label: '20 mm slot x 6 mm through 6 mm',
        faces: [11, 12, 13, 14],
        thickness_mm: 6,
        passes: [
          { name: 'rough', feed_mm_min: 4 },
          { name: 'skim 1', feed_mm_min: 2 },
        ],
      },
    ]);
    expect(forms['generate-wire']).toMatch(/name="wire_mm"\r\n\r\n0.25\r\n/);
    expect(forms['nc-times']).toMatch(/name="kind"\r\n\r\nwire\r\n/);
    const machines = JSON.parse(
      /name="machines"\r\n\r\n(.*)\r\n/.exec(forms['nc-times'] ?? '')?.[1] ?? '[]',
    ) as { limits: Record<string, number> }[];
    expect(machines[0]?.limits).toMatchObject({ thread_s: 15, tool_change_s: 0 });
    const kept = writes
      .filter((w) => w.op === 'insert')
      .map(
        (w) =>
          w.value as {
            file_name: string;
            kind: string;
            result: {
              generated: {
                version: string;
                wire: { operations: unknown[]; notGenerated: unknown[] };
              };
            };
          },
      );
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      file_name: 'wire-edm-1-wire-1.nc',
      kind: 'wire',
      result: {
        total_s: 2200,
        generated: {
          version: 'cam-wire-1',
          wire: { operations: WIRE_GENERATION.programs[0]?.operations, notGenerated: [] },
        },
      },
    });
  });

  it("replaces the part's earlier wire program after the new one is timed, and leaves its milling programs as they are", async () => {
    post.mockImplementation(answers(WIRE_GENERATION, {}));
    const { svc, writes, files } = withWork(WORK, [
      {
        id: 'old-wire',
        file_name: 'wire-edm-1-wire-1.nc',
        storage_path: 'stored/old-wire.nc',
      },
      {
        id: 'mill-1',
        file_name: `${GENERATED_PREFIX}1-top.nc`,
        storage_path: 'stored/mill.nc',
      },
    ]);
    await svc.generateWire(input);
    const ops = writes.map((w) => w.op);
    expect(ops.filter((o) => o === 'delete')).toHaveLength(1);
    expect(ops.indexOf('delete')).toBeLessThan(ops.indexOf('insert'));
    expect(files.deleteFile).toHaveBeenCalledTimes(1);
  });

  it('a route that no longer cuts by wire keeps no wire program, and asks nothing of the engine', async () => {
    post.mockReset();
    const { svc, writes } = withWork(null, [
      {
        id: 'old-wire',
        file_name: 'wire-edm-1-wire-1.nc',
        storage_path: 'stored/old-wire.nc',
      },
    ]);
    await expect(svc.generateWire(input)).resolves.toEqual([]);
    expect(post).not.toHaveBeenCalled();
    expect(writes.map((w) => w.op)).toEqual(['delete']);
  });

  it("with no slot a path could be written for, keeps the reasons in the program's place: the line says why it has no recorded path", async () => {
    const none = {
      ...WIRE_GENERATION,
      programs: [],
      not_generated: [
        {
          slot: 'slot-1#0',
          label: '20 mm slot x 6 mm through 6 mm',
          reason: 'the slot has a floor: a wire cuts through the part, not to a depth',
        },
      ],
    };
    post.mockImplementation(answers(none, {}));
    const { svc, writes, files } = withWork(WORK);
    await svc.generateWire(input);
    const kept = writes
      .filter((w) => w.op === 'insert')
      .map(
        (w) =>
          w.value as {
            file_name: string;
            kind: string;
            result: {
              generated: {
                wire: { operations: unknown[]; notGenerated: { slot: string }[] };
              };
            };
          },
      );
    expect(kept[0]).toMatchObject({
      file_name: 'wire-edm-1-not-written.nc',
      kind: 'wire',
      result: {
        generated: { wire: { operations: [], notGenerated: [{ slot: 'slot-1#0' }] } },
      },
    });
    const stored = (
      files.uploadFile.mock.calls[0] as unknown as [{ buffer: Buffer }]
    )[0].buffer.toString('utf8');
    expect(stored).toContain(
      '(20 MM SLOT X 6 MM THROUGH 6 MM: THE SLOT HAS A FLOOR: A WIRE CUTS THROUGH THE PART, NOT TO A DEPTH)',
    );
  });

  it("a wire EDM with no technology table is refused; the part's milling programs are generated all the same", async () => {
    post.mockImplementation(answers(WIRE_GENERATION, {}));
    const made = service({
      machines: { 'mhr-1': MILL, 'wire-1': { ...WIRE, specs: {} } },
    });
    Object.assign(made.svc, {
      moduleRef: { get: () => ({ camWireWorkOf: jest.fn(() => Promise.resolve(WORK)) }) },
    });
    await expect(made.svc.generateWire(input)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    const programs = await made.svc.generate(input);
    expect(programs).toHaveLength(2);
    expect(
      made.writes
        .filter((w) => w.op === 'insert')
        .every((w) => (w.value as { kind: string }).kind === 'mill'),
    ).toBe(true);
  });
});

describe("a part's programs re-timed on each mill its routes are priced on (timeOn)", () => {
  const MILL_ID = '11111111-1111-4111-8111-111111111111';
  const program = (byMachine?: Record<string, unknown>) => ({
    id: 'p-1',
    file_name: `${GENERATED_PREFIX}1-top.nc`,
    kind: 'mill',
    storage_path: 'stored/p1.nc',
    machine: { name: 'Generating Mill' },
    result: {
      total_s: 600,
      complete: true,
      operations: [{ label: 'ROUGH', total_s: 600 }],
      ...(byMachine ? { byMachine } : {}),
    },
  });
  function timer(rows: unknown[], machine = MILL) {
    const writes: { table: string; op: string; value?: unknown }[] = [];
    const files = { download: jest.fn(() => Promise.resolve(Buffer.from('G1 X1 F100'))) };
    const db = fakeDb(
      { bom_item_nc_programs: rows, mhr_records: [{ id: MILL_ID, ...machine }] },
      writes,
    );
    return {
      svc: new NcProgramService({} as never, files as never, db as never),
      writes,
      files,
    };
  }

  it('times each program on the machine, with its top spindle speed, and keeps the time with the program', async () => {
    post.mockImplementation((_url: string, form: unknown) =>
      Promise.resolve(
        timesAnswer(form, {
          total_s: 900,
          complete: true,
          operations: [{ label: 'ROUGH', total_s: 900 }],
          warnings: [{ code: 'spindle_limit' }],
        }),
      ),
    );
    const { svc, writes } = timer([program()]);
    const [row] = await svc.timeOn('item-1', 'token', [MILL_ID]);
    const calls = post.mock.calls as unknown[][];
    const form = calls[0]?.[1] as { _streams?: unknown[] };
    expect(String(form._streams?.join(''))).toContain('"spindle_limit_rpm":8000');
    const kept = (
      row as {
        result: {
          byMachine: Record<
            string,
            { total_s: number; machineName: string; spindleHeld: boolean }
          >;
        };
      }
    ).result.byMachine[MILL_ID];
    expect(kept).toMatchObject({
      total_s: 900,
      machineName: 'Test Mill',
      spindleHeld: true,
    });
    expect(writes.filter((w) => w.op === 'update')).toHaveLength(1);
  });

  it('a program already timed on the machine as it is now is not timed again', async () => {
    const { svc, writes, files } = timer([program()]);
    post.mockImplementation((_url: string, f: unknown) =>
      Promise.resolve(timesAnswer(f, { total_s: 900, complete: true, operations: [] })),
    );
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
    const noRapid = timer([program()], {
      ...MILL,
      specs: { spindle_speed_rpm: 8000 },
    } as typeof MILL);
    await noRapid.svc.timeOn('item-1', 'token', [MILL_ID]);
    expect(post).not.toHaveBeenCalled();
    post.mockRejectedValue(new Error('down'));
    const down = timer([program()]);
    const [row] = await down.svc.timeOn('item-1', 'token', [MILL_ID]);
    expect(
      (row as { result: { byMachine?: Record<string, unknown> } }).result.byMachine?.[
        MILL_ID
      ],
    ).toBeUndefined();
  });
});

describe("a milled part's planned sides timed in each machine's own setups", () => {
  const FIVE_ID = '55555555-5555-4555-8555-555555555555';
  const THREE_ID = '33333333-3333-4333-8333-333333333333';
  const FIVE = {
    id: FIVE_ID,
    machine_name: 'Test 5 Axis Mill',
    machine_class: '5_axis_mill',
    location: 'India',
    specs: {
      rapid_traverse_mm_per_min: 30000,
      index_time_s: 1.1,
      max_tilt_angle_deg: 120,
    },
  };
  const THREE = {
    id: THREE_ID,
    machine_name: 'Test 3 Axis Mill',
    machine_class: '3_axis_mill',
    location: 'India',
    specs: { rapid_traverse_mm_per_min: 24000, index_time_s: 2 },
  };
  const AXES: [string, string, number[]][] = [
    ['TOP', 'top', [0, 0, 1]],
    ['BOTTOM, FLIPPED', 'bottom', [0, 0, -1]],
    ['SIDE +X', 'side +X', [1, 0, 0]],
  ];
  const side = (at: number, byMachine?: Record<string, unknown>) => ({
    id: `p-${String(at + 1)}`,
    file_name: `${GENERATED_PREFIX}${String(at + 1)}-side.nc`,
    kind: 'mill',
    storage_path: `stored/side-${String(at + 1)}.nc`,
    created_at: `2026-12-17T00:00:0${String(at)}Z`,
    machine: { name: 'Planning Mill' },
    result: {
      total_s: 200,
      complete: true,
      operations: [
        { label: 'ROUGH', tool: '1', total_s: 100 },
        { label: 'DRILL D8', tool: '3', total_s: 100 },
      ],
      generated: {
        version: 'cam-gen-23',
        setup: `SETUP ${String(at + 1)} - ${AXES[at]![0]}`,
        frame: AXES[at]![1],
        axis: AXES[at]![2],
        setupIndex: at + 1,
        operations: [
          { operation: 'Rough Milling', faces: [] },
          { operation: 'Drilling', faces: [at] },
        ],
        tools: [
          { number: 1, kind: 'end' },
          { number: 3, kind: 'drill' },
        ],
      },
      ...(byMachine ? { byMachine } : {}),
    },
  });
  type Kept = {
    result: {
      byMachine?: Record<
        string,
        {
          fingerprint: string;
          total_s: number;
          setup?: {
            number: number;
            of: number;
            program?: { sides: string[]; run: number[][] };
          };
          operations: { total_s: number }[];
        }
      >;
    };
  };

  function setupTimes(form: unknown) {
    const text = (form as { getBuffer: () => Buffer }).getBuffer().toString('latin1');
    const machines = JSON.parse(
      /name="machines"\r\n\r\n(.*)\r\n/.exec(text)?.[1] ?? '[]',
    ) as { key: string; setups: number[][] }[];
    return {
      data: {
        version: 'cam-setup-3',
        machines: Object.fromEntries(
          machines.map((m) => [
            m.key,
            {
              setups: m.setups.map((held, k) => {
                const run = [0, 1].flatMap((index) =>
                  held.map((s) => ({ side: s, index })),
                );
                return {
                  name: `SETUP ${String(k + 1)} OF ${String(m.setups.length)}`,
                  sides: held.map((index) => ({ index })),
                  operations: run,
                  times: {
                    total_s: 60 * run.length + 1,
                    complete: true,
                    warnings: [],
                    counts: { tool_changes: 2, table_turns: run.length - 2 },
                    operations: run.map((from, r) => ({
                      index: r,
                      label: from.index === 0 ? 'ROUGH' : 'DRILL D8',
                      tool: from.index === 0 ? '1' : '3',
                      total_s: 60,
                      cutting_s: 40,
                    })),
                  },
                };
              }),
            },
          ]),
        ),
      },
    };
  }
  function timer(
    rows: unknown[],
    machines: unknown[] = [FIVE, THREE],
    lines: unknown[] = [
      { mhr_id: FIVE_ID, machine_class: '5_axis_mill', cycle_time: 10 },
    ],
  ) {
    const writes: { table: string; op: string; value?: unknown }[] = [];
    const files = {
      download: jest.fn((path: string) => Promise.resolve(Buffer.from(`(${path})`))),
    };
    const byId = Object.fromEntries((machines as { id: string }[]).map((m) => [m.id, m]));
    const db = fakeDb(
      { bom_item_nc_programs: rows, mhr_records: machines, process_cost_records: lines },
      writes,
    );
    const one = fakeDb(
      { bom_item_nc_programs: rows, mhr_records: { byId }, process_cost_records: lines },
      writes,
    );
    const client = {
      from: (table: string) => {
        const many = (db.getUserClient().from as (t: string) => Record<string, unknown>)(
          table,
        );
        if (table !== 'mhr_records') return many;
        const single = (
          one.getUserClient().from as (t: string) => Record<string, unknown>
        )(table);
        return {
          ...many,
          select: () => ({
            ...many,
            in: () => many,
            eq: (c: string, v: unknown) =>
              (single.eq as (c: string, v: unknown) => unknown)(c, v),
          }),
        };
      },
    };
    const bomItems = { findOne: jest.fn(() => Promise.resolve({ bomId: 'bom-1' })) };
    return {
      svc: new NcProgramService(
        bomItems as never,
        files as never,
        { getUserClient: () => client, getPrivilegedClient: () => client } as never,
      ),
      writes,
      files,
      bomItems,
    };
  }

  it("asks the engine once for every machine, each with its own setups, and keeps each side's time in its setup", async () => {
    post.mockImplementation((_url: string, form: unknown) =>
      Promise.resolve(setupTimes(form)),
    );
    const { svc, writes, files } = timer([side(0), side(1), side(2)]);
    const rows = (await svc.timeOn('item-1', 'token', [
      FIVE_ID,
      THREE_ID,
    ])) as unknown as Kept[];

    expect(post).toHaveBeenCalledTimes(1);
    const [url, form] = post.mock.calls[0] as [string, { getBuffer: () => Buffer }];
    expect(url.endsWith('/cam/setup-times')).toBe(true);
    const text = form.getBuffer().toString('latin1');
    const sent = JSON.parse(
      /name="machines"\r\n\r\n(.*)\r\n/.exec(text)?.[1] ?? '[]',
    ) as { key: string; setups: number[][]; limits: { index_s: number } }[];
    expect(sent.map((m) => [m.key, m.setups, m.limits.index_s])).toEqual([
      [FIVE_ID, [[0, 1, 2]], 1.1],
      [THREE_ID, [[0], [1], [2]], 2],
    ]);
    expect(
      JSON.parse(/name="stated"\r\n\r\n(.*)\r\n/.exec(text)?.[1] ?? '[]'),
    ).toHaveLength(3);
    expect(files.download).toHaveBeenCalledTimes(3);

    const five = rows.map((r) => r.result.byMachine![FIVE_ID]!);
    expect(five.map((t) => [t.setup?.number, t.setup?.of, t.total_s])).toEqual([
      [1, 1, 121],
      [1, 1, 120],
      [1, 1, 120],
    ]);
    expect(five[0]!.setup!.program).toMatchObject({
      sides: rows.map((_, at) => `${GENERATED_PREFIX}${String(at + 1)}-side.nc`),
      run: [
        [0, 0],
        [1, 0],
        [2, 0],
        [0, 1],
        [1, 1],
        [2, 1],
      ],
    });
    const three = rows.map((r) => r.result.byMachine![THREE_ID]!);
    expect(
      three.map((t) => [t.setup?.number, t.setup?.of, t.total_s, !!t.setup?.program]),
    ).toEqual([
      [1, 3, 121, true],
      [2, 3, 121, true],
      [3, 3, 121, true],
    ]);
    expect(writes.filter((w) => w.op === 'update')).toHaveLength(3);
  });

  it("sides already timed in a machine's setups as it is now are not asked again; a machine whose record changed is", async () => {
    post.mockImplementation((_url: string, form: unknown) =>
      Promise.resolve(setupTimes(form)),
    );
    const first = timer([side(0), side(1), side(2)]);
    const rows = await first.svc.timeOn('item-1', 'token', [FIVE_ID, THREE_ID]);
    post.mockClear();
    const again = timer(rows);
    await again.svc.timeOn('item-1', 'token', [FIVE_ID, THREE_ID]);
    expect(post).not.toHaveBeenCalled();
    expect(again.files.download).not.toHaveBeenCalled();
    const changed = timer(rows, [
      { ...FIVE, specs: { ...FIVE.specs, max_tilt_angle_deg: 30 } },
      THREE,
    ]);
    await changed.svc.timeOn('item-1', 'token', [FIVE_ID, THREE_ID]);
    expect(post).toHaveBeenCalledTimes(1);
    const text = (post.mock.calls[0] as [string, { getBuffer: () => Buffer }])[1]
      .getBuffer()
      .toString('latin1');
    const sent = JSON.parse(
      /name="machines"\r\n\r\n(.*)\r\n/.exec(text)?.[1] ?? '[]',
    ) as { key: string; setups: number[][] }[];
    expect(sent.map((m) => m.key)).toEqual([FIVE_ID]);
    expect(sent[0]!.setups.length).toBeGreaterThan(1);
  });

  it('an engine that does not answer, or an answer that does not hold every operation, leaves the sides untimed on the machine', async () => {
    post.mockRejectedValue(new Error('down'));
    const down = timer([side(0), side(1), side(2)], [FIVE]);
    const rows = (await down.svc.timeOn('item-1', 'token', [
      FIVE_ID,
    ])) as unknown as Kept[];
    expect(rows.every((r) => r.result.byMachine?.[FIVE_ID] === undefined)).toBe(true);
    post.mockImplementation((_url: string, form: unknown) => {
      const answer = setupTimes(form);
      answer.data.machines[FIVE_ID]!.setups[0]!.operations.pop();
      return Promise.resolve(answer);
    });
    const short = timer([side(0), side(1), side(2)], [FIVE]);
    const kept = (await short.svc.timeOn('item-1', 'token', [
      FIVE_ID,
    ])) as unknown as Kept[];
    expect(kept.every((r) => r.result.byMachine?.[FIVE_ID] === undefined)).toBe(true);
    expect(short.writes.filter((w) => w.op === 'update')).toHaveLength(0);
  });

  it("lists the part's setups on its route's machine as programs, each with its sides and the engine's time of it", async () => {
    post.mockImplementation((_url: string, form: unknown) =>
      Promise.resolve(setupTimes(form)),
    );
    const { svc } = timer([side(0), side(1), side(2)]);
    const view = await svc.setups({ id: 'item-1', userId: 'user-1', token: 'token' });
    expect(view.machine).toEqual({
      id: FIVE_ID,
      name: 'Test 5 Axis Mill',
      machineClass: '5_axis_mill',
    });
    expect(view.setups).toHaveLength(1);
    const [setup] = view.setups;
    expect(setup).toMatchObject({
      id: 'setup-1',
      number: 1,
      of: 1,
      fileName: 'setup-1-of-1.nc',
      kind: 'mill',
      totalSeconds: 361,
      createdAt: '2026-12-17T00:00:02Z',
    });
    expect(setup!.sides).toEqual([
      { programId: 'p-1', fileName: `${GENERATED_PREFIX}1-side.nc`, name: 'TOP' },
      {
        programId: 'p-2',
        fileName: `${GENERATED_PREFIX}2-side.nc`,
        name: 'BOTTOM, FLIPPED',
      },
      { programId: 'p-3', fileName: `${GENERATED_PREFIX}3-side.nc`, name: 'SIDE +X' },
    ]);
    const result = setup!.result as {
      operations: { label: string; side: string }[];
      generated: { setups: number; sides: number };
    };
    expect(result.operations.map((o) => `${o.label} on ${o.side}`)).toEqual([
      'ROUGH on TOP',
      'ROUGH on BOTTOM, FLIPPED',
      'ROUGH on SIDE +X',
      'DRILL D8 on TOP',
      'DRILL D8 on BOTTOM, FLIPPED',
      'DRILL D8 on SIDE +X',
    ]);
    expect(result.generated).toMatchObject({ setups: 1, sides: 3 });
  });

  it("lists the kept programs without their times on the route's machines: those are the costing's and the setups' record", async () => {
    post.mockImplementation((_url: string, form: unknown) =>
      Promise.resolve(setupTimes(form)),
    );
    const first = timer([side(0), side(1), side(2)]);
    const rows = await first.svc.timeOn('item-1', 'token', [FIVE_ID]);
    const listed = await timer(rows).svc.list('item-1', 'user-1', 'token');
    expect(listed).toHaveLength(3);
    expect(
      listed.every(
        (p) =>
          !('byMachine' in p.result) &&
          Array.isArray(p.result.operations) &&
          !!p.result.generated,
      ),
    ).toBe(true);
  });

  it("has no setups to list for the shop's own programs, and none for a part with no mill on its route", async () => {
    const shop = {
      id: 'u-1',
      file_name: 'shop.nc',
      kind: 'mill',
      storage_path: 'stored/shop.nc',
      machine: { name: 'Shop Mill' },
      result: { total_s: 50, complete: true, operations: [] },
    };
    const own = timer([shop]);
    expect(
      await own.svc.setups({ id: 'item-1', userId: 'user-1', token: 'token' }),
    ).toEqual({ machine: null, setups: [] });
    expect(
      await own.svc.setupToolpaths({ id: 'item-1', userId: 'user-1', token: 'token' }),
    ).toEqual({ toolpaths: [] });
    const noMill = timer([side(0), side(1), side(2)], [FIVE, THREE], []);
    expect(
      await noMill.svc.setups({ id: 'item-1', userId: 'user-1', token: 'token' }),
    ).toEqual({ machine: null, setups: [] });
    expect(post).not.toHaveBeenCalled();
  });

  it("reads the setups' toolpaths in one call and writes a setup's program when it is asked for", async () => {
    post.mockImplementation((url: string, form: unknown) => {
      const text = (form as { getBuffer: () => Buffer }).getBuffer().toString('latin1');
      const setups = JSON.parse(
        /name="setups"\r\n\r\n(.*)\r\n/.exec(text)?.[1] ?? '[]',
      ) as number[][];
      return Promise.resolve(
        url.endsWith('/cam/setup-toolpaths')
          ? {
              data: {
                toolpaths: setups.map((held) => ({ frame: 'model', sides: held.length })),
              },
            }
          : {
              data: {
                setups: setups.map((held, k) => ({
                  gcode: `%\nO000${String(k + 1)} (SETUP OF ${String(held.length)} SIDES)\n%\n`,
                })),
              },
            },
      );
    });
    const { svc, files } = timer(
      [side(0), side(1), side(2)],
      [THREE],
      [{ mhr_id: THREE_ID, machine_class: '3_axis_mill', cycle_time: 10 }],
    );
    const input = { id: 'item-1', userId: 'user-1', token: 'token' };
    const paths = await svc.setupToolpaths(input);
    expect(paths.toolpaths).toEqual(
      [1, 2, 3].map((n) => ({
        programId: `setup-${String(n)}`,
        toolpath: { frame: 'model', sides: 1 },
      })),
    );
    const [url, form] = post.mock.calls[0] as [string, { getBuffer: () => Buffer }];
    expect(url.endsWith('/cam/setup-toolpaths')).toBe(true);
    expect(
      JSON.parse(
        /name="machine"\r\n\r\n(.*)\r\n/.exec(form.getBuffer().toString('latin1'))?.[1] ??
          '{}',
      ),
    ).toMatchObject({ rapid_mm_min: 24000, index_s: 2 });
    expect(files.download).toHaveBeenCalledTimes(3);

    expect(await svc.setupProgram(input, 2)).toEqual({
      fileName: 'setup-2-of-3.nc',
      gcode: '%\nO0002 (SETUP OF 1 SIDES)\n%\n',
    });
    await expect(svc.setupProgram(input, 4)).rejects.toThrow(NotFoundException);
    await expect(svc.setupProgram(input, 0)).rejects.toThrow(NotFoundException);
  });
});

describe('the machine a part is programmed on', () => {
  it('refuses a chosen machine that runs no NC program', async () => {
    const saw = {
      machine_name: 'Test Saw',
      machine_class: 'band_saw',
      location: 'India',
      specs: { rapid_traverse_mm_per_min: 30000 },
    };
    const { svc } = service({ machines: { saw } });
    await expect(svc.generate(input, 'saw')).rejects.toThrow(
      /Test Saw \(band saw\) does not run an NC program: choose a CNC mill or lathe/,
    );
  });
});

describe("all the part's setups' toolpaths, read together", () => {
  const LIMITS = {
    rapid_mm_min: 30000,
    max_feed_mm_min: 10000,
    accel_mm_s2: 2000,
    junction_deviation_mm: 0.01,
    tool_change_s: 1.8,
  };
  const row = (id: string, file: string, setup: number | null, kind = 'mill') => ({
    id,
    file_name: file,
    storage_path: `stored/${file}`,
    kind,
    machine: { name: 'Test Mill', limits: LIMITS },
    result: setup == null ? {} : { generated: { setupIndex: setup } },
  });

  it('asks the engine once for every generated mill setup, in setup order, each on its own machine, and names each by its program', async () => {
    post.mockImplementation((_url: string, form: unknown) => {
      const text = (form as { getBuffer: () => Buffer }).getBuffer().toString('latin1');
      const names = Array.from(
        text.matchAll(/filename="([^"]+)"/g),
        (m: RegExpMatchArray) => m[1],
      );
      return Promise.resolve({
        data: { toolpaths: names.map((n) => ({ frame: 'model', name: n })) },
      });
    });
    const { svc, files } = service({
      earlier: [
        row('p2', `${GENERATED_PREFIX}2-bottom.nc`, 2),
        row('p1', `${GENERATED_PREFIX}1-top.nc`, 1),
        row('u1', 'shop-program.nc', null),
        row('l1', `${GENERATED_PREFIX}1-lathe.nc`, 1, 'lathe'),
      ] as never,
    });
    const out = await svc.toolpaths(input);

    expect(post).toHaveBeenCalledTimes(1);
    const [url, form] = post.mock.calls[0] as [string, { getBuffer: () => Buffer }];
    expect(url.endsWith('/cam/nc-toolpaths')).toBe(true);
    const text = form.getBuffer().toString('latin1');
    expect(JSON.parse(/name="machines"\r\n\r\n(.*)\r\n/.exec(text)?.[1] ?? '[]')).toEqual(
      [LIMITS, LIMITS],
    );
    expect(
      out.toolpaths.map((t) => [t.programId, (t.toolpath as { name: string }).name]),
    ).toEqual([
      ['p1', `${GENERATED_PREFIX}1-top.nc`],
      ['p2', `${GENERATED_PREFIX}2-bottom.nc`],
    ]);
    expect(files.download).toHaveBeenCalledTimes(2);
  });

  it("reads the part's wire EDM programs after its mill setups, in a call of their own as wire programs; a file of reasons has no path", async () => {
    const kinds: string[] = [];
    post.mockImplementation((_url: string, form: unknown) => {
      const text = (form as { getBuffer: () => Buffer }).getBuffer().toString('latin1');
      kinds.push(/name="kind"\r\n\r\n(\w+)\r\n/.exec(text)?.[1] ?? '');
      const names = Array.from(
        text.matchAll(/filename="([^"]+)"/g),
        (m: RegExpMatchArray) => m[1],
      );
      return Promise.resolve({
        data: { toolpaths: names.map((n) => ({ frame: 'model', name: n })) },
      });
    });
    const wire = (id: string, file: string, setup: number, totalS: number) => ({
      ...row(id, file, setup, 'wire'),
      result: { total_s: totalS, generated: { setupIndex: setup } },
    });
    const { svc } = service({
      earlier: [
        wire('w2', 'wire-edm-2-wire-2.nc', 2, 80),
        row('p1', `${GENERATED_PREFIX}1-top.nc`, 1),
        wire('w1', 'wire-edm-1-wire-1.nc', 1, 120),
        wire('w0', 'wire-edm-1-not-written.nc', 1, 0),
      ] as never,
    });
    const out = await svc.toolpaths(input);
    expect(kinds).toEqual(['mill', 'wire']);
    expect(out.toolpaths.map((t) => t.programId)).toEqual(['p1', 'w1', 'w2']);
  });

  it('a part with wire programs and no mill setup still has them read (a lathe part whose route cuts a slot by wire)', async () => {
    post.mockImplementation((_url: string, form: unknown) => {
      const names = Array.from(
        (form as { getBuffer: () => Buffer })
          .getBuffer()
          .toString('latin1')
          .matchAll(/filename="([^"]+)"/g),
        (m: RegExpMatchArray) => m[1],
      );
      return Promise.resolve({
        data: { toolpaths: names.map((n) => ({ frame: 'model', name: n })) },
      });
    });
    const { svc } = service({
      earlier: [
        row('l1', `${GENERATED_PREFIX}1-lathe.nc`, 1, 'lathe'),
        {
          ...row('w1', 'wire-edm-1-wire-1.nc', 1, 'wire'),
          result: { total_s: 120, generated: { setupIndex: 1 } },
        },
      ] as never,
    });
    expect((await svc.toolpaths(input)).toolpaths.map((t) => t.programId)).toEqual([
      'w1',
    ]);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('says the engine is busy, and nothing more, when it refuses the call', async () => {
    post.mockRejectedValue({
      response: { status: 429, data: { detail: 'Rate limit exceeded: 10 per 1 minute' } },
    });
    const { svc } = service({
      earlier: [row('p1', `${GENERATED_PREFIX}1-top.nc`, 1)] as never,
    });
    await expect(svc.toolpaths(input)).rejects.toThrow(
      'The CAD engine is busy and did not read the toolpaths: try again in a minute.',
    );
  });

  it('asks nothing of the engine for a part with no generated setup', async () => {
    const { svc } = service({ earlier: [row('u1', 'shop-program.nc', null)] as never });
    expect(await svc.toolpaths(input)).toEqual({ toolpaths: [] });
    expect(post).not.toHaveBeenCalled();
  });
});
