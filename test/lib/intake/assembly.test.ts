import { describe, expect, it } from 'vitest';

import type { AssemblyReport, CadUploadDrawing } from '@/lib/api/cad-uploads';
import type { WrittenAssemblyPlan } from '@/lib/api/intake-plans';
import {
  assemblyContext,
  assemblyWords,
  drawingWords,
  drawingsByPart,
  MOST_PLANNED_PARTS,
  planForPart,
} from '@/lib/intake/assembly';

const report = (): AssemblyReport => ({
  status: 'complete',
  inputs: [{ file: 'liner.step', status: 'ok', inside: null }],
  problems: [],
  parts: [
    {
      id: '0:2',
      name: 'Sleeve',
      quantityTotal: 1,
      volumeMm3: 450_000,
      boundingBox: { length: 120, width: 180, height: 120 },
    },
    {
      id: '0:3',
      name: 'Flange',
      quantityTotal: 2,
      volumeMm3: 300_000,
      boundingBox: { length: 160, width: 160, height: 20 },
    },
  ],
  assembly: [
    {
      definition: '0:1',
      name: 'Liner',
      kind: 'assembly',
      quantity: 1,
      file: 'liner.step',
      children: [
        {
          definition: '0:2',
          name: 'Sleeve',
          kind: 'part',
          quantity: 1,
          file: 'liner.step',
          children: [],
        },
        {
          definition: '0:3',
          name: 'Flange',
          kind: 'part',
          quantity: 2,
          file: 'liner.step',
          children: [],
        },
      ],
    },
  ],
});

describe('a CAD file as the planner is told it', () => {
  it('lists each distinct part by its definition, the most used first, its size largest side first, and the assembly it sits in', () => {
    expect(assemblyContext('liner.zip', report())).toEqual({
      file: 'liner.zip',
      partsTotal: 2,
      parts: [
        {
          key: '0:3',
          name: 'Flange',
          quantity: 2,
          sizeMm: [160, 160, 20],
          volumeMm3: 300_000,
          within: 'Liner',
        },
        {
          key: '0:2',
          name: 'Sleeve',
          quantity: 1,
          sizeMm: [180, 120, 120],
          volumeMm3: 450_000,
          within: 'Liner',
        },
      ],
    });
  });

  it('caps the list and keeps the total, and leaves out a size or volume the engine could not measure', () => {
    const many: AssemblyReport = {
      ...report(),
      parts: Array.from({ length: 80 }, (_, n) => ({
        id: `0:${n}`,
        name: `P${n}`,
        quantityTotal: 1,
        boundingBox: null,
      })),
    };
    const context = assemblyContext('big.zip', many);
    expect(context.parts).toHaveLength(MOST_PLANNED_PARTS);
    expect(context.partsTotal).toBe(80);
    expect(context.parts[0]).toMatchObject({ sizeMm: null, volumeMm3: null, within: '' });
  });

  it('is said in a sentence: how many parts, the largest and the most used', () => {
    expect(assemblyWords(assemblyContext('liner.zip', report()))).toBe(
      'Read liner.zip: 2 distinct parts, with their true sizes from the CAD. The largest is Sleeve (180 × 120 × 120 mm). The most used is Flange, 2 per product.',
    );
  });
});

