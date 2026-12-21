import type { PackAiStep, PackQuoteLineKey, PackRow } from '@/lib/api/drawing-packs';

export type PackCell = string | number | null;

export interface PackColumn {
  key: string;
  group: string;
  header: string;
  value: (row: PackRow) => PackCell;
  money?: true;
}

const BLANK_FROM: Record<NonNullable<PackRow['blankSource']>, string> = {
  dxf: "The part's DXF",
  drawing_flat_view: 'Flat pattern on the drawing',
  drawing_view: 'View of the blank',
  drawing_bends: 'Developed from the bends (DIN 6935)',
  drawing_weight: 'Developed from the stated weight',
  drawing_size: 'Stated size (rectangle)',
};

const r1 = (v: number | null): number | null =>
  v == null ? null : Math.round(v * 10) / 10;
const r2 = (v: number | null): number | null =>
  v == null ? null : Math.round(v * 100) / 100;
const size = (a: number | null, b: number | null): string | null =>
  a != null && b != null ? `${String(r1(a))} × ${String(r1(b))}` : null;

const QUOTE_COLUMNS: readonly (readonly [PackQuoteLineKey, string])[] = [
  ['materialOverhead', 'Material overhead'],
  ['processOverhead', 'Process overhead'],
  ['rejection', 'Rejection'],
  ['sga', 'SG&A'],
  ['profit', 'Profit'],
  ['packing', 'Packing'],
];

const QUOTE_SAID: Record<PackQuoteLineKey, string> = {
  materialOverhead: 'material overhead {pct} % of material cost',
  processOverhead: 'process overhead {pct} % of process cost',
  rejection: 'rejection {pct} % of part cost',
  sga: 'SG&A {pct} % of part cost',
  profit: 'profit {pct} % of part cost',
  packing: 'packing {pct} % of part cost',
};

export function quoteRatesSaid(rows: readonly PackRow[]): string[] {
  const seen = new Map<string, string>();
  for (const { quote } of rows) {
    if (!quote) continue;
    const whose =
      quote.ratesFrom === 'organization'
        ? "your organization's own rates"
        : 'the default rates';
    const rates = quote.lines
      .map((l) => QUOTE_SAID[l.key].replace('{pct}', String(l.pct)))
      .join(', ');
    seen.set(
      `${quote.factory}|${rates}`,
      `Ex-works price at ${quote.factory} (${whose}, changed with Edit rates on a part's Cost panel): part cost + ${rates}.`,
    );
  }
  return seen.size > 0
    ? [...seen.values()]
    : ['No ex-works rates were found for the factory, so no ex-works price is given.'];
}

