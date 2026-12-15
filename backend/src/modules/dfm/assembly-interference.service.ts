import { Injectable, Logger } from '@nestjs/common';
import FormData from 'form-data';

import { assemblyTree, interferenceFindings, type AssemblyRow, type InterferenceResult } from './assembly-interference';
import { DatabaseService } from '../../common/database/database.service';
import { DEFAULT_CAD_ENGINE_URL } from '../../common/engine-urls';
import { cadEngineHttp } from '../../common/resilience/engine-http';
import { FileStorageService } from '../bom-items/services/file-storage.service';

import type { DfmCheck, DfmFinding } from './dfm-report';

/** Bounds of one check: what is sent to the engine, so a BOM of thousands of lines does not hold the API process or the engine. */
export const MAX_PART_FILES = 300;
export const MAX_SENT_BYTES = 300 * 1024 * 1024;
/** The engine bounds its own work at 90 s; this leaves room for reading the files. */
const ENGINE_TIMEOUT_MS = 150_000;

export type AssemblyInterference = { findings: Omit<DfmFinding, 'id'>[]; check: DfmCheck };

/**
 * Interference between the placed parts of a BOM assembly: its lines read as the caller (RLS), each part's STEP file read from the store,
 * the tree sent to the CAD engine. Worked when asked; nothing stored. What it could not do is the check's outcome (not evaluated, with why),
 * never an error of the whole report.
 */
@Injectable()
export class AssemblyInterferenceService {
  private readonly logger = new Logger(AssemblyInterferenceService.name);

  constructor(private readonly database: DatabaseService, private readonly files: FileStorageService) {}

  async check(assemblyId: string, bomId: string, token: string): Promise<AssemblyInterference> {
    const notEvaluated = (detail: string): AssemblyInterference => ({ findings: [], check: { check: 'Interference', name: 'Geometric interference', path: '3d', status: 'not_evaluated', detail } });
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

    const form = new FormData();
    let sent = 0;
    for (const [name, path] of built.files) {
      const bytes = await this.files.download(path).catch(() => null);
      if (!bytes) continue;                                    // not stored here: the engine lists the part as not checked (no file)
      sent += bytes.length;
      if (sent > MAX_SENT_BYTES) return notEvaluated(`The assembly's part files are larger than ${MAX_SENT_BYTES / 1024 / 1024} MB in all: not checked here.`);
      form.append('files', bytes, { filename: name, contentType: 'application/step' });
    }
    if (sent === 0) return notEvaluated('None of the assembly\'s part files is stored in this environment.');
    form.append('tree', JSON.stringify(built.tree));
    try {
      const key = process.env.CAD_ENGINE_API_KEY || '';
      const response = await cadEngineHttp.post<InterferenceResult>(`${process.env.CAD_ENGINE_URL || DEFAULT_CAD_ENGINE_URL}/assembly/interference/tree`, form, {
        timeout: ENGINE_TIMEOUT_MS, maxBodyLength: Infinity, maxContentLength: Infinity,
        headers: { ...form.getHeaders(), ...(key && { 'X-API-Key': key }) },
      });
      return interferenceFindings(response.data);
    } catch (e) {
      this.logger.warn(`interference check of ${assemblyId} failed: ${e instanceof Error ? e.message : String(e)}`);
      return notEvaluated('The CAD engine could not check the assembly now: try again later.');
    }
  }
}
