import { describe, expect, it } from 'vitest';

import { NO_CAD_FILE, type IntakePlan, type PlanPart } from '@/lib/intake/plan';
import {
  beginIntake,
  bomPath,
  partPath,
  runIntake,
  type IntakeApi,
  type IntakeEvent,
  type IntakeResult,
  type PartOutcome,
} from '@/lib/intake/run';

const drawn = (file: string, over: Partial<PlanPart> = {}): PlanPart => ({
  file,
  name: file.replace('.png', ''),
  partNumber: `PN-${file}`,
  quantity: 2,
  materialRead: 'AL 6061-T6',
  grade: 'Aluminum, ANSI 6061',
  processGroup: 'Machining',
  processReason: null,
  shape: { kind: 'block', lengthMm: 120, widthMm: 60, heightMm: 12 },
  holes: [],
  unsure: [],
  ...over,
});
const part = (file: string, over: Partial<PlanPart> = {}): PlanPart =>
  drawn(file, { model: file.replace(/\.[^.]+$/, '.step'), ...over });
const plan = (over: Partial<IntakePlan> = {}): IntakePlan => ({
  projectName: ' Bracket job ',
  bomName: 'From drawings',
  location: 'India',
  annualVolume: 5000,
  batchSize: null,
  parts: [part('a.png')],
  cadFiles: [],
  ...over,
});
const file = (name: string) => new File(['x'], name);

function server(
  fail?: (call: string) => string | null,
  analysis: boolean[] = [true],
  missing: string[] = ['cad_features'],
) {
  const calls: string[] = [];
  const say = <T>(call: string, answer: T): Promise<T> => {
    calls.push(call);
    const refusal = fail?.(call);
    return refusal ? Promise.reject(new Error(refusal)) : Promise.resolve(answer);
  };
  let item = 0,
    checks = 0;
  const api: IntakeApi = {
    createProject: (name) => say(`project ${name}`, { id: 'P' }),
    createBom: (projectId, name) => say(`bom ${projectId} ${name}`, { id: 'B' }),
    createItem: (dto) =>
      say(
        `item ${dto.partNumber} qty ${dto.quantity} vol ${dto.annualVolume ?? '-'} grade ${dto.materialGrade ?? '-'}`,
        { id: `I${++item}` },
      ),
    uploadFiles: (id, files) =>
      say(
        `upload ${id} ${[files.file2d?.name, files.file3d?.name, files.fileDxf?.name].filter(Boolean).join(' + ')}`,
        null,
      ),
    keepDrawingReading: (id, reading) =>
      say(
        `reading ${id} ${reading.tolerances.map((t) => t.stated).join(' | ')}${reading.generalTolerance ? ` general ${reading.generalTolerance}` : ''}${reading.holes.length > 0 ? ` holes ${reading.holes.length}` : ''}${reading.shape ? ` form ${reading.shape.kind}` : ''}`,
        null,
      ),
    setProcessGroup: (id, group) => say(`group ${id} ${group}`, null),
    analyse: (id) =>
      say(`analyse ${id}`, {
        status: {
          ready: analysis[Math.min(checks++, analysis.length - 1)] ?? true,
          missing,
        },
      }),
    applyScenario: (id, request) =>
      say(
        `apply ${id} ${request.location} ${request.route.mode} ${request.materialGrade} vol ${request.annualVolume ?? '-'} batch ${request.batchSize ?? '-'}${request.productionLifeYears != null ? ` life ${request.productionLifeYears}` : ''}`,
        null,
      ),
    importCad: (bomId, f) => say(`import ${bomId} ${f.name}`, null),
  };
  return { api, calls };
}
const run = (
  p: IntakePlan,
  s: ReturnType<typeof server>,
  names = ['a.png', 'a.step', 'b.png', 'b.step', 'asm.zip'],
) => {
  const events: IntakeEvent[] = [];
  return runIntake(
    p,
    new Map(names.map((n) => [n, file(n)])),
    s.api,
    (e) => events.push(e),
    () => Promise.resolve(),
  ).then((result) => ({ result, events }));
};
const COSTED_A = 'Costed from your 3D model (a.step), with a.png kept as its drawing.';

