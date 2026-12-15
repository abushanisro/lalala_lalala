import { createHash } from 'crypto';

import { Injectable, Logger } from '@nestjs/common';
import FormData from 'form-data';

import { assemblyTree, interferenceFindings, type AssemblyRow, type InterferenceResult } from './assembly-interference';
import { DatabaseService } from '../../common/database/database.service';
import { DEFAULT_CAD_ENGINE_URL } from '../../common/engine-urls';
import { currentTenant, withHeavyWorkSlot } from '../../common/heavy-work/heavy-work';
import { TryAgainLaterException } from '../../common/http/try-again-later.exception';
import { cadEngineHttp } from '../../common/resilience/engine-http';
import { FileStorageService } from '../bom-items/services/file-storage.service';

import type { DfmCheck, DfmFinding } from './dfm-report';

/** Bounds of one check: what is sent to the engine, so a BOM of thousands of lines does not hold the API process or the engine. */
export const MAX_PART_FILES = 300;
export const MAX_SENT_BYTES = 300 * 1024 * 1024;
/** The engine bounds its own work at 90 s; this leaves room for reading the files. */
const ENGINE_TIMEOUT_MS = 150_000;
/**
 * How long an engine answer is kept, and for how many inputs. The answer is a function of what is sent (the tree and the bytes of each
 * part file), so the same input is not worked twice: an assembly's report is asked on every view of its Design tab and by the chat. An
 * engine release within this time can leave an older answer standing until it runs out.
 */
export const KEEP_MS = 6 * 60 * 60 * 1000;
export const KEEP_ENTRIES = 32;

export type AssemblyInterference = { findings: Omit<DfmFinding, 'id'>[]; check: DfmCheck };

const notEvaluated = (detail: string): AssemblyInterference => ({ findings: [], check: { check: 'Interference', name: 'Geometric interference', path: '3d', status: 'not_evaluated', detail } });

/**
 * Interference between the placed parts of a BOM assembly: its lines read as the caller (RLS), each part's STEP file read from the store,
 * the tree sent to the CAD engine. Worked when asked; nothing stored in the database. What it could not do is the check's outcome (not
 * evaluated, with why), never an error of the whole report.
 *
 * The engine's answer is kept in this process by the caller's organization and the SHA-256 of exactly what is sent: the tree and each
 * part file's bytes (a stored path is no proof of content: several writers put a STEP at a fixed path). An organization never gets an
 * answer another one asked for, so how fast it comes says nothing about anyone else's files. Requests for the same input while the
 * engine works share its one run. Only an answer is kept: a failure is asked again next time.
 *
 * Reading the part files (up to MAX_SENT_BYTES) and waiting on the engine hold a heavy-work slot (common/heavy-work): only so many run
 * in this process, and one organization gets one at a time. A request over either is the check not evaluated, never a queue.
 */
@Injectable()
export class AssemblyInterferenceService {
  private readonly logger = new Logger(AssemblyInterferenceService.name);
  private readonly kept = new Map<string, { at: number; result: AssemblyInterference }>();
  private readonly running = new Map<string, Promise<AssemblyInterference>>();

  constructor(private readonly database: DatabaseService, private readonly files: FileStorageService) {}

  async check(assemblyId: string, bomId: string, token: string): Promise<AssemblyInterference> {
    const { data, error } = await this.database.getUserClient(token).from('bom_items')
      .select('id, parent_item_id, name, item_type, instance_placements, file_step_path, file_3d_path').eq('bom_id', bomId);
    if (error) return notEvaluated('The assembly\'s lines could not be read.');
    const rows: AssemblyRow[] = ((data ?? []) as Array<Record<string, unknown>>).map((r) => {
      const step = [r['file_step_path'], r['file_3d_path']].find((p): p is string => typeof p === 'string' && /\.(step|stp)$/i.test(p)) ?? null;
      return { id: String(r['id']), parentId: (r['parent_item_id'] as string | null) ?? null, name: String(r['name'] ?? 'part'), itemType: String(r['item_type'] ?? ''), placements: Array.isArray(r['instance_placements']) ? (r['instance_placements'] as number[][]) : null, stepPath: step };
    });
    const built = assemblyTree(assemblyId, rows);
    if (!built) return notEvaluated('The assembly is not among its BOM\'s lines.');
    if (built.files.size === 0) return notEvaluated('None of the assembly\'s parts has a STEP file: there is no solid to check.');
    if (built.files.size > MAX_PART_FILES) return notEvaluated(`The assembly has ${built.files.size} part files; more than ${MAX_PART_FILES} are not checked here.`);
    try {
      return await withHeavyWorkSlot(() => this.measure(assemblyId, built));
    } catch (e) {
      if (e instanceof TryAgainLaterException) return notEvaluated('The server is busy with other large files: try again shortly.');
      throw e;
    }
  }

  /** The part files read and sent to the engine, or the kept answer for exactly these files and this tree. */
  private async measure(assemblyId: string, built: NonNullable<ReturnType<typeof assemblyTree>>): Promise<AssemblyInterference> {
    const form = new FormData();
    const input = createHash('sha256').update(`${currentTenant()}\n${JSON.stringify(built.tree)}`);
    let sent = 0;
    for (const [name, path] of built.files) {
      const bytes = await this.files.download(path).catch(() => null);
      input.update(`\n${name}:${bytes ? createHash('sha256').update(bytes).digest('hex') : 'not stored'}`);
      if (!bytes) continue;                                    // not stored here: the engine lists the part as not checked (no file)
      sent += bytes.length;
      if (sent > MAX_SENT_BYTES) return notEvaluated(`The assembly's part files are larger than ${MAX_SENT_BYTES / 1024 / 1024} MB in all: not checked here.`);
      form.append('files', bytes, { filename: name, contentType: 'application/step' });
    }
    if (sent === 0) return notEvaluated('None of the assembly\'s part files is stored in this environment.');
    form.append('tree', JSON.stringify(built.tree));
    const key = input.digest('hex');
    const kept = this.kept.get(key);
    if (kept && Date.now() - kept.at < KEEP_MS) return kept.result;
    const running = this.running.get(key);
    if (running) return running;
    const run = this.ask(assemblyId, form, key).finally(() => this.running.delete(key));
    this.running.set(key, run);
    return run;
  }

  /** The engine's answer as findings, kept by `key`; a failure is the check not evaluated, and is not kept. */
  private async ask(assemblyId: string, form: FormData, key: string): Promise<AssemblyInterference> {
    try {
      const apiKey = process.env.CAD_ENGINE_API_KEY || '';
      const response = await cadEngineHttp.post<InterferenceResult>(`${process.env.CAD_ENGINE_URL || DEFAULT_CAD_ENGINE_URL}/assembly/interference/tree`, form, {
        timeout: ENGINE_TIMEOUT_MS, maxBodyLength: Infinity, maxContentLength: Infinity,
        headers: { ...form.getHeaders(), ...(apiKey && { 'X-API-Key': apiKey }) },
      });
      const result = interferenceFindings(response.data);
      this.kept.delete(key);
      this.kept.set(key, { at: Date.now(), result });
      while (this.kept.size > KEEP_ENTRIES) this.kept.delete(this.kept.keys().next().value as string);
      return result;
    } catch (e) {
      this.logger.warn(`interference check of ${assemblyId} failed: ${e instanceof Error ? e.message : String(e)}`);
      return notEvaluated('The CAD engine could not check the assembly now: try again later.');
    }
  }
}