describe("what the pack's own drawings state, told with their parts", () => {
  const drawing = (over: Partial<CadUploadDrawing>): CadUploadDrawing => ({
    path: 'Pack/sleeve/SLEEVE rev B.pdf',
    sizeBytes: 1200,
    attached: true,
    pairedWith: 'Sleeve',
    pairedBy: 'name_words',
    bomItemId: null,
    reason: null,
    partKey: '0:2',
    states: {
      partName: 'SLEEVE',
      material: 'POLY CARBONATE (PC 2805)',
      finish: 'VDI 27',
      weightG: 39,
      process: 'plastic_molding: draft is noted',
      notes: ['12 inserts flush within 0.15'],
      unsure: [],
    },
    readError: null,
    ...over,
  });

  it('gives a part what its drawing states: its material, finish and weight as written, the process indicated and its notes', () => {
    const context = assemblyContext('liner.zip', report(), [drawing({})]);
    expect(context.parts.find((part) => part.key === '0:2')?.drawing).toEqual({
      file: 'SLEEVE rev B.pdf',
      material: 'POLY CARBONATE (PC 2805)',
      finish: 'VDI 27',
      weightG: 39,
      process: 'plastic_molding: draft is noted',
      notes: ['12 inserts flush within 0.15'],
    });
    expect(context.parts.find((part) => part.key === '0:3')).not.toHaveProperty(
      'drawing',
    );
    expect(assemblyContext('liner.zip', report(), [])).toEqual(
      assemblyContext('liner.zip', report()),
    );
  });

  it('tells nothing of a drawing that is not read, is of no part, or states nothing; and one drawing a part', () => {
    const by = drawingsByPart([
      drawing({ states: null }),
      drawing({ partKey: null }),
      drawing({
        path: 'Pack/a.pdf',
        partKey: '0:3',
        readError: 'The AI service declined to read this file.',
        states: null,
      }),
      drawing({ path: 'Pack/first.pdf', partKey: '0:9' }),
      drawing({ path: 'Pack/second.pdf', partKey: '0:9' }),
    ]);
    expect([...by.keys()]).toEqual(['0:9']);
    expect(by.get('0:9')?.file).toBe('first.pdf');
  });

  it('says what a drawing states in one sentence for the chat, and nothing when it states nothing to say', () => {
    const [sleeve] = assemblyContext('liner.zip', report(), [drawing({})]).parts.filter(
      (part) => part.key === '0:2',
    );
    expect(drawingWords(sleeve ?? { name: '', drawing: undefined })).toBe(
      'SLEEVE rev B.pdf states of Sleeve: material POLY CARBONATE (PC 2805), finish VDI 27, 39 g, and 1 note that bear on its cost.',
    );
    expect(drawingWords({ name: 'Flange' })).toBe('');
    expect(
      drawingWords({
        name: 'Lid',
        drawing: {
          file: 'lid.pdf',
          material: '',
          finish: '',
          weightG: 4.25,
          process: '',
          notes: [],
        },
      }),
    ).toBe('lid.pdf states of Lid: 4.3 g.');
    expect(
      drawingWords({
        name: 'Lid',
        drawing: {
          file: 'lid.pdf',
          material: '',
          finish: '',
          weightG: null,
          process: 'sheet_metal',
          notes: [],
        },
      }),
    ).toBe('');
  });
});

describe("the plan's choice for a part", () => {
  const plan: WrittenAssemblyPlan = {
    name: 'Liner',
    location: 'India',
    annualVolume: 5000,
    productionLifeYears: 5,
    fallback: { processGroup: 'Machining', materialGrade: 'Aluminum, ANSI 6061' },
    parts: [
      {
        key: '0:2',
        processGroup: 'Sand Casting',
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
  it('is its own when the plan named it, else the fallback', () => {
    expect(planForPart(plan, '0:2')).toEqual({
      processGroup: 'Sand Casting',
      materialGrade: 'Generic Aluminum, AA 380',
      why: 'A thick sleeve is cast.',
    });
    expect(planForPart(plan, '0:3')).toEqual({
      processGroup: 'Machining',
      materialGrade: 'Aluminum, ANSI 6061',
      why: "As the plan's other parts.",
    });
    const named: typeof plan = {
      ...plan,
      fallback: { ...plan.fallback, process: 'Vacuum Casting' },
      parts: plan.parts.map((part, n) =>
        n === 0 ? { ...part, process: 'Green Sand' } : part,
      ),
    };
    expect(planForPart(named, plan.parts[0]!.key)).toMatchObject({
      process: 'Green Sand',
    });
    expect(planForPart(named, '9:9')).toMatchObject({
      process: 'Vacuum Casting',
      why: "As the plan's other parts.",
    });
    expect(planForPart(plan, plan.parts[0]!.key)).not.toHaveProperty('process');
  });
});