describe('runIntake', () => {
  it('creates the project and its BOM, then takes a part with its drawing and its CAD file all the way to a cost, in the order the engines need', async () => {
    const s = server();
    const { result, events } = await run(plan(), s);
    expect(s.calls).toEqual([
      'project Bracket job',
      'bom P From drawings',
      'item PN-a.png qty 2 vol 5000 grade Aluminum, ANSI 6061',
      'upload I1 a.png + a.step',
      'group I1 Machining',
      'analyse I1',
      'apply I1 India auto Aluminum, ANSI 6061 vol 5000 batch -',
    ]);
    expect(result).toEqual({
      projectId: 'P',
      bomId: 'B',
      cadImported: 0,
      parts: [{ file: 'a.png', itemId: 'I1', costed: true, detail: COSTED_A }],
      job: { location: 'India', annualVolume: 5000, batchSize: null },
    });
    expect(events.at(-1)).toEqual({
      key: 'part:a.png',
      title: 'a',
      state: 'done',
      detail: COSTED_A,
    });
    expect(events.map((e) => e.detail)).toContain(
      'Analysing your 3D model for Machining',
    );
  });

  it("keeps what the drawing states of the part's tolerances with the part, once the part exists and before its files; a part with none sends nothing", async () => {
    const tolerance = {
      kind: 'size' as const,
      stated: '2X Ø8 ±0.01',
      characteristic: null,
      nominalMm: 8,
      diameter: true,
      bandMm: 0.02,
      fit: null,
      count: 2,
      unsure: false,
    };
    const stated = plan();
    stated.parts[0] = {
      ...stated.parts[0]!,
      tolerances: [tolerance],
      generalTolerance: 'ISO 2768-mK',
    };
    const s = server();
    await run(stated, s);
    expect(s.calls.slice(2, 5)).toEqual([
      'item PN-a.png qty 2 vol 5000 grade Aluminum, ANSI 6061',
      'reading I1 2X Ø8 ±0.01 general ISO 2768-mK form block',
      'upload I1 a.png + a.step',
    ]);
    const silent = server();
    await run(plan(), silent);
    expect(silent.calls.some((call) => call.startsWith('reading'))).toBe(false);
  });

  it("goes on with the part when its drawing's tolerances cannot be kept, and says where to enter them", async () => {
    const tolerance = {
      kind: 'size' as const,
      stated: '2X Ø8 ±0.01',
      characteristic: null,
      nominalMm: 8,
      diameter: true,
      bandMm: 0.02,
      fit: null,
      count: 2,
      unsure: false,
    };
    const stated = plan();
    stated.parts[0] = { ...stated.parts[0]!, tolerances: [tolerance] };
    const s = server((call) => (call.startsWith('reading') ? 'down' : null));
    const { result, events } = await run(stated, s);
    expect(result.parts[0]).toMatchObject({ itemId: 'I1', costed: true });
    expect(events.map((e) => e.detail)).toContain(
      "The drawing's tolerances could not be kept with the part: enter them in its Tolerance Editor",
    );
  });

  it('creates a part that has only a drawing or a picture that does not dimension its form with that file kept, and no cost', async () => {
    const s = server();
    const { result, events } = await run(
      plan({
        parts: [drawn('a.png', { shape: null }), drawn('sheet.pdf', { shape: null })],
      }),
      s,
      ['a.png', 'sheet.pdf'],
    );
    expect(s.calls.slice(0, 2)).toEqual(['project Bracket job', 'bom P From drawings']);
    expect(s.calls.filter((c) => /PN-a\.png|I1/.test(c))).toEqual([
      'item PN-a.png qty 2 vol 5000 grade Aluminum, ANSI 6061',
      'upload I1 a.png',
      'group I1 Machining',
    ]);
    expect(s.calls.filter((c) => /PN-sheet\.pdf|I2/.test(c))).toEqual([
      'item PN-sheet.pdf qty 2 vol 5000 grade Aluminum, ANSI 6061',
      'upload I2 sheet.pdf',
      'group I2 Machining',
    ]);
    expect(s.calls).toHaveLength(8);
    expect(s.calls.some((call) => /^(analyse|apply|import)/.test(call))).toBe(false);
    expect(result.parts).toEqual([
      { file: 'a.png', itemId: 'I1', costed: false, detail: NO_CAD_FILE },
      { file: 'sheet.pdf', itemId: 'I2', costed: false, detail: NO_CAD_FILE },
    ]);
    expect(events.at(-1)).toEqual({
      key: 'part:sheet.pdf',
      title: 'sheet.pdf',
      state: 'done',
      detail: `Created without a cost. ${NO_CAD_FILE}`,
    });
    expect(events.every((e) => e.state !== 'failed')).toBe(true);
  });

  it('costs a part whose drawing dimensions its form from the drawing: the reading is kept with its form, only the drawing is attached, and no 3D model is made', async () => {
    const s = server();
    const { result, events } = await run(
      plan({
        parts: [
          drawn('a.png', {
            holes: [{ diameterMm: 6, depthMm: null, count: 4, thread: null }],
          }),
        ],
      }),
      s,
      ['a.png'],
    );
    expect(s.calls).toEqual([
      'project Bracket job',
      'bom P From drawings',
      'item PN-a.png qty 2 vol 5000 grade Aluminum, ANSI 6061',
      'reading I1  holes 1 form block',
      'upload I1 a.png',
      'group I1 Machining',
      'analyse I1',
      'apply I1 India auto Aluminum, ANSI 6061 vol 5000 batch -',
    ]);
    const detail =
      "Costed from a.png: its volume and surface area are worked out from the sizes it states, holes taken out, and no 3D model is made. Fillets, chamfers and any feature the drawing does not size are not in them: add the part's STEP file for a firmer cost.";
    expect(result.parts).toEqual([{ file: 'a.png', itemId: 'I1', costed: true, detail }]);
    expect(events.map((e) => e.detail)).toContain(
      "Measuring the part from its drawing's sizes for Machining",
    );
  });

  it('makes no 3D model from a drawing, a PDF or a picture: the part is costed from the drawing and says so', async () => {
    for (const name of ['ring.pdf', 'a.png']) {
      const s = server();
      const { result } = await run(plan({ parts: [drawn(name)] }), s, [name]);
      expect(s.calls.some((call) => call.startsWith('build model'))).toBe(false);
      expect(result.parts[0]?.detail).toContain('no 3D model is made');
    }
  });

  it('says with the cost that the overall size is an estimate, when the drawing did not state it', async () => {
    const s = server();
    const { result } = await run(
      plan({ parts: [drawn('a.png', { sizeEstimated: true })] }),
      s,
      ['a.png'],
    );
    expect(result.parts[0]).toMatchObject({ costed: true });
    expect(result.parts[0]?.detail).toMatch(
      /^Costed from a\.png: .* Its overall size is an estimate, as the drawing does not state it: check it in the part's drawing reading, and cost it again with the right size if it differs\.$/,
    );
  });

  it('keeps with the result what the parts were costed with, so a part of these is costed again without being asked it', async () => {
    const s = server();
    const { result } = await run(
      plan({
        region: 'pune',
        regionName: 'Pune (Maharashtra)',
        productionLifeYears: 3,
        batchSize: 250,
      }),
      s,
    );
    expect(result.job).toEqual({
      location: 'India',
      region: 'pune',
      regionName: 'Pune (Maharashtra)',
      annualVolume: 5000,
      productionLifeYears: 3,
      batchSize: 250,
    });
  });

  it("reads the drawing's machined features for a part measured from it, before it is measured, and says what was taken out and asked", async () => {
    const s = server();
    s.api.readMachining = (id) => {
      s.calls.push(`machining ${id}`);
      return Promise.resolve({ features: 3, questions: 2 });
    };
    const { result } = await run(plan({ parts: [drawn('a.png')] }), s, ['a.png']);
    expect(
      s.calls.slice(
        s.calls.indexOf('group I1 Machining'),
        s.calls.indexOf('group I1 Machining') + 3,
      ),
    ).toEqual(['group I1 Machining', 'machining I1', 'analyse I1']);
    expect(result.parts[0]?.detail).toContain('3 machined features taken out');
    expect(result.parts[0]?.detail).toContain('2 questions on the drawing are open');
  });

  it("reads a sheet metal part's flat blank, bends and inserts instead of machined features, and says what the blank is from", async () => {
    const s = server();
    s.api.readMachining = () => Promise.reject(new Error('not for sheet metal'));
    s.api.readSheetMetal = (id) => {
      s.calls.push(`sheet metal ${id}`);
      return Promise.resolve({
        flat: 'drawing_flat_view',
        flatWhy: '',
        weightAgrees: true,
        bends: 2,
        inserts: 3,
        otherWork: 0,
        dxf: true,
      });
    };
    const sheetPart = drawn('b.pdf', {
      processGroup: 'Sheet Metal',
      shape: { kind: 'sheet', lengthMm: 160, widthMm: 80, thicknessMm: 10 },
      weightG: 320,
    });
    const { result } = await run(plan({ parts: [sheetPart] }), s, ['b.pdf']);
    expect(
      s.calls.slice(
        s.calls.indexOf('group I1 Sheet Metal'),
        s.calls.indexOf('group I1 Sheet Metal') + 3,
      ),
    ).toEqual(['group I1 Sheet Metal', 'sheet metal I1', 'analyse I1']);
    expect(result.parts[0]?.detail).toBe(
      'Costed from b.pdf as sheet metal: its flat blank is measured from the flat pattern drawn on it, with 2 bends and 3 pressed-in inserts, and no 3D model is made.',
    );
  });

  it("attaches a sheet part's own flat pattern DXF with its drawing, before its sheet metal reading", async () => {
    const s = server();
    s.api.readMachining = () => Promise.reject(new Error('not for sheet metal'));
    s.api.readSheetMetal = (id) => {
      s.calls.push(`sheet metal ${id}`);
      return Promise.resolve({
        flat: 'dxf',
        flatWhy: '',
        weightAgrees: true,
        bends: 1,
        inserts: 0,
        otherWork: 0,
        dxf: true,
      });
    };
    const sheetPart = drawn('b.pdf', {
      processGroup: 'Sheet Metal',
      shape: { kind: 'sheet', lengthMm: 160, widthMm: 80, thicknessMm: 3 },
      flatDxf: 'b.dxf',
    });
    const { result } = await run(plan({ parts: [sheetPart] }), s, ['b.pdf', 'b.dxf']);
    const uploaded = s.calls.indexOf('upload I1 b.pdf + b.dxf');
    expect(uploaded).toBeGreaterThanOrEqual(0);
    expect(uploaded).toBeLessThan(s.calls.indexOf('sheet metal I1'));
    expect(result.parts[0]?.detail).toContain(
      "its flat blank is measured from the part's own DXF",
    );
  });

  it("keeps the weight the drawing states with the part's reading", async () => {
    const s = server();
    const kept: unknown[] = [];
    s.api.keepDrawingReading = (id, reading) => {
      kept.push(reading);
      return Promise.resolve({ id });
    };
    await run(plan({ parts: [drawn('c.pdf', { weightG: 1240 })] }), s, ['c.pdf']);
    expect(kept[0]).toMatchObject({ weightG: 1240 });
  });

  it('measures the part from its form and holes when its machined features cannot be read, and says so', async () => {
    const s = server();
    s.api.readMachining = () => Promise.reject(new Error('The AI service declined'));
    const { result, events } = await run(plan({ parts: [drawn('a.png')] }), s, ['a.png']);
    expect(result.parts[0]).toMatchObject({ costed: true });
    expect(events.map((e) => e.detail)).toContain(
      "The drawing's pockets, slots and steps could not be read: the part is measured from its form and holes",
    );
  });

  it("stops the part uncosted when its drawing's reading cannot be kept: the measurement is made from it", async () => {
    const s = server((call) =>
      call.startsWith('reading') ? 'The server refused' : null,
    );
    const { result } = await run(plan({ parts: [drawn('a.png')] }), s, ['a.png']);
    expect(s.calls.some((call) => /^(upload|group|analyse|apply)/.test(call))).toBe(
      false,
    );
    expect(result.parts[0]).toMatchObject({
      itemId: 'I1',
      costed: false,
      detail: 'Stopped while creating the part: The server refused',
    });
  });

  it("sends the cost request no recipe of a model: the model is the person's own file, and nothing is ever built again from settings", async () => {
    const s = server();
    const applied: Record<string, unknown>[] = [];
    const inner = s.api;
    s.api = {
      ...inner,
      applyScenario: (id, request) => {
        applied.push(request.scenarioPatch);
        return inner.applyScenario(id, request);
      },
    };
    await run(plan(), s);
    expect(applied).toEqual([{}]);
  });

  it("tells the costing the region of the country the plan names, and says it; a plan that names none is costed in the country's default region", async () => {
    const s = server();
    const applied: Record<string, unknown>[] = [];
    const inner = s.api;
    s.api = {
      ...inner,
      applyScenario: (id, request) => {
        applied.push(request.scenarioPatch);
        return inner.applyScenario(id, request);
      },
    };
    const { events } = await run(
      plan({ location: 'India', region: 'Hosur', regionName: 'Hosur (Tamil Nadu)' }),
      s,
    );
    expect(applied).toEqual([{ costRegion: 'Hosur' }]);
    expect(events.map((event) => event.detail)).toContain(
      'Costing in India, Hosur (Tamil Nadu)',
    );
    applied.length = 0;
    await run(
      plan({
        location: 'India',
        region: 'Hosur',
        parts: [
          part('a.png', { processGroup: 'Plastic Molding', process: 'Vacuum Casting' }),
        ],
      }),
      s,
    );
    expect(applied).toEqual([{ moldingRoute: 'im-vacuum-casting', costRegion: 'Hosur' }]);
  });

  it('tells the costing the route of a process the plan named, and nothing when it named none', async () => {
    const patches = async (over: Parameters<typeof part>[1]) => {
      const s = server();
      const applied: Record<string, unknown>[] = [];
      const inner = s.api;
      s.api = {
        ...inner,
        applyScenario: (id, request) => {
          applied.push(request.scenarioPatch);
          return inner.applyScenario(id, request);
        },
      };
      await run(plan({ parts: [part('a.png', over)] }), s);
      return applied;
    };
    expect(
      await patches({ processGroup: 'Plastic Molding', process: 'Vacuum Casting' }),
    ).toEqual([{ moldingRoute: 'im-vacuum-casting' }]);
    expect(
      await patches({ processGroup: 'Plastic Molding', process: 'Injection Molding' }),
    ).toEqual([{}]);
    expect(await patches({ processGroup: 'Plastic Molding' })).toEqual([{}]);
    expect(await patches({ processGroup: 'Machining', process: 'Turning' })).toEqual([
      {},
    ]);
  });

  it('creates a part it cannot cost yet with its files, and does not analyse or cost it', async () => {
    const s = server();
    const { result } = await run(
      plan({
        parts: [part('a.png', { processGroup: null }), part('b.png', { grade: null })],
      }),
      s,
    );
    expect([...s.calls.slice(2)].sort()).toEqual([
      'item PN-a.png qty 2 vol 5000 grade Aluminum, ANSI 6061',
      'item PN-b.png qty 2 vol 5000 grade -',
      'upload I1 a.png + a.step',
      'upload I2 b.png + b.step',
    ]);
    expect(result.parts.map((p) => [p.costed, p.detail])).toEqual([
      [false, 'Choose the process to cost this part.'],
      [false, 'Choose the material grade to cost this part.'],
    ]);
  });

  it('goes on to the next part when one fails, and says where it stopped', async () => {
    const s = server((call) =>
      call === 'analyse I1' ? 'The CAD engine did not answer.' : null,
    );
    const { result, events } = await run(
      plan({ parts: [part('a.png'), part('b.png')] }),
      s,
    );
    expect(result.parts).toEqual([
      {
        file: 'a.png',
        itemId: 'I1',
        costed: false,
        detail: 'Stopped while analysing the model: The CAD engine did not answer.',
      },
      {
        file: 'b.png',
        itemId: 'I2',
        costed: true,
        detail: 'Costed from your 3D model (b.step), with b.png kept as its drawing.',
      },
    ]);
    expect(events.filter((e) => e.state === 'failed')).toHaveLength(1);
  });

  it('stops at once when the project cannot be created: nothing else is attempted', async () => {
    const s = server((call) =>
      call.startsWith('project') ? 'You do not have permission.' : null,
    );
    await expect(run(plan(), s)).rejects.toThrow('You do not have permission.');
    expect(s.calls).toEqual(['project Bracket job']);
  });

  it('asks for the analysis again while it is not ready, and gives up after three tries', async () => {
    const ready = server(undefined, [false, true]);
    expect((await run(plan(), ready)).result.parts[0]?.costed).toBe(true);
    expect(ready.calls.filter((c) => c.startsWith('analyse'))).toHaveLength(2);
    const never = server(undefined, [false]);
    const { result } = await run(plan(), never);
    expect(never.calls.filter((c) => c.startsWith('analyse'))).toHaveLength(3);
    expect(result.parts[0]).toMatchObject({
      costed: false,
      detail:
        'Stopped while analysing the model: The analysis is not complete (cad_features).',
    });
    expect(never.calls.some((c) => c.startsWith('apply'))).toBe(false);
  });

  it('costs a part whose CAM programs could not be generated: only they are missing, and its cutting is then not costed', async () => {
    const s = server(undefined, [false], ['cam_programs']);
    const { result } = await run(plan(), s);
    expect(s.calls.filter((c) => c.startsWith('analyse'))).toHaveLength(1);
    expect(s.calls.some((c) => c.startsWith('apply'))).toBe(true);
    expect(result.parts[0]?.costed).toBe(true);
  });

  it('waits out a server that says it is busy and asks again, and treats any other refusal as a failure at once', async () => {
    let busy = 2;
    const s = server();
    const real = { ...s.api };
    s.api.uploadFiles = (id, files) =>
      busy-- > 0
        ? Promise.reject(Object.assign(new Error('Too many requests'), { status: 429 }))
        : real.uploadFiles(id, files);
    expect((await run(plan(), s)).result.parts[0]?.costed).toBe(true);
    expect(busy).toBe(-1);

    const refused = server();
    refused.api.uploadFiles = () =>
      Promise.reject(Object.assign(new Error('File type not allowed'), { status: 400 }));
    expect((await run(plan(), refused)).result.parts[0]).toMatchObject({
      costed: false,
      detail: 'Stopped while attaching the files: File type not allowed',
    });
  });

  it('sends the batch size with the cost request, and CAD files to the import after the parts', async () => {
    const s = server();
    const { result } = await run(
      plan({ batchSize: 500, cadFiles: ['asm.zip', 'missing.step'] }),
      s,
    );
    expect(result.parts[0]).toMatchObject({ costed: true, detail: COSTED_A });
    expect(s.calls.at(-2)).toBe(
      'apply I1 India auto Aluminum, ANSI 6061 vol 5000 batch 500',
    );
    expect(s.calls.at(-1)).toBe('import B asm.zip');
    expect(result.cadImported).toBe(1);
  });

  it('sends the production life with the cost request when the plan has one, and leaves it to the engine when it has none', async () => {
    const stated = server();
    await run(plan({ productionLifeYears: 7 }), stated);
    expect(stated.calls.find((c) => c.startsWith('apply '))).toMatch(
      / vol 5000 batch - life 7$/,
    );
    const none = server();
    await run(plan(), none);
    expect(none.calls.find((c) => c.startsWith('apply '))).toMatch(/ vol 5000 batch -$/);
  });
});

