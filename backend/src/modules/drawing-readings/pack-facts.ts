import FormData from 'form-data';

import { drawingBlock } from './drawing-readings.service';
import { drawingFileKind } from './drawing-reading';
import { isZipName, type ArchiveLimits } from '../../common/archive/expand-archive';
import { DEFAULT_CAD_ENGINE_URL } from '../../common/engine-urls';
import { expandArchiveInWorker, withHeavyWorkSlot } from '../../common/heavy-work/heavy-work';
import { cadEngineHttp } from '../../common/resilience/engine-http';
import { RESOURCE_LIMITS } from '../../common/resource-limits';
import { MAX_CAD_FILE_BYTES } from '../../common/upload-limits';

import type { AssemblyReport } from '../cad-uploads/assembly-report';
import type Anthropic from '@anthropic-ai/sdk';

/** A file attached to a question. */
export interface AttachedFile { buffer: Buffer; originalname: string }

/**
 * The files of a request as a list of files, whatever the request sent: a multipart field that is repeated is a list, a single one or
 * a tampered one may not be. Anything that is not a file (a name and its bytes) is left out.
 */
export function attachedFiles(raw: unknown): AttachedFile[] {
  const list: unknown[] = Array.isArray(raw) ? raw : [];
  return list.flatMap((file): AttachedFile[] => {
    const { buffer, originalname } = (typeof file === 'object' && file !== null ? file : {}) as { buffer?: unknown; originalname?: unknown };
    return Buffer.isBuffer(buffer) && typeof originalname === 'string' && originalname !== '' ? [{ buffer, originalname }] : [];
  });
}

/** What a question is given about its attachments: a text card (what is in them) and the drawings themselves for the model to look at. */
export interface PackFacts {
  card: string;
  drawings: Anthropic.ContentBlockParam[];
  /** What could not be read or measured, one short line each, for the person to see beside the answer. */
  notRead: string[];
}

/** How many drawings the model is shown, how many STEP files the engine measures, and how many Parasolid files it converts, for one question. The rest are listed by name. */
export const MAX_DRAWINGS_SHOWN = 8;
export const MAX_STEP_MEASURED = 60;
export const MAX_PARASOLID_CONVERTED = 10;

const STEP = /\.(step|stp)$/i;
const PARASOLID = /\.x_[tb]$/i;
const READ_SUFFIXES = ['.step', '.stp', '.x_t', '.x_b', '.pdf', '.png', '.jpg', '.jpeg', '.webp', '.gif'];
const LIMITS: ArchiveLimits = { maxEntries: 10_000, maxEntryBytes: MAX_CAD_FILE_BYTES, maxTotalBytes: RESOURCE_LIMITS.archiveMaxExpandedBytes, readSuffixes: READ_SUFFIXES, oversized: 'leave' };

interface Entry { path: string; bytes: Buffer }

/** Why a drawing or picture was not shown to the model on a server that sends no files to the AI service (AI_SEND_FILES=false). */
export const NOT_SHOWN = 'not shown: this server does not send drawings or pictures to the AI service';

/** Reads everything attached to a question: unpacks zips, measures the STEP parts with the CAD engine, and picks the drawings out. */
export class PackReader {
  constructor(
    private readonly measure: (steps: Entry[]) => Promise<AssemblyReport> = measureWithEngine,
    private readonly convert: (file: Entry) => Promise<Converted> = convertWithEngine,
  ) {}

