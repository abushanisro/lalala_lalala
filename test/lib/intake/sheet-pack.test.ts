import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';

import type { PackRow } from '@/lib/api/drawing-packs';
import type { DrawingReading } from '@/lib/api/drawing-readings';
import type { IntakePlan } from '@/lib/intake/plan';
import {
  drawingsOf,
  keptPackFrom,
  MACHINED,
  processOf,
  runSheetPack,
  SHEET_METAL,
  type PackDeps,
  type PackPart,
} from '@/lib/intake/sheet-pack';

const reading = (over: Partial<DrawingReading> = {}): DrawingReading => ({
  isDrawing: true,
  partName: 'Bracket',
  partNumber: 'P-1',
  revision: null,
  material: 'ALU SHEET 5 MM',
  units: 'mm',
  quantity: null,
  process: { family: 'sheet_metal', reason: 'bent sheet' },
  shape: { kind: 'sheet', lengthMm: 200, widthMm: 50, thicknessMm: 5 },
  holes: [],
  tightestToleranceMm: null,
  surfaceFinishRaUm: null,
  weightG: 135,
  notes: [],
  unsure: [],
  ...over,
});

const pdf = (name: string) => new File(['%PDF-1.7'], name, { type: 'application/pdf' });

function deps(over: Partial<PackDeps> = {}) {
  const plans: IntakePlan[] = [];
  const grades: string[] = [];
  const d: PackDeps = {
    read: (file) =>
      Promise.resolve(reading({ partNumber: file.name.replace('.pdf', '') })),
    grade: (stated) => {
      grades.push(stated);
      return Promise.resolve({ grade: 'Aluminum 5052', why: 'stated' });
    },
    begin: () => Promise.resolve({ projectId: 'proj', bomId: 'bom' }),
    run: (plan) => {
      plans.push(plan);
      return Promise.resolve({
        projectId: 'proj',
        bomId: 'bom',
        cadImported: 0,
        parts: [
          {
            file: plan.parts[0]?.file ?? '',
            itemId: `item-${plans.length}`,
            costed: true,
            detail: 'Costed',
          },
        ],
      });
    },
    row: (itemId) => Promise.resolve({ itemId, partCost: 10 } as PackRow),
    ...over,
  };
  return { d, plans, grades };
}

describe('drawingsOf', () => {
  it('takes PDFs as they are and the PDFs inside a zip, leaving out other files and Mac folders', async () => {
    const zip = new JSZip();
    zip.file('pack/a.pdf', '%PDF-1.7');
    zip.file('pack/notes.txt', 'x');
    zip.file('__MACOSX/pack/._a.pdf', 'x');
    zip.file('pack/sub/a.pdf', '%PDF-1.7');
    const file = new File([await zip.generateAsync({ type: 'arraybuffer' })], 'pack.zip');
    const found = await drawingsOf([pdf('b.pdf'), file, new File(['x'], 'c.step')]);
    expect(found.map((f) => f.name)).toEqual(['b.pdf', 'a.pdf', 'a (2).pdf']);
  });
});

describe('processOf', () => {
  it('costs a drawing as sheet metal unless it reads as machined', () => {
    expect(processOf(reading())).toBe(SHEET_METAL);
    expect(processOf(reading({ process: null }))).toBe(SHEET_METAL);
    expect(processOf(reading({ process: { family: 'machining', reason: '' } }))).toBe(
      MACHINED,
    );
  });
});

describe('runSheetPack', () => {
  const settings = {
    name: 'Pack',
    location: 'India',
    batchSize: 100,
    annualVolume: 1200,
    test: true,
  };

  it('costs every drawing as its own part in one BOM, asks the grade once per stated material, and keeps each row', async () => {
    const { d, plans, grades } = deps();
    const seen: PackPart[] = [];
    let made = null as unknown;
    const parts = await runSheetPack(
      [pdf('p1.pdf'), pdf('p2.pdf'), pdf('p3.pdf')],
      settings,
      d,
      (p) => seen.push(p),
      (m) => (made = m),
    );
    expect(made).toEqual({ projectId: 'proj', bomId: 'bom' });
    expect(plans).toHaveLength(3);
    expect(
      plans.every(
        (p) =>
          p.parts.length === 1 &&
          p.parts[0]?.processGroup === SHEET_METAL &&
          p.parts[0].grade === 'Aluminum 5052',
      ),
    ).toBe(true);
    expect(plans[0]).toMatchObject({
      location: 'India',
      batchSize: 100,
      annualVolume: 1200,
    });
    expect(grades).toEqual(['ALU SHEET 5 MM']);
    expect(parts.map((p) => [p.state, p.row?.partCost])).toEqual([
      ['costed', 10],
      ['costed', 10],
      ['costed', 10],
    ]);
    expect(seen.some((p) => p.state === 'reading')).toBe(true);
  });

  it('keeps going when one drawing fails, and says why', async () => {
    const { d } = deps({
      read: (file) =>
        file.name === 'bad.pdf'
          ? Promise.reject(new Error('The AI service declined to read this file.'))
          : Promise.resolve(reading()),
    });
    const parts = await runSheetPack(
      [pdf('bad.pdf'), pdf('good.pdf')],
      settings,
      d,
      () => undefined,
      () => undefined,
    );
    expect(parts[0]).toMatchObject({
      state: 'failed',
      detail: 'The AI service declined to read this file.',
    });
    expect(parts[1]?.state).toBe('costed');
  });

  it('does not cost a file that is not a drawing', async () => {
    const { d, plans } = deps({
      read: () => Promise.resolve(reading({ isDrawing: false })),
    });
    const parts = await runSheetPack(
      [pdf('photo.pdf')],
      settings,
      d,
      () => undefined,
      () => undefined,
    );
    expect(parts[0]?.state).toBe('not_costed');
    expect(plans).toHaveLength(0);
  });
});

describe('a pack kept in the browser', () => {
  const project = '11111111-2222-4333-8444-555555555555';
  const bom = '66666666-7777-4888-9999-aaaaaaaaaaaa';
  const item = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
  const kept = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      made: { projectId: project, bomId: bom },
      settings: {
        name: 'Pack',
        location: 'India',
        batchSize: 100,
        annualVolume: 1200,
        test: true,
      },
      parts: [{ key: 'a', file: 'a.pdf', itemId: item, row: { itemId: item } }],
      ...over,
    });

  it('is read back when its ids are ids', () => {
    expect(keptPackFrom(kept())?.made).toEqual({ projectId: project, bomId: bom });
    expect(keptPackFrom(kept())?.parts).toHaveLength(1);
  });

  it('is dropped when an id is anything else, so nothing stored can reach a link', () => {
    expect(
      keptPackFrom(kept({ made: { projectId: 'javascript:alert(1)', bomId: bom } })),
    ).toBeNull();
    expect(
      keptPackFrom(kept({ made: { projectId: project, bomId: '../x' } })),
    ).toBeNull();
    expect(
      keptPackFrom(
        kept({ parts: [{ key: 'a', file: 'a.pdf', itemId: '<img src=x>', row: null }] }),
      ),
    ).toBeNull();
    expect(
      keptPackFrom(
        kept({
          parts: [{ key: 'a', file: 'a.pdf', itemId: null, row: { itemId: 'x' } }],
        }),
      ),
    ).toBeNull();
  });

  it('is nothing when the stored text is missing or not a pack', () => {
    expect(keptPackFrom(null)).toBeNull();
    expect(keptPackFrom('not json')).toBeNull();
    expect(keptPackFrom('[]')).toBeNull();
    expect(keptPackFrom(kept({ parts: 'x' }))).toBeNull();
  });
});