describe('a project whose name is taken', () => {
  const taken = (names: string[], s: ReturnType<typeof server>) => {
    const create = s.api.createProject.bind(s.api);
    s.api.createProject = (name) =>
      names.includes(name)
        ? Promise.reject(
            Object.assign(
              new Error(
                'A project with this name already exists. Please choose a different name.',
              ),
              { status: 409 },
            ),
          )
        : create(name);
    return s;
  };

  it('is created under the next free name, and the step says so', async () => {
    const s = taken(['Bracket job', 'Bracket job (2)'], server());
    const { result, events } = await run(plan(), s);
    expect(s.calls[0]).toBe('project Bracket job (3)');
    expect(events.find((e) => e.key === 'project' && e.state === 'done')).toEqual({
      key: 'project',
      title: 'Project "Bracket job (3)"',
      state: 'done',
      detail: 'Created under this name: "Bracket job" is taken.',
    });
    expect(result.parts[0]).toMatchObject({ costed: true });
  });

  it('stops, as before, when the project is refused for another reason', async () => {
    const s = server((call) =>
      call.startsWith('project') ? 'The server did not answer.' : null,
    );
    await expect(run(plan(), s)).rejects.toThrow('The server did not answer.');
    expect(s.calls).toEqual(['project Bracket job']);
  });
});

describe('a stop while it runs', () => {
  const stoppingAt = (s: ReturnType<typeof server>, call: RegExp) => () =>
    s.calls.some((c) => call.test(c));
  const all = ['a.png', 'a.step', 'b.png', 'b.step', 'asm.zip'];

  it('ends each part in hand after its step, begins no other part or file, and says it was stopped', async () => {
    const s = server();
    const events: IntakeEvent[] = [];
    const result = await runIntake(
      plan({
        parts: [part('a.png'), part('b.png'), part('c.png')],
        cadFiles: ['asm.zip'],
      }),
      new Map(all.map((n) => [n, file(n)])),
      s.api,
      (e) => events.push(e),
      () => Promise.resolve(),
      stoppingAt(s, /^upload I1/),
    );
    expect(s.calls).toEqual([
      'project Bracket job',
      'bom P From drawings',
      'item PN-a.png qty 2 vol 5000 grade Aluminum, ANSI 6061',
      'item PN-b.png qty 2 vol 5000 grade Aluminum, ANSI 6061',
      'upload I1 a.png + a.step',
    ]);
    expect(result).toEqual({
      projectId: 'P',
      bomId: 'B',
      cadImported: 0,
      stopped: true,
      job: { location: 'India', annualVolume: 5000, batchSize: null },
      parts: [
        {
          file: 'a.png',
          itemId: 'I1',
          costed: false,
          detail: 'Stopped before it was costed.',
        },
        {
          file: 'b.png',
          itemId: 'I2',
          costed: false,
          detail: 'Stopped before it was costed.',
        },
      ],
    });
    expect(
      events
        .filter(
          (e) => e.detail === 'Created without a cost: stopped before it was costed.',
        )
        .map((e) => e.key),
    ).toEqual(['part:b.png', 'part:a.png']);
  });

  it('does not ask for the analysis again once stopped, and is not marked stopped when no stop was asked', async () => {
    const waiting = server(undefined, [false, false, true]);
    const result = await runIntake(
      plan(),
      new Map(all.map((n) => [n, file(n)])),
      waiting.api,
      () => undefined,
      () => Promise.resolve(),
      stoppingAt(waiting, /^analyse I1/),
    );
    expect(waiting.calls.filter((c) => c.startsWith('analyse'))).toHaveLength(1);
    expect(waiting.calls.some((c) => c.startsWith('apply'))).toBe(false);
    expect(result.parts[0]).toMatchObject({
      costed: false,
      detail: 'Stopped before it was costed.',
    });
    expect((await run(plan(), server())).result).not.toHaveProperty('stopped');
  });
});

describe('partPath', () => {
  const made = (parts: PartOutcome[]) => ({
    projectId: 'p1',
    bomId: 'b1',
    parts,
    cadImported: 0,
  });
  const outcome = (itemId: string | null, costed: boolean): PartOutcome => ({
    file: `${itemId ?? 'none'}.png`,
    itemId,
    costed,
    detail: '',
  });

  it('is the Manufacturing Intelligence page of the first costed part, whatever came before it', () => {
    expect(
      partPath(made([outcome('i1', false), outcome('i2', true), outcome('i3', true)])),
    ).toBe('/projects/p1/bom/b1/items/i2/manufacturing-intelligence');
  });

  it('is the first part that was created when none has a cost', () => {
    expect(partPath(made([outcome(null, false), outcome('i2', false)]))).toBe(
      '/projects/p1/bom/b1/items/i2/manufacturing-intelligence',
    );
  });

  it('is nothing when no part was made here, and the BOM is where to go', () => {
    expect(partPath(made([]))).toBeNull();
    expect(partPath(made([outcome(null, false)]))).toBeNull();
    expect(bomPath(made([]))).toBe('/projects/p1/bom/b1');
  });
});

