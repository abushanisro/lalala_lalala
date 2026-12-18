const ExcelJS = require('exceljs');
const { mkdirSync, writeFileSync } = require('fs');
const { join } = require('path');

const MEMORY = join(__dirname, '../../memory');
const WORKBOOK = join(MEMORY, 'Machining - Calculator Database (1).xlsx');
const OUT = join(MEMORY, 'machining/workbook');

const text = (v) => {
  if (v == null) return '';
  if (typeof v === 'object' && v.richText) return v.richText.map((t) => t.text).join('');
  if (typeof v === 'object' && 'result' in v) return String(v.result ?? '');
  return String(v);
};
const cellText = (ws, address) =>
  text(ws.getCell(address).value).replace(/\s+/g, ' ').trim();
function range(raw) {
  const s = String(raw).replace(/,/g, '.').replace(/\s+/g, ' ').trim();
  const over = /^over\s+([\d.]+)$/i.exec(s);
  if (over) return [Number(over[1]), null];
  const parts = s
    .split(/\s*[–-]+\s*/)
    .filter(Boolean)
    .map((p) => Number(p.replace(/\s/g, '')));
  if (parts.length === 1 && Number.isFinite(parts[0])) return [parts[0], parts[0]];
  if (parts.length !== 2 || !parts.every(Number.isFinite))
    throw new Error(`not a range: "${raw}"`);
  return parts;
}
const num = (raw) => {
  const n = Number(String(raw).trim());
  if (String(raw).trim() === '' || !Number.isFinite(n))
    throw new Error(`not a number: "${raw}"`);
  return n;
};
const csvCell = (v) =>
  v == null
    ? ''
    : /[",\n]/.test(String(v))
      ? `"${String(v).replace(/"/g, '""')}"`
      : String(v);
function writeTable(name, columns, rows) {
  const lines = [
    columns.join(','),
    ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(',')),
  ];
  writeFileSync(join(OUT, `${name}.csv`), lines.join('\n') + '\n');
  console.log(`${name}.csv: ${rows.length} rows`);
}
const col = (letter, offset) => String.fromCharCode(letter.charCodeAt(0) + offset);

