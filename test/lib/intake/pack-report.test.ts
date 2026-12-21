import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';

import type { PackAiStep, PackRow } from '@/lib/api/drawing-packs';
import {
  aiSpendTotals,
  operationRows,
  PACK_COLUMNS,
  partsReportZip,
  quoteRatesSaid,
  stepName,
  summaryWorkbook,
} from '@/lib/intake/pack-report';

const row = {
  itemId: 'i1',
  partNumber: 'P-1',
  name: 'Bracket',
  drawing: 'p1.pdf',
  costed: true,
  notes: ['Measured from the flat pattern drawn on sheet 2.'],
  materialStated: 'ALU 5 mm',
  materialGrade: 'Aluminum 5052',
  thicknessMm: 5,
  blankSource: 'drawing_flat_view',
  blankLengthMm: 300,
  blankWidthMm: 200,
  sheetLengthMm: 2500,
  sheetWidthMm: 1250,
  partsPerSheet: 40,
  utilisationPct: 80.04,
  scrapRecoveryPct: 90,
  cutLengthMm: 1100.04,
  pierces: 3,
  bends: 2,
  cycleSec: 120,
  materialCost: 100,
  processCost: 20,
  partCost: 120,
  quote: {
    factory: 'India',
    ratesFrom: 'organization',
    lines: [
      { key: 'materialOverhead', label: 'Material overhead', pct: 2, amount: 2 },
      { key: 'processOverhead', label: 'Process overhead', pct: 3, amount: 0.6 },
      { key: 'rejection', label: 'Rejection', pct: 2, amount: 2.4 },
      { key: 'sga', label: 'SG&A', pct: 10, amount: 12 },
      { key: 'profit', label: 'Profit', pct: 10, amount: 12 },
      { key: 'packing', label: 'Packing', pct: 3, amount: 3.6 },
    ],
    additions: 32.6,
    total: 152.6,
  },
  currency: 'INR',
  currencySymbol: '₹',
  operations: [
    {
      process: 'Laser Cutting',
      machine: 'Laser',
      cycleSec: 90,
      setupMin: 10,
      machineCost: 15,
      labourCost: 5,
      setupCost: 1,
      otherCost: 1,
      totalCost: 22,
    },
  ],
} as unknown as PackRow;

const steps: PackAiStep[] = [
  {
    useCase: 'drawing_sheets',
    runKind: 'test',
    model: 'm',
    calls: 3,
    inputTokens: 1000,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 200,
    webSearches: 0,
    costUsd: 0.5,
  },
  {
    useCase: 'drawing_sheet_metal',
    runKind: 'production',
    model: 'm',
    calls: 1,
    inputTokens: 400,
    cacheReadTokens: 100,
    cacheWriteTokens: 0,
    outputTokens: 50,
    webSearches: 0,
    costUsd: 0.04,
  },
];

describe('the pack columns', () => {
  it("lay a row out as the should-cost report's columns", () => {
    const value = (key: string) => PACK_COLUMNS.find((c) => c.key === key)?.value(row);
    expect(value('sheet')).toBe('1250 × 2500');
    expect(value('blank')).toBe('300 × 200');
    expect(value('blankFrom')).toBe('Flat pattern on the drawing');
    expect(value('utilisation')).toBe(80);
    expect(value('cutLength')).toBe(1100);
    expect(value('partCost')).toBe(120);
    expect(value('profit')).toBe(12);
    expect(value('exWorks')).toBe(152.6);
    expect(new Set(PACK_COLUMNS.map((c) => c.group))).toEqual(
      new Set(['Part', 'Nesting', 'Cutting', 'Blank', 'Cost', 'Ex-works']),
    );
  });

  it('leave the ex-works cells empty for a part with no factory rates', () => {
    const value = (key: string) =>
      PACK_COLUMNS.find((c) => c.key === key)?.value({ ...row, quote: null });
    expect(value('partCost')).toBe(120);
    expect(value('profit')).toBeNull();
    expect(value('exWorks')).toBeNull();
  });

  it('say which rates priced the pack and where they are changed', () => {
    expect(quoteRatesSaid([row])).toEqual([
      "Ex-works price at India (your organization's own rates, changed with Edit rates on a part's Cost panel): part cost + material overhead 2 % of material cost, process overhead 3 % of process cost, rejection 2 % of part cost, SG&A 10 % of part cost, profit 10 % of part cost, packing 3 % of part cost.",
    ]);
    expect(quoteRatesSaid([{ ...row, quote: null }])).toEqual([
      'No ex-works rates were found for the factory, so no ex-works price is given.',
    ]);
  });

  it("list each part's operations", () => {
    expect(operationRows([row])).toEqual([
      ['P-1', 'Laser Cutting', 'Laser', 90, 10, 15, 5, 1, 1, 22],
    ]);
  });
});

