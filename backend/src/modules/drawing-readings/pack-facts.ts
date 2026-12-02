import FormData from 'form-data';

import { drawingBlock } from './drawing-readings.service';
import { drawingFileKind } from './drawing-reading';
import { isZipName, type ArchiveLimits } from '../../common/archive/expand-archive';
import { DEFAULT_CAD_ENGINE_URL } from '../../common/engine-urls';
import { expandArchiveInWorker } from '../../common/heavy-work/heavy-work';
import { cadEngineHttp } from '../../common/resilience/engine-http';
import { RESOURCE_LIMITS } from '../../common/resource-limits';
import { MAX_CAD_FILE_BYTES } from '../../common/upload-limits';

import type { AssemblyReport } from '../cad-uploads/assembly-report';
import type Anthropic from '@anthropic-ai/sdk';

/** A file attached to a question. */
export interface AttachedFile { buffer: Buffer; originalname: string }

/** What a question is given about its attachments: a text card (what is in them) and the drawings themselves for the model to look at. */
export interface PackFacts {
  card: string;
  drawings: Anthropic.ContentBlockParam[];
  /** What could not be read or measured, one short line each, for the person to see beside the answer. */
  notRead: string[];
}

/** How many drawings the model is shown, and how many STEP files the engine measures, for one question. The rest are listed by name. */
export const MAX_DRAWINGS_SHOWN = 8;
export const MAX_STEP_MEASURED = 60;

const STEP = /\.(step|stp)$/i;
const PARASOLID = /\.x_[tb]$/i;
const READ_SUFFIXES = ['.step', '.stp', '.pdf', '.png', '.jpg', '.jpeg', '.webp', '.gif'];
const LIMITS: ArchiveLimits = { maxEntries: 10_000, maxEntryBytes: MAX_CAD_FILE_BYTES, maxTotalBytes: RESOURCE_LIMITS.archiveMaxExpandedBytes, readSuffixes: READ_SUFFIXES, oversized: 'leave' };

interface Entry { path: string; bytes: Buffer }

/** Reads everything attached to a question: unpacks zips, measures the STEP parts with the CAD engine, and picks the drawings out. */
export class PackReader {
  constructor(private readonly measure: (steps: Entry[]) => Promise<AssemblyReport> = measureWithEngine) {}

  async read(files: readonly AttachedFile[]): Promise<PackFacts> {
    const lines: string[] = [];
    const notRead: string[] = [];
    const miss = (line: string): void => { notRead.push(line); lines.push(`Not read: ${line}`); };
    const entries: Entry[] = [];
    for (const file of files) {
      if (!isZipName(file.originalname)) { entries.push({ path: file.originalname, bytes: file.buffer }); continue; }
      const archive = await expandArchiveInWorker(file.originalname, file.buffer, LIMITS);
      if (!archive.ok) { miss(`${file.originalname} could not be opened (${archive.message})`); continue; }
      entries.push(...archive.entries.map(e => ({ path: e.path, bytes: e.bytes })));
      for (const skipped of archive.skipped) miss(`${skipped.path} (${skipped.reason})`);
      for (const unread of archive.unread) miss(`${unread.path} (${unread.why === 'size' ? 'too large' : 'not a drawing or STEP file'})`);
    }

    const steps = entries.filter(e => STEP.test(e.path));
    const drawings = entries.filter(e => !STEP.test(e.path) && drawingFileKind(e.bytes) !== null);
    const other = entries.filter(e => !steps.includes(e) && !drawings.includes(e));
    lines.unshift(`Attached: ${entries.length} file${entries.length === 1 ? '' : 's'} (${steps.length} STEP, ${drawings.length} drawing or picture).`);
    for (const e of other) miss(`${e.path} (${PARASOLID.test(e.path) ? 'Parasolid: export it as STEP' : 'not a drawing or STEP file'})`);

    if (steps.length > 0) {
      const measured = await this.geometry(steps.slice(0, MAX_STEP_MEASURED));
      lines.push(...measured.lines);
      if (measured.failed) miss(measured.failed);
      if (steps.length > MAX_STEP_MEASURED) miss(`${steps.length - MAX_STEP_MEASURED} STEP files past the first ${MAX_STEP_MEASURED} were not measured`);
    }

    const shown: Anthropic.ContentBlockParam[] = [];
    for (const d of drawings.slice(0, MAX_DRAWINGS_SHOWN)) {
      try { shown.push({ type: 'text', text: `Drawing: ${d.path}` }, drawingBlock(d.bytes)); }
      catch { miss(`${d.path} (not a drawing the model can take)`); }
    }
    if (drawings.length > MAX_DRAWINGS_SHOWN) miss(`${drawings.length - MAX_DRAWINGS_SHOWN} drawings past the first ${MAX_DRAWINGS_SHOWN} were not shown: ${drawings.slice(MAX_DRAWINGS_SHOWN).map(d => d.path).join(', ')}`);
    return { card: lines.join('\n'), drawings: shown, notRead };
  }

  private async geometry(steps: Entry[]): Promise<{ lines: string[]; failed?: string }> {
    let report: AssemblyReport;
    try { report = await this.measure(steps); }
    catch (error) {
      const why = error instanceof Error ? error.message : 'the CAD engine did not answer';
      return { lines: [`Their names: ${steps.map(s => s.path).join(', ')}.`], failed: `the STEP files could not be measured (${why})` };
    }
    const out = [`Measured parts (mm, mm², mm³; engine status ${report.status}):`];
    for (const p of report.parts) {
      const box = p.bounding_box ? `${p.bounding_box.length.toFixed(1)} x ${p.bounding_box.width.toFixed(1)} x ${p.bounding_box.height.toFixed(1)}` : 'size unknown';
      out.push(`- ${p.name} (${p.file}) qty ${p.quantity_total}, box ${box}, volume ${p.volume_mm3 === null ? 'unknown' : p.volume_mm3.toFixed(0)}, surface ${p.surface_area_mm2 === null ? 'unknown' : p.surface_area_mm2.toFixed(0)}`);
    }
    for (const problem of report.problems) out.push(`Problem: ${problem.part}: ${problem.code}.`);
    return { lines: out };
  }
}

/** Files go out under a unique name (position, then base name), as the upload runner sends them, and come back mapped to their paths. */
async function measureWithEngine(steps: Entry[]): Promise<AssemblyReport> {
  const url = process.env.CAD_ENGINE_URL || DEFAULT_CAD_ENGINE_URL;
  const key = process.env.CAD_ENGINE_API_KEY || '';
  const wire = (i: number, path: string) => `${String(i).padStart(4, '0')}_${path.split('/').pop() ?? path}`;
  const form = new FormData();
  steps.forEach((s, i) => form.append('files', s.bytes, { filename: wire(i, s.path), contentType: 'application/step' }));
  const response = await cadEngineHttp.post<AssemblyReport>(`${url}/analyze/assembly`, form, {
    timeout: 300_000, maxBodyLength: Infinity, maxContentLength: Infinity,
    headers: { ...form.getHeaders(), ...(key && { 'X-API-Key': key }) },
  });
  const original = new Map(steps.map((s, i) => [wire(i, s.path), s.path]));
  return { ...response.data, parts: response.data.parts.map(p => ({ ...p, file: original.get(p.file) ?? p.file })) };
}
