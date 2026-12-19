import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';

import type { PackAiStep, PackRow } from '@/lib/api/drawing-packs';
import {
  aiSpendTotals,
  operationRows,
  PACK_COLUMNS,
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
  overheads: 15.2,
  partCost: 135.2,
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
    expect(value('partCost')).toBe(135.2);
    expect(new Set(PACK_COLUMNS.map((c) => c.group))).toEqual(
      new Set(['Part', 'Nesting', 'Cutting', 'Blank', 'Cost']),
    );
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
      'Total part cost (INR)',
    );
  });
});
