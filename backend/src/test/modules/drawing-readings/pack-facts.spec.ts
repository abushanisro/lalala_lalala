import JSZip from 'jszip';

import { MAX_DRAWINGS_SHOWN, PackReader } from '../../../modules/drawing-readings/pack-facts';

import type { AssemblyReport } from '../../../modules/cad-uploads/assembly-report';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const report = (): AssemblyReport => ({
  schema_version: 1, units: 'mm', status: 'complete', inputs: [], assembly: [], problems: [],
  parts: [{ id: 'p1', name: 'Flange', file: 'pack/flange.step', quantity_total: 2, volume_mm3: 12345.6, surface_area_mm2: 987.6, bounding_box: { length: 100, width: 50, height: 10, diagonal: 112 } }],
});

async function pack(files: Record<string, Buffer | string>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, data] of Object.entries(files)) zip.file(name, data);
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('PackReader', () => {
  it('tells a Parasolid file to be exported as STEP', async () => {
    const facts = await new PackReader(() => Promise.resolve(report())).read([{ buffer: Buffer.from('x'), originalname: 'body.x_t' }]);
    expect(facts.notRead).toEqual(['body.x_t (Parasolid: export it as STEP)']);
  });

  it('lists a zip, measures its STEP files and shows its drawings', async () => {
    const measured: string[][] = [];
    const reader = new PackReader(async (steps) => { measured.push(steps.map(s => s.path)); return report(); });
    const zip = await pack({ 'flange.step': 'ISO-10303-21;', 'flange.png': PNG, 'notes.txt': 'hello' });

    const facts = await reader.read([{ buffer: zip, originalname: 'pack.zip' }]);

    expect(measured).toHaveLength(1);
    expect(measured[0]![0]).toMatch(/flange\.step$/);
    expect(facts.card).toContain('1 STEP, 1 drawing');
    expect(facts.card).toMatch(/Flange .* qty 2, box 100\.0 x 50\.0 x 10\.0, volume 12346/);
    expect(facts.drawings.map(d => d.type)).toEqual(['text', 'image']);
  });

  it('says so, and goes on, when the engine cannot measure', async () => {
    const reader = new PackReader(() => Promise.reject(new Error('engine down')));
    const facts = await reader.read([{ buffer: Buffer.from('ISO-10303-21;'), originalname: 'a.step' }]);
    expect(facts.card).toContain('could not be measured (engine down)');
    expect(facts.card).toContain('a.step');
    expect(facts.notRead).toEqual(['the STEP files could not be measured (engine down)']);
  });

  it('names what it did not read and caps the drawings shown', async () => {
    const files: Record<string, Buffer> = {};
    for (let i = 0; i < MAX_DRAWINGS_SHOWN + 2; i++) files[`d${i}.png`] = PNG;
    const reader = new PackReader(() => Promise.resolve(report()));
    const facts = await reader.read([{ buffer: await pack(files), originalname: 'pack.zip' }]);
    expect(facts.drawings.filter(d => d.type === 'image')).toHaveLength(MAX_DRAWINGS_SHOWN);
    expect(facts.notRead[0]).toContain(`2 drawings past the first ${MAX_DRAWINGS_SHOWN} were not shown`);
  });

  it('reports a zip it cannot open instead of failing the question', async () => {
    const facts = await new PackReader().read([{ buffer: Buffer.from('not a zip'), originalname: 'bad.zip' }]);
    expect(facts.card).toContain('bad.zip could not be opened');
    expect(facts.notRead).toHaveLength(1);
  });
});

describe('the Ask prompt', () => {
  const { INTAKE_ANSWER_SYSTEM } = jest.requireActual('../../../modules/drawing-readings/intake-answer');
  it('keeps the rules that matter: spoken and short, DFM, no cost, Parasolid, no markdown', () => {
    expect(INTAKE_ANSWER_SYSTEM).toContain('EMITHRAN AI');
    expect(INTAKE_ANSWER_SYSTEM).toContain('under 120 words');
    expect(INTAKE_ANSWER_SYSTEM).toContain('Design for manufacturing');
    expect(INTAKE_ANSWER_SYSTEM).toContain('Never invent a defect');
    expect(INTAKE_ANSWER_SYSTEM).toContain('Build or Plan');
    expect(INTAKE_ANSWER_SYSTEM).toContain('Parasolid');
    expect(INTAKE_ANSWER_SYSTEM).toContain('No Markdown');
    expect(INTAKE_ANSWER_SYSTEM).toContain('Tooling and fixtures');
    expect(INTAKE_ANSWER_SYSTEM).toContain('that a page you searched states');
    expect(INTAKE_ANSWER_SYSTEM).toContain('search_web');
  });
});
