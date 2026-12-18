import JSZip from 'jszip';

import {
  expandArchiveInWorker,
  withHeavyWorkSlot,
} from '../../../common/heavy-work/heavy-work';
import {
  attachedFiles,
  MAX_DRAWINGS_SHOWN,
  MAX_PARASOLID_CONVERTED,
  NOT_SHOWN,
  PackReader,
  shownToModel,
} from '../../../modules/drawing-readings/pack-facts';

jest.mock('../../../common/heavy-work/heavy-work', () => {
  const actual = jest.requireActual<
    typeof import('../../../common/heavy-work/heavy-work')
  >('../../../common/heavy-work/heavy-work');
  return {
    ...actual,
    withHeavyWorkSlot: jest.fn(<T>(fn: () => Promise<T>) => fn()),
    expandArchiveInWorker: jest.fn(actual.expandArchiveInWorker),
  };
});

import type { AssemblyReport } from '../../../modules/cad-uploads/assembly-report';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const report = (): AssemblyReport => ({
  schema_version: 1,
  units: 'mm',
  status: 'complete',
  inputs: [],
  assembly: [],
  problems: [],
  parts: [
    {
      id: 'p1',
      name: 'Flange',
      file: 'pack/flange.step',
      quantity_total: 2,
      volume_mm3: 12345.6,
      surface_area_mm2: 987.6,
      bounding_box: { length: 100, width: 50, height: 10, diagonal: 112 },
    },
  ],
});