describe('AI spend', () => {
  it('keeps test runs apart from production', () => {
    expect(aiSpendTotals(steps)).toEqual([
      { runKind: 'production', calls: 1, tokens: 550, costUsd: 0.04 },
      { runKind: 'test', calls: 3, tokens: 1200, costUsd: 0.5 },
    ]);
    expect(stepName('drawing_sheet_metal')).toBe('Reading the stock, bends and inserts');
    expect(stepName('something_new')).toBe('something_new');
  });
});

describe('summaryWorkbook', () => {
  it('writes the parts, operations, notes, AI spend and about sheets', async () => {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await summaryWorkbook([row], steps, ['About this pack']));
    expect(book.worksheets.map((s) => s.name)).toEqual([
      'Parts',
      'Operations',
      'Notes',
      'AI spend',
      'About',
    ]);
    const parts = book.getWorksheet('Parts');
    if (!parts) throw new Error('the workbook has a Parts sheet');
    expect(parts.getRow(2).getCell(1).value).toBe('Part number');
    expect(parts.getRow(3).getCell(1).value).toBe('P-1');
    expect(parts.getRow(2).getCell(PACK_COLUMNS.length).value).toBe(
      'Ex-works price (INR)',
    );
    expect(parts.getRow(5).getCell(PACK_COLUMNS.length).value).toBe(152.6);
  });
});

describe('the costing report of the parts in a chat', () => {
  it("zips the summary and each part's drawing, cost report and flat pattern, at the part's own factory", async () => {
    const second = {
      ...row,
      itemId: 'i2',
      partNumber: 'P-2',
      drawing: null,
      hasDxf: false,
    };
    const asked: (string | undefined)[] = [];
    const seen: [number, number][] = [];
    const blob = await partsReportZip(
      [
        { itemId: 'i1', name: 'Bracket' },
        { itemId: 'i2', name: 'Plate' },
      ],
      {
        row: (itemId) =>
          Promise.resolve(itemId === 'i1' ? { ...row, hasDxf: true } : second),
        aiSpend: () => Promise.resolve(steps),
        drawing: (itemId) =>
          Promise.resolve(itemId === 'i1' ? new Blob(['%PDF-1.7']) : null),
        costReport: (_itemId, location) => {
          asked.push(location);
          return Promise.resolve(new Blob(['xlsx']));
        },
        dxf: () => Promise.resolve(new Blob(['0\nSECTION'])),
      },
      (done, of) => {
        seen.push([done, of]);
      },
    );
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const names = Object.keys(zip.files).sort();
    expect(names).toContain('summary.xlsx');
    expect(names).toContain('001 P-1/p1.pdf');
    expect(names).toContain('001 P-1/cost-report.xlsx');
    expect(names).toContain('001 P-1/flat-pattern.dxf');
    expect(names).toContain('002 P-2/cost-report.xlsx');
    expect(names.some((n) => n.startsWith('002 P-2/') && n.endsWith('.pdf'))).toBe(false);
    expect(asked).toEqual(['India', 'India']);
    expect(seen.at(-1)).toEqual([4, 4]);
  });

  it('still makes the report when a drawing or the AI spend cannot be read', async () => {
    const blob = await partsReportZip([{ itemId: 'i1', name: 'Bracket' }], {
      row: () => Promise.resolve(row),
      aiSpend: () => Promise.reject(new Error('down')),
      drawing: () => Promise.reject(new Error('gone')),
      costReport: () => Promise.resolve(new Blob(['xlsx'])),
      dxf: () => Promise.resolve(new Blob([''])),
    });
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    expect(Object.keys(zip.files)).toContain('summary.xlsx');
  });
});