describe('a part given its own 3D model with its drawing', () => {
  const own = part('cover.pdf', {
    name: 'Back Cover',
    model: 'Back cover.STEP',
    shape: null,
    processGroup: 'Plastic Molding',
    grade: 'ABS, General Purpose',
  });

  it('is one part, costed from that model, with the drawing kept as its reference: the STEP is not imported as a second part', async () => {
    const s = server();
    const { result, events } = await run(plan({ parts: [own], cadFiles: [] }), s, [
      'cover.pdf',
      'Back cover.STEP',
    ]);
    expect(s.calls.slice(2, 6)).toEqual([
      'item PN-cover.pdf qty 2 vol 5000 grade ABS, General Purpose',
      'upload I1 cover.pdf + Back cover.STEP',
      'group I1 Plastic Molding',
      'analyse I1',
    ]);
    expect(s.calls.some((call) => call.startsWith('import'))).toBe(false);
    expect(s.calls.at(-1)).toMatch(/^apply I1 India auto ABS, General Purpose/);
    expect(result).toMatchObject({
      cadImported: 0,
      parts: [
        {
          file: 'cover.pdf',
          itemId: 'I1',
          costed: true,
          detail:
            'Costed from your 3D model (Back cover.STEP), with cover.pdf kept as its drawing.',
        },
      ],
    });
    expect(events.map((e) => e.detail)).toContain(
      'Attaching the drawing and your 3D model',
    );
    expect(events.map((e) => e.detail)).toContain(
      'Analysing your 3D model for Plastic Molding',
    );
  });

  it('is costed from its model alone when it has no drawing: the STEP is its model, never sent as a 2D drawing', async () => {
    const s = server();
    const alone = part('Hinge bracket.step', {
      name: 'Hinge bracket',
      model: 'Hinge bracket.step',
      shape: null,
      processGroup: 'Machining',
      grade: 'Aluminum, ANSI 6061',
    });
    const { result, events } = await run(plan({ parts: [alone], cadFiles: [] }), s, [
      'Hinge bracket.step',
    ]);
    expect(s.calls).toContain('upload I1 Hinge bracket.step');
    expect(s.calls.some((call) => call.startsWith('import'))).toBe(false);
    expect(events.map((e) => e.detail)).toContain('Attaching your 3D model');
    expect(result).toMatchObject({
      cadImported: 0,
      parts: [
        {
          file: 'Hinge bracket.step',
          costed: true,
          detail: 'Costed from your 3D model (Hinge bracket.step).',
        },
      ],
    });
  });

  it('is still created, with its drawing and its model, when its process or its grade is not known: it only has no cost yet', async () => {
    const s = server();
    const { result } = await run(
      plan({ parts: [{ ...own, grade: null }], cadFiles: [] }),
      s,
      ['cover.pdf', 'Back cover.STEP'],
    );
    expect(s.calls).toContain('upload I1 cover.pdf + Back cover.STEP');
    expect(s.calls.some((call) => call.startsWith('apply'))).toBe(false);
    expect(result.parts).toEqual([
      {
        file: 'cover.pdf',
        itemId: 'I1',
        costed: false,
        detail: 'Choose the material grade to cost this part.',
      },
    ]);
  });

  it("is created with its drawing and no cost when the model's file is not here any more (a chat kept from before has only its name): nothing is built in its place", async () => {
    const s = server();
    const stated = {
      ...own,
      shape: { kind: 'block', lengthMm: 170, widthMm: 94, heightMm: 48 } as const,
    };
    const events: IntakeEvent[] = [];
    const result = await runIntake(
      plan({ parts: [stated], cadFiles: [] }),
      new Map([
        ['cover.pdf', file('cover.pdf')],
        ['Back cover.STEP', new File([], 'Back cover.STEP')],
      ]),
      s.api,
      (e) => events.push(e),
      () => Promise.resolve(),
    );
    expect(s.calls.slice(2)).toEqual([
      'item PN-cover.pdf qty 2 vol 5000 grade ABS, General Purpose',
      'upload I1 cover.pdf',
      'group I1 Plastic Molding',
    ]);
    const why =
      "Its 3D model (Back cover.STEP) is not with this chat any more, so it has no cost. Add the file on the part's own page to cost it.";
    expect(result.parts).toEqual([
      { file: 'cover.pdf', itemId: 'I1', costed: false, detail: why },
    ]);
    expect(events.at(-1)?.detail).toBe(`Created without a cost. ${why}`);
  });
});

describe('a conversation that makes the project first, for a CAD file', () => {
  const begin = (p: IntakePlan, s: ReturnType<typeof server>) => {
    const events: IntakeEvent[] = [];
    return beginIntake(p, s.api, (e) => events.push(e)).then((made) => ({
      made,
      events,
    }));
  };

  it('creates the project and its BOM, and nothing else: no part, no file, no cost', async () => {
    const s = server();
    const { made, events } = await begin(
      plan({ annualVolume: null, parts: [], cadFiles: ['liner.zip'] }),
      s,
    );
    expect(s.calls).toEqual(['project Bracket job', 'bom P From drawings']);
    expect(made).toEqual({ projectId: 'P', bomId: 'B' });
    expect(events.at(-1)).toEqual({
      key: 'bom',
      title: 'BOM "From drawings"',
      state: 'done',
      detail: 'Created',
    });
  });

  it('makes no part first for a picture: nothing is generated from one, so a part is created only with the rest, after the questions', async () => {
    const s = server();
    const { made } = await begin(plan({ parts: [drawn('photo.png'), part('a.png')] }), s);
    expect(s.calls).toEqual(['project Bracket job', 'bom P From drawings']);
    expect(made).not.toHaveProperty('items');
  });

  it('stops when the project or its BOM cannot be created, and says which', async () => {
    await expect(
      begin(
        plan(),
        server((call) => (call.startsWith('project') ? 'The database is away' : null)),
      ),
    ).rejects.toThrow('The database is away');
    const s = server((call) => (call.startsWith('bom') ? 'No room' : null));
    const events: IntakeEvent[] = [];
    await expect(beginIntake(plan(), s.api, (e) => events.push(e))).rejects.toThrow(
      'No room',
    );
    expect(events.at(-1)).toEqual({
      key: 'bom',
      title: 'BOM "From drawings"',
      state: 'failed',
      detail: 'No room',
    });
  });
});

describe("a CAD file's parts", () => {
  function importing(
    states: { status: string; createdItemIds?: string[]; errorDetail?: string | null }[],
    analysis: boolean[] = [true],
  ) {
    const s = server(undefined, analysis);
    let asked = 0;
    s.api.importCad = (bomId, f) => {
      s.calls.push(`import ${bomId} ${f.name}`);
      return Promise.resolve({ id: 'U1' });
    };
    const upload = (id: string) => {
      const state = states[Math.min(asked++, states.length - 1)] ?? { status: 'running' };
      s.calls.push(`upload state ${id} ${state.status}`);
      return Promise.resolve({
        status: state.status,
        createdItemIds: state.createdItemIds ?? [],
        errorDetail: state.errorDetail ?? null,
      });
    };
    s.api.cadUpload = upload;
    return { ...s, upload };
  }
  const lastOf = (events: IntakeEvent[], key: string) =>
    events.filter((e) => e.key === key).at(-1);

  it('waits for the import, analyses each part it made from its own 3D model, and hands the parts to the chat uncosted, asking for the material', async () => {
    const s = importing([
      { status: 'queued' },
      { status: 'running' },
      { status: 'done', createdItemIds: ['C1'] },
    ]);
    const { result, events } = await run(
      plan({ parts: [], cadFiles: ['Back cover.STEP'] }),
      s,
      ['Back cover.STEP'],
    );
    expect(s.calls).toEqual([
      'project Bracket job',
      'bom P From drawings',
      'import B Back cover.STEP',
      'upload state U1 queued',
      'upload state U1 running',
      'upload state U1 done',
      'analyse C1',
    ]);
    expect(result.parts).toHaveLength(1);
    expect(result.parts[0]).toMatchObject({
      file: 'Back cover.STEP',
      itemId: 'C1',
      costed: false,
    });
    expect(result.parts[0]?.detail).toMatch(
      /^Analysed from its own 3D model\. Name its material in the chat/,
    );
    expect(s.calls.some((call) => call.startsWith('apply'))).toBe(false);
    expect(lastOf(events, 'cad:Back cover.STEP')).toMatchObject({
      state: 'done',
      detail: 'Imported: 1 part. Name its material in the chat to cost it.',
    });
  });

  it('shows the first ten parts of a large assembly beside the chat and says the rest are in the BOM', async () => {
    const ids = Array.from({ length: 14 }, (_, n) => `C${n + 1}`);
    const s = importing([{ status: 'done', createdItemIds: ids }]);
    const { result, events } = await run(plan({ parts: [], cadFiles: ['asm.zip'] }), s, [
      'asm.zip',
    ]);
    expect(result.parts.map((p) => p.itemId)).toEqual(ids.slice(0, 10));
    expect(s.calls.filter((call) => call.startsWith('analyse'))).toHaveLength(10);
    expect(lastOf(events, 'cad:asm.zip')?.detail).toBe(
      'Imported: 14 parts (the first 10 shown here, all 14 in the BOM). Name their material in the chat to cost them.',
    );
  });

  it('says why an import failed, and says so plainly when the file held no part', async () => {
    const failed = await run(
      plan({ parts: [], cadFiles: ['asm.zip'] }),
      importing([{ status: 'failed', errorDetail: 'the STEP file has no solid in it' }]),
      ['asm.zip'],
    );
    expect(failed.result.parts).toEqual([]);
    expect(lastOf(failed.events, 'cad:asm.zip')).toMatchObject({
      state: 'failed',
      detail: 'The import failed: the STEP file has no solid in it',
    });
    const empty = await run(
      plan({ parts: [], cadFiles: ['asm.zip'] }),
      importing([{ status: 'done', createdItemIds: [] }]),
      ['asm.zip'],
    );
    expect(lastOf(empty.events, 'cad:asm.zip')?.detail).toBe(
      'Imported: no part was found in the file.',
    );
  });

  it('keeps a part whose analysis is still running, and leaves an import that does not finish in time to the BOM', async () => {
    const slow = await run(
      plan({ parts: [], cadFiles: ['asm.zip'] }),
      importing([{ status: 'done', createdItemIds: ['C1'] }], [false]),
      ['asm.zip'],
    );
    expect(slow.result.parts).toHaveLength(1);
    expect(slow.result.parts[0]).toMatchObject({
      file: 'asm.zip',
      itemId: 'C1',
      costed: false,
    });
    expect(slow.result.parts[0]?.detail).toMatch(
      /^Imported\. Its analysis is still running/,
    );
    const never = importing([{ status: 'running' }]);
    const late = await run(plan({ parts: [], cadFiles: ['asm.zip'] }), never, [
      'asm.zip',
    ]);
    expect(late.result.parts).toEqual([]);
    expect(lastOf(late.events, 'cad:asm.zip')).toMatchObject({
      state: 'done',
      detail: 'Import started: its parts appear in the BOM as it finishes.',
    });
    expect(
      never.calls.filter((call) => call.startsWith('upload state')).length,
    ).toBeGreaterThan(50);
  });

  it('stops asking after the import, and analyses nothing more, once the person stops', async () => {
    let stop = false;
    const s = importing([
      { status: 'running' },
      { status: 'done', createdItemIds: ['C1', 'C2'] },
    ]);
    s.api.cadUpload = (id) => {
      stop = true;
      return s.upload(id);
    };
    const result = await runIntake(
      plan({ parts: [], cadFiles: ['asm.zip'] }),
      new Map([['asm.zip', file('asm.zip')]]),
      s.api,
      () => undefined,
      () => Promise.resolve(),
      () => stop,
    );
    expect(s.calls.filter((call) => call.startsWith('upload state'))).toHaveLength(1);
    expect(s.calls.some((call) => call.startsWith('analyse'))).toBe(false);
    expect(result.parts).toEqual([]);
  });
});