async function pack(files: Record<string, Buffer | string>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, data] of Object.entries(files)) zip.file(name, data);
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('PackReader', () => {
  it('unpacks each zip under a heavy-work slot, with one expansion budget for the whole question', async () => {
    const reader = new PackReader(
      () => Promise.resolve(report()),
      () => Promise.resolve({ ok: false, why: 'x' }),
    );
    const zip = await pack({ 'a.png': PNG });
    const expand = jest.mocked(expandArchiveInWorker);
    expand.mockClear();
    const heavy = jest.mocked(withHeavyWorkSlot);
    heavy.mockClear();
    const facts = await reader.read([
      { buffer: zip, originalname: 'one.zip' },
      { buffer: zip, originalname: 'two.zip' },
    ]);
    expect(heavy).toHaveBeenCalledTimes(2);
    expect(facts.card).toContain('Attached: 2 files');
    const [first, second] = expand.mock.calls.map((call) => call[2].maxTotalBytes);
    expect(second).toBe(first - PNG.length);
  });

  it('converts a Parasolid file to STEP and measures it like any STEP file', async () => {
    const measured: string[][] = [];
    const reader = new PackReader(
      (steps) => {
        measured.push(steps.map((s) => s.path));
        return Promise.resolve(report());
      },
      () => Promise.resolve({ ok: true, bytes: Buffer.from('ISO-10303-21;') }),
    );
    const facts = await reader.read([
      { buffer: Buffer.from('x'), originalname: 'body.x_t' },
    ]);
    expect(measured).toEqual([['body.x_t (as STEP)']]);
    expect(facts.card).toContain('1 STEP or Parasolid');
    expect(facts.notRead).toEqual([]);
  });

  it('says why a Parasolid file was not converted, and asks for STEP', async () => {
    const reader = new PackReader(
      () => Promise.resolve(report()),
      () =>
        Promise.resolve({
          ok: false,
          why: 'this CAD engine cannot read Parasolid: export it as STEP',
        }),
    );
    const facts = await reader.read([
      { buffer: Buffer.from('x'), originalname: 'body.x_b' },
    ]);
    expect(facts.notRead).toEqual([
      'body.x_b (this CAD engine cannot read Parasolid: export it as STEP)',
    ]);
  });

  it('converts at most the first few Parasolid files of a pack and names the rest', async () => {
    let converted = 0;
    const reader = new PackReader(
      () => Promise.resolve(report()),
      () => {
        converted++;
        return Promise.resolve({ ok: true as const, bytes: Buffer.from('x') });
      },
    );
    const files: Record<string, string> = {};
    for (let i = 0; i < MAX_PARASOLID_CONVERTED + 3; i++) files[`p${i}.x_t`] = 'x';
    const facts = await reader.read([
      { buffer: await pack(files), originalname: 'pack.zip' },
    ]);
    expect(converted).toBe(MAX_PARASOLID_CONVERTED);
    expect(facts.notRead).toHaveLength(3);
    expect(facts.notRead[0]).toContain(
      `past the first ${MAX_PARASOLID_CONVERTED} Parasolid files`,
    );
  });

  it('lists a zip, measures its STEP files and shows its drawings', async () => {
    const measured: string[][] = [];
    const reader = new PackReader(async (steps) => {
      measured.push(steps.map((s) => s.path));
      return report();
    });
    const zip = await pack({
      'flange.step': 'ISO-10303-21;',
      'flange.png': PNG,
      'notes.txt': 'hello',
    });

    const facts = await reader.read([{ buffer: zip, originalname: 'pack.zip' }]);

    expect(measured).toHaveLength(1);
    expect(measured[0]![0]).toMatch(/flange\.step$/);
    expect(facts.card).toContain('1 STEP or Parasolid, 1 drawing');
    expect(facts.card).toMatch(
      /flange \(.*flange\.step\) qty 2, box 100\.0 x 50\.0 x 10\.0, volume 12346/,
    );
    expect(facts.drawings.map((d) => d.type)).toEqual(['text', 'image']);
  });

  it('says so, and goes on, when the engine cannot measure', async () => {
    const reader = new PackReader(() => Promise.reject(new Error('socket hang up')));
    const facts = await reader.read([
      { buffer: Buffer.from('ISO-10303-21;'), originalname: 'a.step' },
    ]);
    expect(facts.card).toContain('could not be measured (the CAD engine did not answer)');
    expect(facts.card).toContain('a.step');
    expect(facts.notRead).toEqual([
      'the STEP files could not be measured (the CAD engine did not answer)',
    ]);
  });

  it('names a one-part file by its file, not by its last feature, and says a refused engine in words', async () => {
    const named = {
      ...report(),
      parts: [
        { ...report().parts[0]!, name: 'Chamfer', file: 'pack/1_1_cylinderBlock.step' },
        { ...report().parts[0]!, id: 'p2', name: 'Boss', file: 'pack/asm.step' },
        { ...report().parts[0]!, id: 'p3', name: 'Rib', file: 'pack/asm.step' },
      ],
    };
    const facts = await new PackReader(() => Promise.resolve(named)).read([
      { buffer: Buffer.from('ISO-10303-21;'), originalname: 'a.step' },
    ]);
    expect(facts.card).toContain('- 1_1_cylinderBlock (pack/1_1_cylinderBlock.step)');
    expect(facts.card).toContain('- Boss (pack/asm.step)');
    expect(facts.card).toContain('- Rib (pack/asm.step)');
    const refused = await new PackReader(() =>
      Promise.reject(
        Object.assign(new Error('Request failed with status code 403'), {
          response: { status: 403 },
        }),
      ),
    ).read([{ buffer: Buffer.from('ISO-10303-21;'), originalname: 'a.step' }]);
    expect(refused.notRead[0]).toBe(
      'the STEP files could not be measured (the CAD engine refused the request: its access key is not set up)',
    );
  });

  it('names what it did not read and caps the drawings shown', async () => {
    const files: Record<string, Buffer> = {};
    for (let i = 0; i < MAX_DRAWINGS_SHOWN + 2; i++) files[`d${i}.png`] = PNG;
    const reader = new PackReader(() => Promise.resolve(report()));
    const facts = await reader.read([
      { buffer: await pack(files), originalname: 'pack.zip' },
    ]);
    expect(facts.drawings.filter((d) => d.type === 'image')).toHaveLength(
      MAX_DRAWINGS_SHOWN,
    );
    expect(facts.notRead[0]).toContain(
      `2 drawings past the first ${MAX_DRAWINGS_SHOWN} were not shown`,
    );
  });

  it('where files are not sent, the drawings of a pack are named and none is shown; its STEP parts are still measured', async () => {
    const measured: string[][] = [];
    const reader = new PackReader((steps) => {
      measured.push(steps.map((s) => s.path));
      return Promise.resolve(report());
    });
    const zip = await pack({
      'flange.step': 'ISO-10303-21;',
      'flange.png': PNG,
      'cover.png': PNG,
    });

    const facts = await reader.read([{ buffer: zip, originalname: 'pack.zip' }], false);

    expect(facts.drawings).toEqual([]);
    expect(facts.notRead.filter((line) => line.includes(NOT_SHOWN))).toHaveLength(2);
    expect(
      facts.notRead.some((line) =>
        line.endsWith(
          'flange.png (not shown: this server does not send drawings or pictures to the AI service)',
        ),
      ),
    ).toBe(true);
    expect(measured).toHaveLength(1);
    expect(facts.card).toMatch(/flange \(.*flange\.step\) qty 2/);
    expect(facts.card).toContain('1 STEP or Parasolid, 2 drawing');
  });

  it('where files are not sent, a drawing attached alone is not shown, and the model is told one was attached', async () => {
    const shown = await shownToModel(
      [{ buffer: PNG, originalname: 'bracket.png' }],
      undefined,
      false,
    );
    expect(shown.blocks).toEqual([]);
    expect(shown.card).toBe(
      `Attached: 1 file (a drawing or picture).\nNot read: bracket.png (${NOT_SHOWN})`,
    );
    expect(shown.notRead).toEqual([`bracket.png (${NOT_SHOWN})`]);
  });

  it('where files are sent, a drawing attached alone is shown as it is', async () => {
    const shown = await shownToModel([{ buffer: PNG, originalname: 'bracket.png' }]);
    expect(shown.blocks.map((b) => b.type)).toEqual(['image']);
    expect(shown.notRead).toEqual([]);
  });

  it('reports a zip it cannot open instead of failing the question', async () => {
    const facts = await new PackReader().read([
      { buffer: Buffer.from('not a zip'), originalname: 'bad.zip' },
    ]);
    expect(facts.card).toContain('bad.zip could not be opened');
    expect(facts.notRead).toHaveLength(1);
  });
});