export const PACK_COLUMNS: readonly PackColumn[] = [
  { key: 'partNumber', group: 'Part', header: 'Part number', value: (r) => r.partNumber },
  { key: 'name', group: 'Part', header: 'Description', value: (r) => r.name },
  { key: 'drawing', group: 'Part', header: 'Drawing', value: (r) => r.drawing },
  {
    key: 'material',
    group: 'Part',
    header: 'Material (drawing)',
    value: (r) => r.materialStated,
  },
  {
    key: 'grade',
    group: 'Part',
    header: 'Material grade',
    value: (r) => r.materialGrade,
  },
  {
    key: 'thickness',
    group: 'Part',
    header: 'Thickness (mm)',
    value: (r) => r.thicknessMm,
  },
  {
    key: 'sheet',
    group: 'Nesting',
    header: 'Sheet size (mm)',
    value: (r) => size(r.sheetWidthMm, r.sheetLengthMm),
  },
  {
    key: 'kerf',
    group: 'Nesting',
    header: 'Kerf / part allowance (mm)',
    value: (r) => r.kerfMm,
  },
  {
    key: 'edge',
    group: 'Nesting',
    header: 'Edge allowance (mm)',
    value: (r) => r.edgeMarginMm,
  },
  {
    key: 'pps',
    group: 'Nesting',
    header: 'Parts / sheet',
    value: (r) => r.partsPerSheet,
  },
  {
    key: 'sheetWeight',
    group: 'Nesting',
    header: 'Sheet weight (g)',
    value: (r) => r1(r.sheetWeightG),
  },
  {
    key: 'utilisation',
    group: 'Nesting',
    header: 'Utilisation %',
    value: (r) => r1(r.utilisationPct),
  },
  {
    key: 'scrapRecovery',
    group: 'Nesting',
    header: 'Scrap recovery %',
    value: (r) => r.scrapRecoveryPct,
  },
  {
    key: 'cutter',
    group: 'Cutting',
    header: 'Cutting process',
    value: (r) => r.cuttingProcess,
  },
  {
    key: 'cutLength',
    group: 'Cutting',
    header: 'Cutting length (mm)',
    value: (r) => r1(r.cutLengthMm),
  },
  {
    key: 'pierces',
    group: 'Cutting',
    header: 'No. of piercings',
    value: (r) => r.pierces,
  },
  {
    key: 'cutTime',
    group: 'Cutting',
    header: 'Cutting time (min)',
    value: (r) => r2(r.cuttingMin),
  },
  {
    key: 'cycle',
    group: 'Cutting',
    header: 'Total cycle time (sec)',
    value: (r) => r1(r.cycleSec),
  },
  { key: 'bends', group: 'Cutting', header: 'No. of bends', value: (r) => r.bends },
  {
    key: 'blank',
    group: 'Blank',
    header: 'Blank L × W (mm)',
    value: (r) => size(r.blankLengthMm, r.blankWidthMm),
  },
  {
    key: 'blankFrom',
    group: 'Blank',
    header: 'Blank from',
    value: (r) => (r.blankSource ? BLANK_FROM[r.blankSource] : null),
  },
  {
    key: 'net',
    group: 'Blank',
    header: 'Net weight / pc (g)',
    value: (r) => r1(r.netWeightG),
  },
  {
    key: 'scrap',
    group: 'Blank',
    header: 'Scrap weight / pc (g)',
    value: (r) => r1(r.scrapWeightG),
  },
  {
    key: 'gross',
    group: 'Blank',
    header: 'Gross weight / pc (g)',
    value: (r) => r1(r.grossWeightG),
  },
  {
    key: 'grossCost',
    group: 'Cost',
    header: 'Gross material',
    value: (r) => r2(r.grossMaterialCost),
    money: true,
  },
  {
    key: 'scrapCost',
    group: 'Cost',
    header: 'Scrap recovery',
    value: (r) => r2(r.scrapRecoveryCost),
    money: true,
  },
  {
    key: 'materialCost',
    group: 'Cost',
    header: 'Material cost',
    value: (r) => r2(r.materialCost),
    money: true,
  },
  {
    key: 'machine',
    group: 'Cost',
    header: 'Machine',
    value: (r) => r2(r.machineCost),
    money: true,
  },
  {
    key: 'labour',
    group: 'Cost',
    header: 'Labour',
    value: (r) => r2(r.labourCost),
    money: true,
  },
  {
    key: 'process',
    group: 'Cost',
    header: 'Total process cost',
    value: (r) => r2(r.processCost),
    money: true,
  },
  {
    key: 'partCost',
    group: 'Cost',
    header: 'Part cost',
    value: (r) => r2(r.partCost),
    money: true,
  },
  ...QUOTE_COLUMNS.map(([key, header]): PackColumn => ({
    key,
    group: 'Ex-works',
    header,
    value: (r) => r2(r.quote?.lines.find((l) => l.key === key)?.amount ?? null),
    money: true,
  })),
  {
    key: 'exWorks',
    group: 'Ex-works',
    header: 'Ex-works price',
    value: (r) => r2(r.quote?.total ?? null),
    money: true,
  },
];

export const OPERATION_HEADERS = [
  'Part number',
  'Operation',
  'Machine',
  'Cycle (sec)',
  'Setup (min)',
  'Machine',
  'Labour',
  'Setup',
  'Inspection & yield',
  'Total',
] as const;