  /** `sendFiles` false: the drawings are found and named, but none is shown to the model (this server does not send files to the AI service). */
  async read(files: readonly AttachedFile[], sendFiles = true): Promise<PackFacts> {
    const lines: string[] = [];
    const notRead: string[] = [];
    const miss = (line: string): void => { notRead.push(line); lines.push(`Not read: ${line}`); };
    const entries: Entry[] = [];
    // One budget for the whole question: what its archives unpacked to so far is taken off what the next may unpack to.
    let expanded = 0;
    for (const file of files) {
      if (!isZipName(file.originalname)) { entries.push({ path: file.originalname, bytes: file.buffer }); continue; }
      const limits: ArchiveLimits = { ...LIMITS, maxTotalBytes: Math.max(0, LIMITS.maxTotalBytes - expanded) };
      const archive = await withHeavyWorkSlot(() => expandArchiveInWorker(file.originalname, file.buffer, limits));
      if (!archive.ok) { miss(`${file.originalname} could not be opened (${archive.message})`); continue; }
      expanded += archive.entries.reduce((sum, e) => sum + e.bytes.length, 0);
      entries.push(...archive.entries.map(e => ({ path: e.path, bytes: e.bytes })));
      for (const skipped of archive.skipped) miss(`${skipped.path} (${skipped.reason})`);
      for (const unread of archive.unread) miss(`${unread.path} (${unread.why === 'size' ? 'too large' : 'not a drawing or STEP file'})`);
    }

    // A Parasolid file is converted to STEP by the engine, and then read like any STEP file; one it cannot convert is said, with its reason.
    const parasolids = entries.filter(e => PARASOLID.test(e.path));
    for (const p of parasolids.slice(0, MAX_PARASOLID_CONVERTED)) {
      const made = await this.convert(p);
      if (made.ok) entries.push({ path: `${p.path} (as STEP)`, bytes: made.bytes });
      else miss(`${p.path} (${made.why})`);
    }
    for (const p of parasolids.slice(MAX_PARASOLID_CONVERTED)) miss(`${p.path} (past the first ${MAX_PARASOLID_CONVERTED} Parasolid files, which are the most one question converts)`);
    const steps = entries.filter(e => STEP.test(e.path) || / \(as STEP\)$/.test(e.path));
    const drawings = entries.filter(e => !STEP.test(e.path) && !PARASOLID.test(e.path) && !/ \(as STEP\)$/.test(e.path) && drawingFileKind(e.bytes) !== null);
    const other = entries.filter(e => !steps.includes(e) && !drawings.includes(e) && !parasolids.includes(e));
    lines.unshift(`Attached: ${entries.length} file${entries.length === 1 ? '' : 's'} (${steps.length} STEP or Parasolid, ${drawings.length} drawing or picture).`);
    for (const e of other) miss(`${e.path} (not a drawing, STEP or Parasolid file)`);

    if (steps.length > 0) {
      const measured = await this.geometry(steps.slice(0, MAX_STEP_MEASURED));
      lines.push(...measured.lines);
      if (measured.failed) miss(measured.failed);
      if (steps.length > MAX_STEP_MEASURED) miss(`${steps.length - MAX_STEP_MEASURED} STEP files past the first ${MAX_STEP_MEASURED} were not measured`);
    }

    const shown: Anthropic.ContentBlockParam[] = [];
    if (!sendFiles) {
      for (const d of drawings) miss(`${d.path} (${NOT_SHOWN})`);
      return { card: lines.join('\n'), drawings: shown, notRead };
    }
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
      const why = engineWhy(error);
      return { lines: [`Their names: ${steps.map(s => s.path).join(', ')}.`], failed: `the STEP files could not be measured (${why})` };
    }
    const out = [`Measured parts (mm, mm², mm³; engine status ${report.status}):`];
    // A STEP file of one part carries the name of its last feature ("Chamfer", "Hole003"): such a part is named by its file, which is what the person called it.
    const inFile = new Map<string, number>();
    for (const p of report.parts) inFile.set(p.file, (inFile.get(p.file) ?? 0) + 1);
    for (const p of report.parts) {
      const label = inFile.get(p.file) === 1 ? stemOf(p.file) : p.name;
      const box = p.bounding_box ? `${p.bounding_box.length.toFixed(1)} x ${p.bounding_box.width.toFixed(1)} x ${p.bounding_box.height.toFixed(1)}` : 'size unknown';
      out.push(`- ${label} (${p.file}) qty ${p.quantity_total}, box ${box}, volume ${p.volume_mm3 === null ? 'unknown' : p.volume_mm3.toFixed(0)}, surface ${p.surface_area_mm2 === null ? 'unknown' : p.surface_area_mm2.toFixed(0)}`);
    }
    for (const problem of report.problems) out.push(`Problem: ${problem.part}: ${problem.code}.`);
    return { lines: out };
  }
}