describe('a zip of drawings alone, beside the zip of the models', () => {
  type State = Awaited<ReturnType<NonNullable<IntakeApi['cadUpload']>>>;
  const refused =
    'The archive holds no STEP files. It holds 3 .pdf. Drawings sent on their own are attached to the parts already in the BOM, and this BOM has no part yet, so there is nothing to attach them to. Import the 3D models first, then send this zip again.';
  const noModel: State = {
    status: 'failed',
    createdItemIds: [],
    errorDetail: refused,
    errorCode: 'no_step_files',
  };
  const attached = (
    paths: string[],
    left: { path: string; reason: string }[] = [],
  ): State => ({
    status: 'done',
    createdItemIds: [],
    errorDetail: null,
    result: {
      drawingsOnly: true,
      attachedDrawings: paths.map((path) => ({ path, part: path })),
      unattachedDrawings: left,
    },
  });
  function sending(states: Record<string, State[]>) {
    const s = server();
    s.api.importCad = (bomId, f) => {
      s.calls.push(`import ${bomId} ${f.name}`);
      return Promise.resolve({ id: f.name });
    };
    s.api.cadUpload = (id) => {
      const left = states[id] ?? [];
      const state = (left.length > 1 ? left.shift() : left[0]) ?? {
        status: 'running',
        createdItemIds: [],
        errorDetail: null,
      };
      s.calls.push(`upload state ${id} ${state.status}`);
      return Promise.resolve(state);
    };
    return s;
  }
  const lastOf = (events: IntakeEvent[], key: string) =>
    events.filter((e) => e.key === key).at(-1);
  const both = (order: string[]) => plan({ parts: [], cadFiles: order });

  it('says how many drawings were attached to their parts and which were not, by name and with why, and makes no part of them', async () => {
    const s = sending({
      'models.zip': [{ status: 'done', createdItemIds: ['C1', 'C2'], errorDetail: null }],
      'drawings.zip': [
        attached(
          ['Drawings/bracket.pdf', 'Drawings/cover.pdf'],
          [
            {
              path: 'Drawings/bearing cap.pdf',
              reason: 'no part of the BOM shares its name',
            },
            {
              path: 'Drawings/gear.pdf',
              reason: 'Gear already has a drawing: a part keeps one drawing',
            },
          ],
        ),
      ],
    });
    const { result, events } = await run(both(['models.zip', 'drawings.zip']), s, [
      'models.zip',
      'drawings.zip',
    ]);
    expect(lastOf(events, 'cad:drawings.zip')).toEqual({
      key: 'cad:drawings.zip',
      title: 'drawings.zip',
      state: 'done',
      detail:
        'Attached 2 drawings to their parts. 2 were not attached: bearing cap.pdf (no part of the BOM shares its name); gear.pdf (Gear already has a drawing: a part keeps one drawing).',
    });
    expect(result.parts.map((p) => p.itemId)).toEqual(['C1', 'C2']);
    expect(s.calls.filter((call) => call.startsWith('analyse'))).toEqual([
      'analyse C1',
      'analyse C2',
    ]);
    expect(s.calls.filter((call) => call.startsWith('import'))).toEqual([
      'import B models.zip',
      'import B drawings.zip',
    ]);
    expect(result.cadImported).toBe(2);
  });

  it('says it in the singular, counts the drawings it does not name, and says plainly when none was attached', async () => {
    const told = async (state: State) =>
      lastOf(
        (
          await run(
            both(['models.zip', 'drawings.zip']),
            sending({
              'models.zip': [
                { status: 'done', createdItemIds: ['C1'], errorDetail: null },
              ],
              'drawings.zip': [state],
            }),
            ['models.zip', 'drawings.zip'],
          )
        ).events,
        'cad:drawings.zip',
      );
    expect(await told(attached(['a.pdf']))).toMatchObject({
      state: 'done',
      detail: 'Attached 1 drawing to its part.',
    });
    expect(
      await told(
        attached(
          ['a.pdf', 'b.pdf'],
          [{ path: 'c.pdf', reason: 'it is encrypted, so it was not read' }],
        ),
      ),
    ).toMatchObject({
      state: 'done',
      detail:
        'Attached 2 drawings to their parts. 1 was not attached: c.pdf (it is encrypted, so it was not read).',
    });
    const none = Array.from({ length: 8 }, (_, n) => ({
      path: `d${n + 1}.pdf`,
      reason: 'no part of the BOM shares its name',
    }));
    expect(await told(attached([], none))).toMatchObject({
      state: 'failed',
      detail: `None of the 8 drawings was attached to a part: ${none
        .slice(0, 6)
        .map((d) => `${d.path} (${d.reason})`)
        .join('; ')} and 2 more.`,
    });
    expect(await told(attached([], none.slice(0, 1)))).toMatchObject({
      state: 'failed',
      detail:
        'The drawing was not attached to a part: d1.pdf (no part of the BOM shares its name).',
    });
  });

  it('sends the drawings again after the models when they were given first: the refusal of an empty BOM is not the last word', async () => {
    const s = sending({
      'drawings.zip': [noModel, attached(['bracket.pdf', 'cover.pdf', 'gear.pdf'])],
      'models.zip': [
        { status: 'running', createdItemIds: [], errorDetail: null },
        { status: 'done', createdItemIds: ['C1'], errorDetail: null },
      ],
    });
    const { result, events } = await run(both(['drawings.zip', 'models.zip']), s, [
      'drawings.zip',
      'models.zip',
    ]);
    expect(s.calls.slice(2)).toEqual([
      'import B drawings.zip',
      'upload state drawings.zip failed',
      'import B models.zip',
      'upload state models.zip running',
      'upload state models.zip done',
      'analyse C1',
      'import B drawings.zip',
      'upload state drawings.zip done',
    ]);
    expect(
      events.filter((e) => e.key === 'cad:drawings.zip').map((e) => e.state),
    ).not.toContain('failed');
    expect(
      events.filter((e) => e.key === 'cad:drawings.zip').map((e) => e.detail),
    ).toContain(
      'It holds no 3D model. It is sent again after the other files, in case it holds the drawings of their parts',
    );
    expect(lastOf(events, 'cad:drawings.zip')).toMatchObject({
      state: 'done',
      detail: 'Attached 3 drawings to their parts.',
    });
    expect(result.parts.map((p) => p.itemId)).toEqual(['C1']);
    expect(result.cadImported).toBe(2);
  });

  it('lets the refusal stand when no other file brought a part, when the zip is alone, and when the person stopped', async () => {
    const empty = sending({
      'drawings.zip': [noModel],
      'models.zip': [
        {
          status: 'failed',
          createdItemIds: [],
          errorDetail: 'the STEP file has no solid in it',
        },
      ],
    });
    const unlucky = await run(both(['drawings.zip', 'models.zip']), empty, [
      'drawings.zip',
      'models.zip',
    ]);
    expect(lastOf(unlucky.events, 'cad:drawings.zip')).toMatchObject({
      state: 'failed',
      detail: `The import failed: ${refused}`,
    });
    expect(empty.calls.filter((call) => call === 'import B drawings.zip')).toHaveLength(
      1,
    );

    const alone = sending({ 'drawings.zip': [noModel] });
    const single = await run(both(['drawings.zip']), alone, ['drawings.zip']);
    expect(
      single.events.filter((e) => e.key === 'cad:drawings.zip').map((e) => e.state),
    ).toEqual(['running', 'running', 'failed']);
    expect(lastOf(single.events, 'cad:drawings.zip')?.detail).toBe(
      `The import failed: ${refused}`,
    );

    let stop = false;
    const halted = sending({
      'drawings.zip': [noModel],
      'models.zip': [{ status: 'done', createdItemIds: ['C1'], errorDetail: null }],
    });
    const analyse = halted.api.analyse.bind(halted.api);
    halted.api.analyse = (id) => {
      stop = true;
      return analyse(id);
    };
    const events: IntakeEvent[] = [];
    await runIntake(
      both(['drawings.zip', 'models.zip']),
      new Map(['drawings.zip', 'models.zip'].map((n) => [n, file(n)])),
      halted.api,
      (e) => events.push(e),
      () => Promise.resolve(),
      () => stop,
    );
    expect(lastOf(events, 'cad:drawings.zip')).toMatchObject({
      state: 'failed',
      detail: `The import failed: ${refused}`,
    });
    expect(halted.calls.filter((call) => call === 'import B drawings.zip')).toHaveLength(
      1,
    );
  });

  it('does not wait with a zip refused while the BOM already has parts, nor with a failure of another kind', async () => {
    const s = sending({
      'junk.zip': [
        {
          status: 'failed',
          createdItemIds: [],
          errorDetail: 'The archive holds no STEP files. It holds 2 .txt.',
          errorCode: 'no_step_files',
        },
      ],
      'models.zip': [{ status: 'done', createdItemIds: ['C1'], errorDetail: null }],
    });
    const { events } = await run(plan({ cadFiles: ['junk.zip', 'models.zip'] }), s, [
      'a.png',
      'a.step',
      'junk.zip',
      'models.zip',
    ]);
    expect(lastOf(events, 'cad:junk.zip')).toMatchObject({
      state: 'failed',
      detail: 'The import failed: The archive holds no STEP files. It holds 2 .txt.',
    });
    expect(s.calls.filter((call) => call === 'import B junk.zip')).toHaveLength(1);

    const broken = sending({
      'bad.zip': [
        {
          status: 'failed',
          createdItemIds: [],
          errorDetail: 'The archive cannot be read.',
          errorCode: 'archive_unreadable',
        },
      ],
      'models.zip': [{ status: 'done', createdItemIds: ['C1'], errorDetail: null }],
    });
    const other = await run(both(['bad.zip', 'models.zip']), broken, [
      'bad.zip',
      'models.zip',
    ]);
    expect(lastOf(other.events, 'cad:bad.zip')).toMatchObject({
      state: 'failed',
      detail: 'The import failed: The archive cannot be read.',
    });
    expect(broken.calls.filter((call) => call === 'import B bad.zip')).toHaveLength(1);
  });
});