export function operationRows(rows: readonly PackRow[]): PackCell[][] {
  return rows.flatMap((r) =>
    r.operations.map((o) => [
      r.partNumber,
      o.process,
      o.machine,
      r1(o.cycleSec),
      r2(o.setupMin),
      r2(o.machineCost),
      r2(o.labourCost),
      r2(o.setupCost),
      r2(o.otherCost),
      r2(o.totalCost),
    ]),
  );
}

export interface AiSpendTotals {
  runKind: 'production' | 'test';
  calls: number;
  tokens: number;
  costUsd: number;
}

export const tokensOf = (s: PackAiStep): number =>
  s.inputTokens + s.cacheReadTokens + s.cacheWriteTokens + s.outputTokens;

export function aiSpendTotals(steps: readonly PackAiStep[]): AiSpendTotals[] {
  return (['production', 'test'] as const).map((runKind) => {
    const own = steps.filter((s) => s.runKind === runKind);
    return {
      runKind,
      calls: own.reduce((n, s) => n + s.calls, 0),
      tokens: own.reduce((n, s) => n + tokensOf(s), 0),
      costUsd: Math.round(own.reduce((n, s) => n + s.costUsd, 0) * 10_000) / 10_000,
    };
  });
}

export const STEP_NAMES: Readonly<Record<string, string>> = {
  drawing_extraction: 'Reading a one-sheet drawing',
  drawing_sheets: 'Reading a drawing sheet by sheet',
  drawing_sheet_metal: 'Reading the stock, bends and inserts',
  drawing_pick: 'Choosing the material grade',
  drawing_processes: 'Suggesting processes',
};

export const stepName = (useCase: string): string => STEP_NAMES[useCase] ?? useCase;

export interface PackFile {
  part: PackRow;
  drawing: File | null;
}

export interface PackDownloads {
  costReport(itemId: string): Promise<Blob>;
  dxf(itemId: string): Promise<Blob>;
}