/** A file that holds a pack of files or a 3D model rather than one drawing. */
const isPack = (name: string): boolean => /\.(zip|step|stp|x_t|x_b)$/i.test(name);

/** What is attached as the model is given it: the drawings to look at, a card of what was found (empty for one drawing alone), and what could not be read. */
export interface Shown { blocks: Anthropic.ContentBlockParam[]; card: string; notRead: string[] }

/**
 * Everything attached, read before any AI is spent: a lone drawing or picture is shown to the model as it is (and refused here when it
 * is not one it can take); zips and 3D models are unpacked and measured, and their drawings shown, with a card of what was found.
 */
export async function shownToModel(files: readonly AttachedFile[], reader: Pick<PackReader, 'read'> = new PackReader(), sendFiles = true): Promise<Shown> {
  if (files.length === 0) return { blocks: [], card: '', notRead: [] };
  const lone = files.length === 1 && files[0] && !isPack(files[0].originalname) ? files[0] : null;
  if (lone && !sendFiles) {
    // The file stays on this server. The model is told one was attached and not shown, so it does not answer as if there were none.
    const missed = `${lone.originalname} (${NOT_SHOWN})`;
    return { blocks: [], card: `Attached: 1 file (a drawing or picture).\nNot read: ${missed}`, notRead: [missed] };
  }
  if (lone) return { blocks: [drawingBlock(lone.buffer)], card: '', notRead: [] };
  const pack = await reader.read(files, sendFiles);
  return { blocks: pack.drawings, card: pack.card, notRead: pack.notRead };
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

type Converted = { ok: true; bytes: Buffer } | { ok: false; why: string };

/** A Parasolid file as STEP, by the CAD engine. A refusal or an engine with no Parasolid reader is an answer ("why"), not a failure of the question. */
async function convertWithEngine(file: Entry): Promise<Converted> {
  const url = process.env.CAD_ENGINE_URL || DEFAULT_CAD_ENGINE_URL;
  const key = process.env.CAD_ENGINE_API_KEY || '';
  const form = new FormData();
  form.append('file', file.bytes, { filename: file.path.split('/').pop() ?? file.path, contentType: 'application/octet-stream' });
  try {
    const response = await cadEngineHttp.post<ArrayBuffer>(`${url}/convert/parasolid-to-step`, form, {
      timeout: 300_000, maxBodyLength: Infinity, maxContentLength: Infinity, responseType: 'arraybuffer',
      headers: { ...form.getHeaders(), ...(key && { 'X-API-Key': key }) },
    });
    return { ok: true, bytes: Buffer.from(response.data) };
  } catch (error) {
    const status = (error as { response?: { status?: number } }).response?.status;
    if (status === 501 || status === 404) return { ok: false, why: 'this CAD engine cannot read Parasolid: export it as STEP' };
    if (status && [400, 413, 415, 422].includes(status)) return { ok: false, why: 'the CAD engine could not convert it: export it as STEP' };
    return { ok: false, why: 'the CAD engine did not answer: try again, or export it as STEP' };
  }
}

/** A file's name without its folders, its extension and the "(as STEP)" of a converted Parasolid file. */
function stemOf(path: string): string {
  return (path.split('/').pop() ?? path).replace(/ \(as STEP\)$/, '').replace(/\.[^.]+$/, '');
}

/** Why the engine could not measure, in words a person can act on (never an HTTP status). */
function engineWhy(error: unknown): string {
  const status = (error as { response?: { status?: number } }).response?.status;
  if (status === 401 || status === 403) return 'the CAD engine refused the request: its access key is not set up';
  if (status === 413 || status === 415 || status === 422) return 'the CAD engine could not read these STEP files';
  return 'the CAD engine did not answer';
}