describe('the Ask prompt', () => {
  const { INTAKE_ANSWER_SYSTEM } = jest.requireActual(
    '../../../modules/drawing-readings/intake-answer',
  );
  it('keeps the rules that matter: spoken and short, DFM, no cost, Parasolid, no markdown', () => {
    expect(INTAKE_ANSWER_SYSTEM).toContain('EMITHRAN AI');
    expect(INTAKE_ANSWER_SYSTEM).toContain('under 120 words');
    expect(INTAKE_ANSWER_SYSTEM).toContain('Design for manufacturing');
    expect(INTAKE_ANSWER_SYSTEM).toContain('Never invent a defect');
    expect(INTAKE_ANSWER_SYSTEM).toContain('Build or Plan');
    expect(INTAKE_ANSWER_SYSTEM).toContain(
      'Parasolid file (.x_t or .x_b) is converted to STEP',
    );
    expect(INTAKE_ANSWER_SYSTEM).toContain('No Markdown');
    expect(INTAKE_ANSWER_SYSTEM).toContain('Tooling and fixtures');
    expect(INTAKE_ANSWER_SYSTEM).toContain('that a page you searched states');
    expect(INTAKE_ANSWER_SYSTEM).toContain('search_web');
  });
});

describe('attachedFiles', () => {
  it('takes a list of files and leaves out anything that is not one', () => {
    const file = { buffer: Buffer.from('x'), originalname: 'a.step' };
    expect(
      attachedFiles([
        file,
        { originalname: 'b.step' },
        { buffer: 'text', originalname: 'c.step' },
        { buffer: Buffer.from('y'), originalname: 7 },
        null,
        'x',
      ]),
    ).toEqual([file]);
  });

  it('is empty for a request whose files are not a list (a string, an object, nothing)', () => {
    expect(attachedFiles(undefined)).toEqual([]);
    expect(attachedFiles('a.zip')).toEqual([]);
    expect(
      attachedFiles({
        length: 1,
        0: { buffer: Buffer.from('x'), originalname: 'a.zip' },
      }),
    ).toEqual([]);
  });
});