const safe = (text: string): string =>
  text
    .replace(/[\\/:*?"<>|]+/g, '_')
    .trim()
    .slice(0, 80) || 'part';

export async function summaryWorkbook(
  rows: readonly PackRow[],
  steps: readonly PackAiStep[],
  about: readonly string[],
): Promise<ArrayBuffer> {
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  const parts = book.addWorksheet('Parts');
  parts.addRow(PACK_COLUMNS.map((c) => c.group));
  parts.addRow(
    PACK_COLUMNS.map((c) =>
      c.money ? `${c.header} (${rows[0]?.currency ?? ''})` : c.header,
    ),
  );
  for (const row of rows) parts.addRow(PACK_COLUMNS.map((c) => c.value(row)));
  parts.addRow([]);
  const totals: PackCell[] = PACK_COLUMNS.map(() => null);
  totals[0] = 'Total of the costed parts';
  const sumOf = (key: string, of: (r: PackRow) => number | null) => {
    totals[PACK_COLUMNS.findIndex((c) => c.key === key)] =
      Math.round(rows.reduce((n, r) => n + (of(r) ?? 0), 0) * 100) / 100;
  };
  sumOf('partCost', (r) => r.partCost);
  sumOf('exWorks', (r) => r.quote?.total ?? null);
  parts.addRow(totals);
  parts.getRow(1).font = { bold: true };
  parts.getRow(2).font = { bold: true };
  parts.views = [{ state: 'frozen', xSplit: 2, ySplit: 2 }];
  const ops = book.addWorksheet('Operations');
  ops.addRow([...OPERATION_HEADERS]);
  for (const line of operationRows(rows)) ops.addRow(line);
  ops.getRow(1).font = { bold: true };
  const notes = book.addWorksheet('Notes');
  notes.addRow(['Part number', 'Note']);
  for (const row of rows)
    for (const note of row.notes) notes.addRow([row.partNumber, note]);
  notes.getRow(1).font = { bold: true };
  const ai = book.addWorksheet('AI spend');
  ai.addRow([
    'Run',
    'Step',
    'Model',
    'Calls',
    'Input tokens',
    'Cache read',
    'Cache write',
    'Output tokens',
    'Web searches',
    'USD',
  ]);
  for (const s of steps)
    ai.addRow([
      s.runKind,
      stepName(s.useCase),
      s.model,
      s.calls,
      s.inputTokens,
      s.cacheReadTokens,
      s.cacheWriteTokens,
      s.outputTokens,
      s.webSearches,
      s.costUsd,
    ]);
  ai.addRow([]);
  for (const t of aiSpendTotals(steps))
    ai.addRow([
      `${t.runKind} total`,
      '',
      '',
      t.calls,
      t.tokens,
      '',
      '',
      '',
      '',
      t.costUsd,
    ]);
  ai.getRow(1).font = { bold: true };
  const info = book.addWorksheet('About');
  for (const line of about) info.addRow([line]);
  return book.xlsx.writeBuffer();
}

export async function packZip(
  files: readonly PackFile[],
  steps: readonly PackAiStep[],
  about: readonly string[],
  downloads: PackDownloads,
  progress: (done: number, of: number) => void = () => undefined,
): Promise<Blob> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const rows = files.map((f) => f.part);
  zip.file('summary.xlsx', await summaryWorkbook(rows, steps, about));
  let done = 0;
  for (const [at, { part, drawing }] of files.entries()) {
    const folder = zip.folder(
      `${String(at + 1).padStart(3, '0')} ${safe(part.partNumber || part.name)}`,
    );
    if (folder) {
      if (drawing) folder.file(drawing.name, await drawing.arrayBuffer());
      if (part.costed)
        await downloads
          .costReport(part.itemId)
          .then((blob) => folder.file('cost-report.xlsx', blob))
          .catch(() =>
            folder.file(
              'cost-report-missing.txt',
              'The cost report could not be made for this part.',
            ),
          );
      if (part.hasDxf)
        await downloads
          .dxf(part.itemId)
          .then((blob) => folder.file('flat-pattern.dxf', blob))
          .catch(() => undefined);
    }
    progress(++done, files.length);
  }
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

export interface ReportPart {
  itemId: string;
  name: string;
}

export interface ReportDeps {
  row(itemId: string): Promise<PackRow>;
  aiSpend(): Promise<PackAiStep[]>;
  drawing(itemId: string): Promise<Blob | null>;
  costReport(itemId: string, location?: string): Promise<Blob>;
  dxf(itemId: string): Promise<Blob>;
}

const usd = (v: number): string => `$${v.toFixed(2)}`;

export async function partsReportZip(
  parts: readonly ReportPart[],
  deps: ReportDeps,
  progress: (done: number, of: number) => void = () => undefined,
): Promise<Blob> {
  const total = parts.length * 2;
  const rows: PackRow[] = [];
  for (const [at, part] of parts.entries()) {
    progress(at, total);
    rows.push(await deps.row(part.itemId));
  }
  const files: PackFile[] = [];
  for (const row of rows) {
    const blob = await deps.drawing(row.itemId).catch(() => null);
    files.push({
      part: row,
      drawing: blob
        ? new File([blob], row.drawing ?? `${safe(row.partNumber || row.name)}.pdf`)
        : null,
    });
  }
  const steps = await deps.aiSpend().catch((): PackAiStep[] => []);
  const costed = rows.filter((r) => r.costed).length;
  const about = [
    `Costing report of ${parts.length} ${parts.length === 1 ? 'part' : 'parts'}; ${costed} costed.`,
    'Columns follow the reference should-cost report for sheet metal (nesting, cutting, blank, material, process, part cost), then the ex-works price.',
    ...quoteRatesSaid(rows),
    ...aiSpendTotals(steps)
      .filter((t) => t.calls > 0)
      .map(
        (t) =>
          `AI ${t.runKind}: ${t.calls} calls, ${t.tokens.toLocaleString('en-US')} tokens, ${usd(t.costUsd)}.`,
      ),
  ];
  return packZip(
    files,
    steps,
    about,
    {
      costReport: (itemId) =>
        deps.costReport(itemId, rows.find((r) => r.itemId === itemId)?.quote?.factory),
      dxf: (itemId) => deps.dxf(itemId),
    },
    (done, of) => {
      progress(parts.length + Math.round((done / Math.max(of, 1)) * parts.length), total);
    },
  );
}