describe('a zip planned before anything was created, on Create', () => {
  const assemblyPlan = {
    name: 'Cylinder liner',
    location: 'India',
    annualVolume: 5000,
    productionLifeYears: 5,
    fallback: { processGroup: 'Machining', materialGrade: 'Aluminum, ANSI 6061' },
    parts: [
      {
        key: '0:2',
        processGroup: 'Die Casting',
        materialGrade: 'Generic Aluminum, AA 380',
        why: 'A thick sleeve is cast.',
      },
    ],
    understood: '',
    decisions: [],
    costing: '',
    open: [],
    sources: [],
  };
  const planned = () =>
    plan({
      parts: [],
      cadFiles: ['liner.zip'],
      location: 'India',
      annualVolume: 5000,
      productionLifeYears: 5,
      assembly: { file: 'liner.zip', uploadId: 'U1', plan: assemblyPlan },
    });
  function approving(failOn?: string) {
    const s = server(
      failOn ? (call) => (call === failOn ? 'the analysis failed' : null) : undefined,
    );
    let asked = 0;
    s.api.approveCad = (uploadId, bomId) => {
      s.calls.push(`approve ${uploadId} ${bomId}`);
      return Promise.resolve(null);
    };
    s.api.cadUpload = (id) => {
      s.calls.push(`upload state ${id}`);
      return Promise.resolve(
        ++asked < 2
          ? { status: 'materializing', createdItemIds: [], errorDetail: null }
          : {
              status: 'done',
              createdItemIds: ['A1', 'S1', 'F1'],
              errorDetail: null,
              result: {
                items: [
                  { id: 'A1', definition: null },
                  { id: 'S1', definition: '0:2' },
                  { id: 'F1', definition: '0:3' },
                ],
              },
            },
      );
    };
    return s;
  }

  const keeping = (s: ReturnType<typeof server>, refuse = false) => {
    s.api.keepScenario = (id, scenario) => {
      s.calls.push(
        `keep ${id} ${scenario.location} ${scenario.materialGrade} vol ${scenario.annualVolume ?? '-'} life ${scenario.productionLifeYears ?? '-'}${'route' in scenario ? ' WITH A ROUTE' : ''}`,
      );
      return refuse ? Promise.reject(new Error('not just now')) : Promise.resolve(null);
    };
    return s;
  };

  it("keeps what was decided for each part of a CAD file with the part before its analysis: the material, the quantity and the place are the part's whatever the analysis does", async () => {
    const s = keeping(approving('analyse F1'));
    const { result } = await run(planned(), s, ['liner.zip']);
    expect(s.calls.slice(5)).toEqual([
      'group S1 Die Casting',
      'keep S1 India Generic Aluminum, AA 380 vol 5000 life 5',
      'analyse S1',
      'apply S1 India auto Generic Aluminum, AA 380 vol 5000 batch - life 5',
      'group F1 Machining',
      'keep F1 India Aluminum, ANSI 6061 vol 5000 life 5',
      'analyse F1',
    ]);
    expect(result.parts.map((p) => p.costed)).toEqual([true, false]);
  });

  it('costs the part all the same when its scenario could not be kept first: the costing writes it', async () => {
    const s = keeping(approving(), true);
    const { result } = await run(planned(), s, ['liner.zip']);
    expect(result.parts.map((p) => p.costed)).toEqual([true, true]);
    expect(s.calls.filter((call) => call.startsWith('apply'))).toHaveLength(2);
  });

  it("keeps the scenario of a part made from a drawing and its model before that part's analysis too", async () => {
    const s = keeping(server());
    await run(plan(), s);
    expect(s.calls.slice(4)).toEqual([
      'group I1 Machining',
      'keep I1 India Aluminum, ANSI 6061 vol 5000 life -',
      'analyse I1',
      'apply I1 India auto Aluminum, ANSI 6061 vol 5000 batch -',
    ]);
  });

  it('puts the read file in the BOM instead of importing it again, and costs every part as the plan says, the assembly by its parts', async () => {
    const s = approving();
    const { result, events } = await run(planned(), s, ['liner.zip']);
    expect(s.calls.filter((call) => call.startsWith('import'))).toEqual([]);
    expect(s.calls).toEqual([
      'project Bracket job',
      'bom P From drawings',
      'approve U1 B',
      'upload state U1',
      'upload state U1',
      'group S1 Die Casting',
      'analyse S1',
      'apply S1 India auto Generic Aluminum, AA 380 vol 5000 batch - life 5',
      'group F1 Machining',
      'analyse F1',
      'apply F1 India auto Aluminum, ANSI 6061 vol 5000 batch - life 5',
    ]);
    expect(result.cadImported).toBe(1);
    expect(result.parts).toEqual([
      {
        file: 'liner.zip',
        itemId: 'S1',
        costed: true,
        detail: 'Costed from its own 3D model as Die Casting, Generic Aluminum, AA 380.',
      },
      {
        file: 'liner.zip',
        itemId: 'F1',
        costed: true,
        detail: 'Costed from its own 3D model as Machining, Aluminum, ANSI 6061.',
      },
    ]);
    expect(events.filter((e) => e.key === 'cad:liner.zip').at(-1)).toMatchObject({
      state: 'done',
      detail: '3 items in the BOM; 2 of 2 parts costed.',
    });
  });

  it('leaves out a part the person removed from the BOM before its turn: it is no failure, and the others are costed', async () => {
    const s = approving();
    const group = s.api.setProcessGroup.bind(s.api);
    s.api.setProcessGroup = (id, processGroup) =>
      id === 'S1'
        ? Promise.reject(Object.assign(new Error('BOM item not found'), { status: 404 }))
        : group(id, processGroup);
    const { result, events } = await run(planned(), s, ['liner.zip']);
    expect(result.parts).toEqual([
      {
        file: 'liner.zip',
        itemId: 'F1',
        costed: true,
        detail: 'Costed from its own 3D model as Machining, Aluminum, ANSI 6061.',
      },
    ]);
    expect(events.filter((e) => e.key === 'cad:liner.zip').at(-1)).toMatchObject({
      state: 'done',
      detail:
        '2 items in the BOM; 1 of 1 part costed (1 removed from the BOM was left out).',
    });
  });

  it('says a part of the BOM that was removed before it was costed again is not costed, without calling it a failure', async () => {
    const s = server();
    s.api.setProcessGroup = () =>
      Promise.reject(Object.assign(new Error('BOM item not found'), { status: 404 }));
    const events: { state: string; detail: string }[] = [];
    const result = await runIntake(
      plan({
        parts: [{ ...part('Ring'), file: 'Ring', name: 'Ring', inBom: { itemId: 'X' } }],
      }),
      new Map(),
      s.api,
      (e) => {
        events.push(e);
      },
      () => Promise.resolve(),
      () => false,
      { projectId: 'P0', bomId: 'B0' },
    );
    expect(result.parts).toEqual([
      {
        file: 'Ring',
        itemId: 'X',
        costed: false,
        detail: 'It was removed from the BOM, so it is not costed.',
      },
    ]);
    expect(events.some((e) => e.state === 'failed')).toBe(false);
  });

  it('says why a part put in the BOM without a model of its own (too large to keep) is not costed, and costs the others', async () => {
    const s = approving();
    const ask = s.api.cadUpload?.bind(s.api);
    s.api.cadUpload = async (id) => {
      const upload = await (ask ?? (() => Promise.reject(new Error('no upload'))))(id);
      return upload.status !== 'done'
        ? upload
        : {
            ...upload,
            result: {
              ...upload.result,
              withoutModel: [
                {
                  definition: '0:2',
                  reason:
                    'Its own 3D model is too large to keep (over 50 MB), so Front cover was created without one.',
                },
              ],
            },
          };
    };
    const { result, events } = await run(planned(), s, ['liner.zip']);
    expect(s.calls.some((call) => call.endsWith(' S1') || call.includes(' S1 '))).toBe(
      false,
    );
    expect(result.parts).toEqual([
      {
        file: 'liner.zip',
        itemId: 'S1',
        costed: false,
        detail:
          'Not costed: Its own 3D model is too large to keep (over 50 MB), so Front cover was created without one.',
      },
      {
        file: 'liner.zip',
        itemId: 'F1',
        costed: true,
        detail: 'Costed from its own 3D model as Machining, Aluminum, ANSI 6061.',
      },
    ]);
    expect(events.filter((e) => e.key === 'cad:liner.zip').at(-1)).toMatchObject({
      state: 'failed',
      detail: '3 items in the BOM; 1 of 2 parts costed.',
    });
  });

  it('says which part could not be costed and costs the others', async () => {
    const s = approving('analyse S1');
    const { result, events } = await run(planned(), s, ['liner.zip']);
    expect(result.parts.map((p) => [p.itemId, p.costed])).toEqual([
      ['S1', false],
      ['F1', true],
    ]);
    expect(result.parts[0]?.detail).toBe('Not costed: the analysis failed');
    expect(events.filter((e) => e.key === 'cad:liner.zip').at(-1)).toMatchObject({
      state: 'failed',
      detail: '3 items in the BOM; 1 of 2 parts costed.',
    });
  });

  const importedFirst = {
    projectId: 'P9',
    bomId: 'B9',
    cad: { file: 'liner.zip', uploadId: 'U1' },
  };
  const carryOn = (p: IntakePlan, s: ReturnType<typeof server>) => {
    const events: IntakeEvent[] = [];
    return runIntake(
      p,
      new Map([['liner.zip', file('liner.zip')]]),
      s.api,
      (e) => events.push(e),
      () => Promise.resolve(),
      () => false,
      importedFirst,
    ).then((result) => ({ result, events }));
  };

  it('costs the parts of a file that was imported before the questions, without creating, importing or approving anything again', async () => {
    const s = approving();
    const { result, events } = await carryOn(planned(), s);
    expect(s.calls).toEqual([
      'upload state U1',
      'upload state U1',
      'group S1 Die Casting',
      'analyse S1',
      'apply S1 India auto Generic Aluminum, AA 380 vol 5000 batch - life 5',
      'group F1 Machining',
      'analyse F1',
      'apply F1 India auto Aluminum, ANSI 6061 vol 5000 batch - life 5',
    ]);
    expect(result).toMatchObject({ projectId: 'P9', bomId: 'B9', cadImported: 1 });
    expect(result.parts.map((p) => [p.itemId, p.costed])).toEqual([
      ['S1', true],
      ['F1', true],
    ]);
    expect(
      events.some(
        (e) =>
          e.detail === 'Putting its parts in the BOM' ||
          e.detail === 'Sending to the CAD import',
      ),
    ).toBe(false);
    expect(events.at(-1)).toMatchObject({
      key: 'cad:liner.zip',
      state: 'done',
      detail: '3 items in the BOM; 2 of 2 parts costed.',
    });
  });

  it("has the BOM's shown costs computed again when the parts are costed, so they are not left at 0.00, and never for a job that costed nothing", async () => {
    const s = approving();
    s.api.recalculateBom = (bomId) => {
      s.calls.push(`recalculate ${bomId}`);
      return Promise.resolve(null);
    };
    await carryOn(planned(), s);
    expect(s.calls.filter((call) => call.startsWith('recalculate'))).toEqual([
      'recalculate B9',
    ]);
    expect(s.calls.at(-1)).toBe('recalculate B9');

    const none = approving('analyse S1');
    none.api.recalculateBom = (bomId) => {
      none.calls.push(`recalculate ${bomId}`);
      return Promise.resolve(null);
    };
    none.api.analyse = () => Promise.reject(new Error('the engine is away'));
    const { result } = await carryOn(planned(), none);
    expect(result.parts.some((p) => p.costed)).toBe(false);
    expect(none.calls.filter((call) => call.startsWith('recalculate'))).toEqual([]);
  });

  it('shows the costs of a larger file as they come, a few parts at a time, and goes on when that asking fails', async () => {
    const s = server();
    const ids = Array.from({ length: 7 }, (_, n) => `I${n + 1}`);
    s.api.cadUpload = () =>
      Promise.resolve({
        status: 'done',
        createdItemIds: ids,
        errorDetail: null,
        result: { items: ids.map((id, n) => ({ id, definition: `0:${n + 2}` })) },
      });
    let asked = 0;
    s.api.recalculateBom = (bomId) => {
      s.calls.push(`recalculate ${bomId}`);
      return ++asked === 1 ? Promise.reject(new Error('busy')) : Promise.resolve(null);
    };
    const { result } = await carryOn(planned(), s);
    expect(result.parts.filter((p) => p.costed)).toHaveLength(7);
    const order = s.calls
      .filter((call) => call.startsWith('apply') || call.startsWith('recalculate'))
      .map((call) => call.split(' ').slice(0, 2).join(' '));
    expect(order).toEqual([
      'apply I1',
      'apply I2',
      'apply I3',
      'recalculate B9',
      'apply I4',
      'apply I5',
      'apply I6',
      'recalculate B9',
      'apply I7',
      'recalculate B9',
    ]);
  });

  it('writes the yearly quantity to the project as well, made just now or before the questions, and goes on when that fails', async () => {
    const s = approving();
    s.api.setProjectVolume = (projectId, annualVolume) => {
      s.calls.push(`project volume ${projectId} ${annualVolume}`);
      return Promise.reject(new Error('refused'));
    };
    const first = await carryOn(planned(), s);
    expect(s.calls).toContain('project volume P9 5000');
    expect(first.result.parts.filter((p) => p.costed)).toHaveLength(2);
    const fresh = approving();
    fresh.api.setProjectVolume = (projectId, annualVolume) => {
      fresh.calls.push(`project volume ${projectId} ${annualVolume}`);
      return Promise.resolve(null);
    };
    await run(planned(), fresh, ['liner.zip']);
    expect(fresh.calls.filter((call) => call.startsWith('project volume'))).toEqual([
      'project volume P 5000',
    ]);
    const none = approving();
    none.api.setProjectVolume = () => {
      none.calls.push('project volume');
      return Promise.resolve(null);
    };
    await run(plan({ parts: [], cadFiles: ['liner.zip'], annualVolume: null }), none, [
      'liner.zip',
    ]);
    expect(none.calls).not.toContain('project volume');
  });

  it('does not import a file twice when it was imported first and no plan came of it: its parts are analysed and wait for their material', async () => {
    const s = approving();
    s.api.importCad = () => {
      s.calls.push('import again');
      return Promise.resolve({ id: 'U2' });
    };
    const { result } = await carryOn(plan({ parts: [], cadFiles: ['liner.zip'] }), s);
    expect(s.calls).not.toContain('import again');
    expect(s.calls.filter((call) => call.startsWith('apply'))).toEqual([]);
    expect(result.cadImported).toBe(1);
    expect(
      result.parts.every((p) => !p.costed && p.detail.includes('Name its material')),
    ).toBe(true);
  });
});