(async () => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(WORKBOOK);
  const sheet = (name) => {
    const ws = wb.worksheets.find((w) => w.name.trim() === name);
    if (!ws) throw new Error(`no sheet "${name}"`);
    return ws;
  };
  mkdirSync(OUT, { recursive: true });

  {
    const ws = sheet('Turning');
    const bands = [0, 1, 2, 3].map((i) => ({
      depth: range(cellText(ws, `${col('C', i)}32`)),
      feed: range(cellText(ws, `${col('C', i)}36`)),
    }));
    const rows = [];
    for (let r = 38; r <= 59; r++) {
      const group = cellText(ws, `A${r}`);
      const tool = cellText(ws, `B${r}`);
      bands.forEach((b, i) => {
        const [vMin, vMax] = range(cellText(ws, `${col('C', i)}${r}`));
        rows.push({
          WorkGroup: group,
          ToolMaterial: tool,
          DepthMinMm: b.depth[0],
          DepthMaxMm: b.depth[1],
          FeedMinMmPerRev: b.feed[0],
          FeedMaxMmPerRev: b.feed[1],
          SpeedMinMPerMin: vMin,
          SpeedMaxMPerMin: vMax,
        });
      });
    }
    writeTable(
      'tblTurningConditions',
      [
        'WorkGroup',
        'ToolMaterial',
        'DepthMinMm',
        'DepthMaxMm',
        'FeedMinMmPerRev',
        'FeedMaxMmPerRev',
        'SpeedMinMPerMin',
        'SpeedMaxMPerMin',
      ],
      rows,
    );
  }

  {
    const ws = sheet('Reaming');
    const bands = [...Array(9).keys()].map((i) => range(cellText(ws, `${col('M', i)}5`)));
    const rows = [];
    for (let r = 8; r <= 61; r++) {
      const material = cellText(ws, `J${r}`);
      const operation = cellText(ws, `K${r}`);
      const [vMin, vMax] = range(cellText(ws, `L${r}`));
      bands.forEach(([dMin, dMax], i) =>
        rows.push({
          WorkMaterial: material,
          Operation: operation,
          SpeedMinMPerMin: vMin,
          SpeedMaxMPerMin: vMax,
          DiameterMinMm: dMin,
          DiameterMaxMm: dMax,
          FeedMmPerRev: num(cellText(ws, `${col('M', i)}${r}`)),
        }),
      );
    }
    writeTable(
      'tblDrillReamData',
      [
        'WorkMaterial',
        'Operation',
        'SpeedMinMPerMin',
        'SpeedMaxMPerMin',
        'DiameterMinMm',
        'DiameterMaxMm',
        'FeedMmPerRev',
      ],
      rows,
    );
  }

  {
    const ws = sheet('Tapping');
    const ops = { B: 'Drilling', C: 'Reaming', D: 'Tapping' };
    const rows = [];
    for (let r = 37; r <= 58; r += 2) {
      const group = cellText(ws, `A${r}`);
      for (const [c, op] of Object.entries(ops)) {
        const [vMin, vMax] = range(cellText(ws, `${c}${r}`));
        rows.push({
          WorkGroup: group,
          Operation: op,
          SpeedMinMPerMin: vMin,
          SpeedMaxMPerMin: vMax,
        });
      }
    }
    writeTable(
      'tblHssHoleSpeeds',
      ['WorkGroup', 'Operation', 'SpeedMinMPerMin', 'SpeedMaxMPerMin'],
      rows,
    );
  }

  {
    const ws = sheet('Boring');
    const rows = [];
    for (let r = 26; r <= 49; r += 2) {
      const [dMin, dMax] = range(cellText(ws, `K${r}`));
      const [fMin, fMax] = range(cellText(ws, `L${r}`));
      rows.push({
        DiameterMinMm: dMin,
        DiameterMaxMm: dMax,
        FeedMinMmPerRev: fMin,
        FeedMaxMmPerRev: fMax,
      });
    }
    writeTable(
      'tblBoringFeed',
      ['DiameterMinMm', 'DiameterMaxMm', 'FeedMinMmPerRev', 'FeedMaxMmPerRev'],
      rows,
    );
  }

  {
    const ws = sheet('End Milling and Sawing');
    const rows = [];
    for (let r = 8; r <= 61; r += 2) {
      const [vMin, vMax] = range(cellText(ws, `P${r}`));
      const [fMin, fMax] = range(cellText(ws, `Q${r}`));
      rows.push({
        WorkMaterial: cellText(ws, `O${r}`),
        SpeedMinMPerMin: vMin,
        SpeedMaxMPerMin: vMax,
        FeedPerToothMinMm: fMin,
        FeedPerToothMaxMm: fMax,
      });
    }
    writeTable(
      'tblMillingConditions',
      [
        'WorkMaterial',
        'SpeedMinMPerMin',
        'SpeedMaxMPerMin',
        'FeedPerToothMinMm',
        'FeedPerToothMaxMm',
      ],
      rows,
    );
  }

  {
    const ws = sheet('Laser Cutting');
    const rows = [];
    for (let r = 2; r <= 32; r++) {
      rows.push({
        Machine: cellText(ws, `I${r}`),
        ThicknessMm: num(cellText(ws, `J${r}`)),
        FeedMmPerMin: num(cellText(ws, `K${r}`)),
        KerfMm: num(cellText(ws, `L${r}`)),
      });
    }
    writeTable(
      'tblThermalCutFeed',
      ['Machine', 'ThicknessMm', 'FeedMmPerMin', 'KerfMm'],
      rows,
    );
    const saw = /^([\d.]+)\s*Sq\.?\s*mm\s*\/\s*min$/i.exec(cellText(ws, 'K33'));
    if (cellText(ws, 'I33') !== 'Saw Band' || !saw)
      throw new Error(
        `Laser Cutting row 33 is not the band saw rate: "${cellText(ws, 'I33')}" "${cellText(ws, 'K33')}"`,
      );
    writeTable(
      'tblSawCutRate',
      ['Machine', 'AreaRateMm2PerMin'],
      [{ Machine: 'Saw Band', AreaRateMm2PerMin: Number(saw[1]) }],
    );
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