describe('3D models sent after the drawings', () => {
  const model = (file: string, over: Partial<PlanPart> = {}): PlanPart =>
    drawn(file, {
      model: file,
      name: file.replace('.step', ''),
      partNumber: file.replace('.step', ''),
      shape: null,
      ...over,
    });
  const names = ['P1-R2.step', 'P2-R1.step'];
  const made = { projectId: 'P0', bomId: 'B0' };

  it("puts them in the BOM the chat already made, and costs each from its model with its drawn part's material and process", async () => {
    const s = server();
    const result = await runIntake(
      plan({
        parts: [
          model('P1-R2.step', {
            earlier: { itemId: 'D1', name: 'Ring 1', attach: false },
          }),
        ],
      }),
      new Map(names.map((n) => [n, file(n)])),
      s.api,
      () => undefined,
      () => Promise.resolve(),
      () => false,
      made,
    );
    expect(s.calls.slice(0, 3)).toEqual([
      'item P1-R2 qty 2 vol 5000 grade Aluminum, ANSI 6061',
      'upload I1 P1-R2.step',
      'group I1 Machining',
    ]);
    expect(result).toMatchObject({
      projectId: 'P0',
      bomId: 'B0',
      parts: [
        {
          itemId: 'I1',
          costed: true,
          detail:
            'Costed from your 3D model (P1-R2.step) with the material and process of Ring 1, drawn earlier in this chat.',
        },
      ],
    });
  });

  it('adds each to its drawn part when asked: the part is not made again, only its 3D model is sent, and it is costed again from it', async () => {
    const s = server();
    const result = await runIntake(
      plan({
        parts: [
          model('P1-R2.step', {
            earlier: { itemId: 'D1', name: 'Ring 1', attach: true },
          }),
        ],
      }),
      new Map(names.map((n) => [n, file(n)])),
      s.api,
      () => undefined,
      () => Promise.resolve(),
      () => false,
      made,
    );
    expect(s.calls).toEqual([
      'upload D1 P1-R2.step',
      'group D1 Machining',
      'analyse D1',
      'apply D1 India auto Aluminum, ANSI 6061 vol 5000 batch -',
    ]);
    expect(result).toMatchObject({
      bomId: 'B0',
      parts: [
        {
          itemId: 'D1',
          costed: true,
          detail:
            "Costed from your 3D model (P1-R2.step), added to Ring 1: its cost from the drawing is replaced by the model's.",
        },
      ],
    });
  });

  it("makes no more than two parts at a time, and keeps each outcome in the plan's order", async () => {
    let now = 0,
      most = 0;
    const s = server();
    const analysed = s.api;
    const answer = (id: string) => analysed.analyse(id);
    const api: IntakeApi = {
      ...analysed,
      analyse: async (id) => {
        now++;
        most = Math.max(most, now);
        await new Promise((resolve) => {
          setTimeout(resolve, id === 'I1' ? 20 : 1);
        });
        now--;
        return answer(id);
      },
    };
    const parts = ['a', 'b', 'c', 'd'].map((n) => part(`${n}.png`));
    const result = await runIntake(
      plan({ parts }),
      new Map(
        ['a', 'b', 'c', 'd']
          .flatMap((n) => [`${n}.png`, `${n}.step`])
          .map((n) => [n, file(n)]),
      ),
      api,
      () => undefined,
      () => Promise.resolve(),
    );
    expect(most).toBe(2);
    expect(result.parts.map((p) => p.file)).toEqual(['a.png', 'b.png', 'c.png', 'd.png']);
  });
});

describe('every part in the BOM first, then each costed', () => {
  const names = ['a', 'b', 'c'].flatMap((n) => [`${n}.png`, `${n}.step`]);
  const three = () => plan({ parts: ['a', 'b', 'c'].map((n) => part(`${n}.png`)) });

  it('puts every part in the BOM with its files and its process before any is analysed, and tells what is made as it goes', async () => {
    const s = server();
    const told: IntakeResult[] = [];
    const result = await runIntake(
      three(),
      new Map(names.map((n) => [n, file(n)])),
      s.api,
      () => undefined,
      () => Promise.resolve(),
      () => false,
      undefined,
      (sofar) => told.push(sofar),
    );
    const lastIn = Math.max(
      ...s.calls.map((c, i) => (/^(upload|group)/.test(c) ? i : -1)),
    );
    expect(lastIn).toBeLessThan(s.calls.findIndex((c) => c.startsWith('analyse')));
    expect(told.map((t) => t.parts.map((p) => [p.itemId, p.detail]))).toEqual([
      [],
      [
        ['I1', 'In the BOM, to be costed.'],
        ['I2', 'In the BOM, to be costed.'],
        ['I3', 'In the BOM, to be costed.'],
      ],
    ]);
    expect(told.every((t) => t.stopped === true && t.bomId === 'B')).toBe(true);
    expect(result.parts.map((p) => p.costed)).toEqual([true, true, true]);
  });

  it('leaves a part whose costing a stop kept from beginning in the BOM, with its files, to be costed again', async () => {
    const s = server();
    const result = await runIntake(
      three(),
      new Map(names.map((n) => [n, file(n)])),
      s.api,
      () => undefined,
      () => Promise.resolve(),
      () => s.calls.some((c) => c.startsWith('analyse')),
    );
    expect(s.calls).toContain('upload I3 c.png + c.step');
    expect(s.calls).toContain('group I3 Machining');
    expect(result.parts[2]).toEqual({
      file: 'c.png',
      itemId: 'I3',
      costed: false,
      detail: 'Stopped before it was costed.',
    });
  });
});

describe('a part in the BOM already, costed again', () => {
  const again = (over: Partial<PlanPart> = {}): PlanPart =>
    drawn('Ring', {
      shape: null,
      partNumber: 'Ring',
      grade: 'Titanium, Ti-6Al-4V',
      processGroup: 'Machining',
      inBom: { itemId: 'X' },
      ...over,
    });

  it('is not created and nothing is sent to it: its process is set, and it is analysed and costed where it is', async () => {
    const s = server();
    const result = await runIntake(
      plan({ parts: [again()], region: 'pune' }),
      new Map(),
      s.api,
      () => undefined,
      () => Promise.resolve(),
      () => false,
      { projectId: 'P0', bomId: 'B0' },
    );
    expect(s.calls).toEqual([
      'group X Machining',
      'analyse X',
      'apply X India auto Titanium, Ti-6Al-4V vol 5000 batch -',
    ]);
    expect(result).toMatchObject({
      bomId: 'B0',
      parts: [
        {
          file: 'Ring',
          itemId: 'X',
          costed: true,
          detail: 'Costed again, with Titanium, Ti-6Al-4V by Machining.',
        },
      ],
    });
  });

  it('takes the drawing sent for a part made from its 3D model before: the drawing and what it states go to that part, no part is created, and it is costed again', async () => {
    const s = server();
    const drawing = again({
      file: 'ring.pdf',
      tolerances: [{ kind: 'size', stated: 'Ø20 H7' } as never],
      inBom: { itemId: 'X', addDrawing: true },
      earlier: { itemId: 'X', name: 'Ring', attach: true },
    });
    const result = await runIntake(
      plan({ parts: [drawing] }),
      new Map([['ring.pdf', file('ring.pdf')]]),
      s.api,
      () => undefined,
      () => Promise.resolve(),
      () => false,
      { projectId: 'P0', bomId: 'B0' },
    );
    expect(s.calls).toEqual([
      'reading X Ø20 H7',
      'upload X ring.pdf',
      'group X Machining',
      'analyse X',
      'apply X India auto Titanium, Ti-6Al-4V vol 5000 batch -',
    ]);
    expect(result.parts).toEqual([
      {
        file: 'ring.pdf',
        itemId: 'X',
        costed: true,
        detail:
          'Costed again from its 3D model, with ring.pdf added as its drawing. It is one part, with Titanium, Ti-6Al-4V by Machining.',
      },
    ]);
  });

  it('says a part of the BOM stopped at its analysis, not at its creation, and the other parts are still costed', async () => {
    const down =
      'The CAD engine is not answering, so ring.step was not analysed. Nothing is wrong with the file: try again in a minute.';
    const s = server((call) => (call === 'analyse X' ? down : null));
    const result = await runIntake(
      plan({
        parts: [
          again(),
          again({ file: 'Spacer', name: 'Spacer', inBom: { itemId: 'Y' } }),
        ],
      }),
      new Map(),
      s.api,
      () => undefined,
      () => Promise.resolve(),
      () => false,
      { projectId: 'P0', bomId: 'B0' },
    );
    expect(result.parts[0]).toEqual({
      file: 'Ring',
      itemId: 'X',
      costed: false,
      detail: `Stopped while analysing it: ${down}`,
    });
    expect(result.parts[1]).toMatchObject({ file: 'Spacer', itemId: 'Y', costed: true });
  });

  it('says where it stopped when the drawing could not be added, and names the part it is of', async () => {
    const s = server((call) =>
      call.startsWith('upload') ? 'The file is too large.' : null,
    );
    const drawing = again({ file: 'ring.pdf', inBom: { itemId: 'X', addDrawing: true } });
    const result = await runIntake(
      plan({ parts: [drawing] }),
      new Map([['ring.pdf', file('ring.pdf')]]),
      s.api,
      () => undefined,
      () => Promise.resolve(),
      () => false,
      { projectId: 'P0', bomId: 'B0' },
    );
    expect(result.parts).toEqual([
      {
        file: 'ring.pdf',
        itemId: 'X',
        costed: false,
        detail: 'Stopped while adding its drawing: The file is too large.',
      },
    ]);
    expect(s.calls.some((call) => call.startsWith('apply'))).toBe(false);
  });

  it('keeps the size taken for a part that has only its drawing, and says when that size is an estimate', async () => {
    const s = server();
    const sized = again({
      shape: { kind: 'block', lengthMm: 120, widthMm: 80, heightMm: 40 },
      sizeEstimated: true,
      inBom: { itemId: 'X', drawingOnly: true },
    });
    const result = await runIntake(
      plan({ parts: [sized] }),
      new Map(),
      s.api,
      () => undefined,
      () => Promise.resolve(),
      () => false,
      { projectId: 'P0', bomId: 'B0' },
    );
    expect(s.calls[0]).toMatch(/^reading X .*form block$/);
    expect(result.parts[0]?.detail).toBe(
      "Costed again, with Titanium, Ti-6Al-4V by Machining. Its overall size is an estimate, as the drawing does not state it: check it in the part's drawing reading, and cost it again with the right size if it differs.",
    );
  });

  it('says what it still lacks when the person skipped it', async () => {
    const s = server();
    const result = await runIntake(
      plan({ parts: [again({ grade: null })] }),
      new Map(),
      s.api,
      () => undefined,
      () => Promise.resolve(),
      () => false,
      { projectId: 'P0', bomId: 'B0' },
    );
    expect(s.calls).toEqual([]);
    expect(result.parts).toEqual([
      {
        file: 'Ring',
        itemId: 'X',
        costed: false,
        detail: 'Choose the material grade to cost this part.',
      },
    ]);
  });
});
