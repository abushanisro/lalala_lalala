import { Inject, Injectable, Logger, PayloadTooLargeException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import FormData from 'form-data';

import { isDrawingName, PackDrawingsService, type PackDrawing } from './pack-drawings.service';
import { isZipName, NESTED_ARCHIVE_REASON, type ArchiveLimits, type ExpandedArchive } from '../../common/archive/expand-archive';
import { expandArchiveInWorker } from '../../common/heavy-work/heavy-work';
import { AuditService } from '../../common/audit/audit.service';
import { cadEngineHttp } from '../../common/resilience/engine-http';
import { OBJECT_STORE, type ObjectStore } from '../../common/storage/object-store';
import { DatabaseService } from '../../common/database/database.service';
import { RESOURCE_LIMITS } from '../../common/resource-limits';
import { MAX_CAD_FILE_BYTES } from '../../common/upload-limits';
import { type CreateBOMItemDto } from '../bom-items/dto/bom-items.dto';
import { BOMItemsService } from '../bom-items/bom-items.service';
import { FileStorageService } from '../bom-items/services/file-storage.service';
import { parseAssemblyReport, type AssemblyNode, type AssemblyReport } from './assembly-report';
import { CAD_BUCKET, rustCoreAnalyses, type CadUploadRow } from './cad-upload.types';
import { drawingsBeforePartsMessage, isParasolidName, isStepName, noStepFilesMessage, skipReason } from './check-upload';
import { planItems, withPackRoot, type PlannedItem } from './plan-items';
import { DEFAULT_CAD_ENGINE_URL } from '../../common/engine-urls';
import { observeQueueDepth, recordCadUploadDuration, type CadUploadOutcome } from '../../telemetry/metrics';

// The runner starts the moment an upload is queued (wake()); this slow poll only recovers from a restart or another replica's
// rows, so an idle runner costs a few requests an hour, not one every two seconds.
const POLL_MS = 30_000;
// A failed upload keeps its original this long (a re-upload retries without sending the bytes again), then it is removed.
const FAILED_SOURCE_DAYS = 7;
/** How long a held upload waits for its approval before it is swept (the person left the chat without creating the project). */
const HELD_HOURS = 24;
const MAINTENANCE_EVERY_MS = 60 * 60 * 1000;
const MAX_ATTEMPTS = 3;
// Longer than the slowest legitimate run (engine call up to 10 min, plus item creation), so a live job is never re-claimed.
const STALE_SECONDS = 1800;
const MATERIALIZE_STALE_SECONDS = 900;
const ENGINE_TIMEOUT_MS = 600_000;
// A zip is unpacked in a heavy-work worker; what it may expand to is the one archive budget (ARCHIVE_MAX_EXPANDED_MB).
const CAD_ARCHIVE_LIMITS: ArchiveLimits = { maxEntries: 10_000, maxEntryBytes: MAX_CAD_FILE_BYTES, maxTotalBytes: RESOURCE_LIMITS.archiveMaxExpandedBytes };
/**
 * An uploaded pack is read for its STEP and Parasolid files only. Nothing else in it is unpacked, so a drawing of any size beside
 * the parts (a 70 MB DXF) costs nothing and is listed as left out; and a file of a kind that is read but expands past what one file
 * may be is left out by name, with the rest of the pack read. Before, either refused the whole pack.
 */
const CAD_PACK_LIMITS: ArchiveLimits = { ...CAD_ARCHIVE_LIMITS, readSuffixes: ['.step', '.stp', '.x_t', '.x_b'], oversized: 'leave' };
const tooLargeToRead = `expands to more than ${Math.round(MAX_CAD_FILE_BYTES / 1024 / 1024)} MB, the most one file of a pack may be: not read`;

/** The entry name the engine gives a part in /assembly/parts (cad-engine shared/assembly_report.py part_file_name). */
/** One created BOM item and the part it is (`definition`, the report's part id; null for an assembly): how a plan's choice per part finds its item. */
interface PlacedItem { id: string; definition: string | null }

/** How many parts one export call to the engine writes: a large assembly is exported in batches, each expanded under its own limits. */
const EXPORT_BATCH = 8;
/**
 * A file that was not STEP and was converted to it (a Parasolid file, by the engine's POST /convert/parasolid-to-step): the result
 * names it with what the engine's report says of the solid built, so the part's record says where its model came from and how
 * exactly it was built. `path` is the file as it was uploaded; the part's own model is the STEP made from it.
 */
export interface ConvertedFile {
  path: string;
  from: 'parasolid';
  /** The system that wrote the file, as its header says ("SOLIDWORKS 2021-2021301"); empty when it does not say. */
  writtenBy: string;
  faces: number | null;
  /** The largest tolerance of the solid built, and of the source file itself (mm): the first is no wider than the second, or than 0.1 mm. */
  maxToleranceMm: number | null;
  sourceToleranceMm: number | null;
  /** Fillets that were approximated instead of built exactly. */
  filletsApproximated: number;
}
/** What the engine made of a Parasolid file: the STEP, the reason it was refused, or that this engine has no reader. */
type FromParasolid = { kind: 'converted'; bytes: Buffer; report: Record<string, unknown> } | { kind: 'refused'; reason: string } | { kind: 'no_reader' };

/** The engine's own sentence for a file it did not convert (`detail.message` of its 422), whether the body arrived as JSON or as raw bytes. */
function refusalOf(data: unknown): string | undefined {
  try {
    const body = Buffer.isBuffer(data) || data instanceof ArrayBuffer ? JSON.parse(Buffer.from(data as ArrayBuffer).toString('utf8')) : data;
    const detail = (body as { detail?: unknown } | null)?.detail;
    if (typeof detail === 'string') return detail;
    const message = (detail as { message?: unknown } | null)?.message;
    return typeof message === 'string' ? message : undefined;
  } catch {
    return undefined;
  }
}

const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** The engine's conversion report (the X-Conversion-Report header) as the result keeps it. A report that cannot be read leaves the figures empty. */
function convertedFile(path: string, report: Record<string, unknown>): ConvertedFile {
  return {
    path, from: 'parasolid',
    writtenBy: typeof report['written_by'] === 'string' ? report['written_by'] : '',
    faces: finite(report['faces']),
    maxToleranceMm: finite(report['max_tolerance_mm']),
    sourceToleranceMm: finite(report['source_tolerance_mm']),
    filletsApproximated: finite(report['fillets_approximated']) ?? 0,
  };
}

/** The name a converted file goes on under: its own with .step, or, where a STEP file of that name is already in the pack, its whole name with .step added. */
function stepNameFor(path: string, taken: ReadonlySet<string>): string {
  const renamed = path.replace(/\.[^./]+$/, '.step');
  return taken.has(renamed.toLowerCase()) ? `${path}.step` : renamed;
}

/** A part whose own STEP file could not be kept: it is created without a 3D model, and the result names it and why. */
export interface PartWithoutModel { definition: string; name: string; reason: string }
/** The export answered a file too large to keep (the archive's per-file or whole limit): a verdict on that part, not a failure of the engine. */
class ExportTooLarge extends Error {}

const partFileName = (definition: string) => `${definition.replace(/:/g, '_')}.step`;

/** The engine's `detail` from an error body, whether it arrived as JSON or as raw bytes (binary responses). */
function engineDetail(data: unknown): string | undefined {
  try {
    const body = Buffer.isBuffer(data) || data instanceof ArrayBuffer ? JSON.parse(Buffer.from(data as ArrayBuffer).toString('utf8')) : data;
    return typeof (body as { detail?: unknown })?.detail === 'string' ? (body as { detail: string }).detail : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The engine's multipart layer drops folders from file names, so two files called plate.step in different folders would
 * collide. Every file goes out under a unique name (its position, then its base name) and comes back mapped to its path.
 */
const wireName = (index: number, path: string): string => `${String(index).padStart(4, '0')}_${path.split('/').pop() ?? path}`;

function restoreFileNames(report: AssemblyReport, files: StepFile[]): AssemblyReport {
  const original = new Map(files.map((f, i) => [wireName(i, f.name), f.name]));
  const back = (name: string): string => original.get(name) ?? name;
  const node = (n: AssemblyNode): AssemblyNode => ({ ...n, file: back(n.file), children: n.children.map(node) });
  return {
    ...report,
    inputs: report.inputs.map((i) => ({ ...i, file: back(i.file), inside: i.inside ? back(i.inside) : null })),
    assembly: report.assembly.map(node),
    parts: report.parts.map((p) => ({ ...p, file: back(p.file) })),
  };
}

/** The engine's answers that say the uploaded files are unusable (bad request, too large, wrong type, unprocessable). */
const FILE_PROBLEM_STATUSES = new Set([400, 413, 415, 422]);

/** A short, printable piece of an error body, so a refusal without a `detail` is still diagnosable. */
function bodyExcerpt(data: unknown): string {
  const text = Buffer.isBuffer(data) || data instanceof ArrayBuffer ? Buffer.from(data as ArrayBuffer).toString('utf8') : typeof data === 'string' ? data : JSON.stringify(data ?? '');
  return text ? `: ${text.replace(/\s+/g, ' ').slice(0, 200)}` : '';
}

/** The upload itself is at fault (or the engine says so): retrying cannot help. */
class PermanentFailure extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/**
 * A pack with no model in it. What it holds instead is kept with the refusal: such a pack may be the drawings of parts its BOM
 * already has, and is then no failure (`attachToBom`). `others` are its files that are neither a model nor an archive, `nested`
 * the archives inside it, `skipped` everything it holds with why each was left out.
 */
class NoModelFiles extends PermanentFailure {
  constructor(readonly skipped: { path: string; reason: string }[], readonly others: string[], readonly nested: string[]) {
    super('no_step_files', noStepFilesMessage(others, nested));
  }
}

/** The report of a pack in which no model was read: whoever reads a finished upload finds a report, here one of no part. */
const NO_MODELS: AssemblyReport = { schema_version: 1, units: 'mm', status: 'complete', inputs: [], assembly: [], parts: [], problems: [] };

interface StepFile {
  name: string;
  bytes: Buffer;
}

// The background half of ZIP / STEP assembly upload. Rows are claimed with claim_next_cad_upload (migration 917);
// one runner handles one upload at a time, and more API replicas simply claim more rows.
@Injectable()
export class CadUploadRunner implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CadUploadRunner.name);
  private readonly engineUrl = process.env.CAD_ENGINE_URL || DEFAULT_CAD_ENGINE_URL;
  private readonly engineKey = process.env.CAD_ENGINE_API_KEY || '';
  private timer?: NodeJS.Timeout;
  private busy = false;
  private wakeRequested = false;
  private lastMaintenance = 0;

  constructor(
    private readonly database: DatabaseService,
    private readonly bomItems: BOMItemsService,
    private readonly files: FileStorageService,
    private readonly audit: AuditService,
    @Inject(OBJECT_STORE) private readonly objects: ObjectStore,
    private readonly drawings: PackDrawingsService,
  ) {}

  onModuleInit(): void {
    // Reported by every replica that serves the API, runner or not, so the backlog is visible even if no runner is up.
    observeQueueDepth(['cad_upload'], () => this.waitingCount());
    if (process.env.CAD_UPLOAD_RUNNER === 'off') return;
    this.timer = setInterval(() => void this.tick(), POLL_MS);
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** Start now instead of waiting for the next poll: called when an upload has just been queued. */
  wake(): void {
    if (process.env.CAD_UPLOAD_RUNNER === 'off') return;
    this.wakeRequested = true;
    void this.tick();
  }

  /** Runs queued uploads until none is left. Single-flight: a tick that finds one running does nothing, but remembers it was asked. */
  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      do {
        this.wakeRequested = false;
        while (await this.runNext()) {
          /* keep going while there is work */
        }
      } while (this.wakeRequested); // an upload queued while the last claim came back empty
      await this.maintain();
    } catch (error) {
      this.logger.error(`CAD upload runner: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.busy = false;
    }
  }

  /** Once an hour: remove the originals of uploads that failed and were never retried. Best effort, never throws. */
  private async maintain(): Promise<void> {
    if (Date.now() - this.lastMaintenance < MAINTENANCE_EVERY_MS) return;
    this.lastMaintenance = Date.now();
    const cutoff = new Date(Date.now() - FAILED_SOURCE_DAYS * 86_400_000).toISOString();
    const { data, error } = await this.admin
      .from('cad_uploads')
      .select('id, storage_path')
      .eq('status', 'failed')
      .is('source_deleted_at', null)
      .lt('finished_at', cutoff)
      .limit(50);
    if (error) {
      this.logger.warn(`could not list expired upload originals: ${error.message}`);
      return;
    }
    for (const row of (data ?? []) as Pick<CadUploadRow, 'id' | 'storage_path'>[]) await this.dropSource(row);
    await this.sweepHeld();
  }

  /** Removes the stored original (the parts are stored on their own) and records that it is gone. A failure is logged, not fatal. */
  private async dropSource(row: Pick<CadUploadRow, 'id' | 'storage_path'>): Promise<void> {
    try {
      await this.objects.remove(CAD_BUCKET, [row.storage_path]);
      const { error } = await this.admin.from('cad_uploads').update({ source_deleted_at: new Date().toISOString() }).eq('id', row.id);
      if (error) throw new Error(error.message);
    } catch (error) {
      this.logger.warn(`could not remove the original of upload ${row.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Uploads waiting for a runner (queued, or analysed and waiting to be materialized); null when it cannot be read. */
  private async waitingCount(): Promise<number | null> {
    const { count, error } = await this.admin.from('cad_uploads').select('id', { count: 'exact', head: true }).in('status', ['queued', 'analysed']);
    return error ? null : (count ?? 0);
  }

  /** Times one processing attempt and records how it ended; a metric failure never changes the attempt's result. */
  private async measured(row: CadUploadRow, attempt: () => Promise<void>, materializing = false): Promise<void> {
    const started = process.hrtime.bigint();
    const record = (outcome: CadUploadOutcome) => {
      try {
        recordCadUploadDuration(Number(process.hrtime.bigint() - started) / 1e9, outcome);
      } catch {
        // metrics are best effort
      }
    };
    try {
      await attempt();
      record('ok');
    } catch (error) {
      record(await this.fail(row, error, materializing));
    }
  }

  private get admin() {
    return this.database.getPrivilegedClient('cad-upload runner: claim and update queued CAD uploads');
  }

  /** CAD_CORE=rust: the Rust `cad-runner` analyses (queued -> analysed) and this runner only creates the BOM items (analysed -> done). */
  private get rustCore(): boolean {
    return rustCoreAnalyses();
  }

  private async runNext(): Promise<boolean> {
    // The materializer also runs here without the Rust core: a held upload waits at `analysed` for its approval (migration 1170).
    return this.rustCore ? this.materializeNext() : (await this.analyseNext()) || (await this.materializeNext());
  }

  private async materializeNext(): Promise<boolean> {
    const { data, error } = await this.admin.rpc('claim_next_analysed_upload', { p_stale_seconds: MATERIALIZE_STALE_SECONDS, p_max_attempts: MAX_ATTEMPTS });
    if (error) throw new Error(`could not claim an analysed upload: ${error.message}`);
    const row = (data as CadUploadRow[] | null)?.[0];
    if (!row) return false;
    await this.measured(row, () => this.materialize(row), true);
    return true;
  }

  /** The second half of an upload analysed by the Rust core: the report and one STEP file per distinct part are already stored. */
  private async materialize(row: CadUploadRow): Promise<void> {
    const startedAt = Date.now();
    if (row.created_item_ids.length > 0) {
      await this.removeItems(row.created_item_ids);
      await this.saveCreated(row.id, []);
    }
    const stored = row.result as { report?: unknown; skipped?: { path: string; reason: string }[]; withoutModel?: PartWithoutModel[]; drawingsOnly?: unknown } | null;
    if (stored?.drawingsOnly === true) {
      await this.attachUnread(row, startedAt);
      return;
    }
    let report: AssemblyReport;
    try {
      report = withPackRoot(parseAssemblyReport(stored?.report), row.file_name);
    } catch (error) {
      throw new PermanentFailure('invalid_engine_result', error instanceof Error ? error.message : String(error));
    }
    const items = planItems(report, row.id.slice(0, 6));
    const partsPrefix = `cad-uploads/${row.organization_id}/${row.id}/parts`;
    const exported = new Map<string, Buffer>();
    // A part held without a model of its own (too large to keep) is created without one, as the direct import does.
    const kept = new Set((stored?.withoutModel ?? []).map((part) => part.definition));
    for (const definition of new Set(items.flatMap((i) => (i.definition && !kept.has(i.definition) ? [i.definition] : [])))) {
      const stored = await this.objects.get(CAD_BUCKET, `${partsPrefix}/${partFileName(definition)}`);
      if (!stored) throw new Error(`could not read the stored part ${definition}: not found`);
      exported.set(definition, stored);
    }
    const drawings = await this.drawingsToAttach(row, items, exported);
    const placed = await this.createItems(row, items, [], exported, drawings);
    // The rows name the parts before the upload reads as done, so whoever sees it done sees its drawings too.
    await this.drawings.settle(row, drawings);
    const left = stored?.skipped ? { skipped: this.drawings.withoutDrawings(stored.skipped, drawings) } : {};
    const { error } = await this.admin.from('cad_uploads').update({ status: 'done', result: { ...stored, ...left, report, items: placed }, finished_at: new Date().toISOString() }).eq('id', row.id);
    if (error) throw new Error(`could not save the result: ${error.message}`);
    // The parts now live on their BOM items; the work copies and the original are no longer needed.
    await this.objects.remove(CAD_BUCKET, [...exported.keys()].map((d) => `${partsPrefix}/${partFileName(d)}`))
      .catch((error: unknown) => this.logger.warn(`could not remove the work files of upload ${row.id}: ${error instanceof Error ? error.message : String(error)}`));
    await this.dropSource(row);
    await this.audit.recordBestEffort({
      action: 'upload.completed',
      targetType: 'cad_upload',
      targetId: row.id,
      organizationId: row.organization_id,
      actor: { kind: 'system' },
      meta: { fileName: row.file_name, parts: report.parts.length, items: items.length, durationMs: Date.now() - startedAt },
    });
    this.logger.log(`CAD upload ${row.id} materialized in ${Date.now() - startedAt} ms: ${items.length} items, ${report.parts.length} distinct parts (attempt ${row.materialize_attempts})`);
  }

  /**
   * The drawings for the parts of an upload whose reading is already stored. A held upload read here kept them at its reading
   * (PackDrawingsService.keep). One read by the Rust core, or before drawings were looked for, has none on record: they are read
   * from the pack itself, which is still stored until its parts exist.
   */
  private async drawingsToAttach(row: CadUploadRow, items: PlannedItem[], exported: ReadonlyMap<string, Buffer>): Promise<PackDrawing[]> {
    if (!isZipName(row.file_name)) return [];
    const kept = await this.drawings.kept(row);
    if (kept) return kept;
    if (row.source_deleted_at) return [];
    const pack = await this.objects.get(CAD_BUCKET, row.storage_path).catch(() => null);
    if (!pack) return [];
    let used = 0;
    for (const bytes of exported.values()) used += bytes.length;
    return this.drawings.read(row, pack, items, used);
  }

  private async analyseNext(): Promise<boolean> {
    const { data, error } = await this.admin.rpc('claim_next_cad_upload', { p_stale_seconds: STALE_SECONDS, p_max_attempts: MAX_ATTEMPTS });
    if (error) throw new Error(`could not claim an upload: ${error.message}`);
    const row = (data as CadUploadRow[] | null)?.[0];
    if (!row) return false;
    await this.measured(row, () => this.process(row));
    return true;
  }

  private async process(row: CadUploadRow): Promise<void> {
    const startedAt = Date.now();
    // A retry starts clean: whatever an earlier attempt created is removed first.
    if (row.created_item_ids.length > 0) {
      await this.removeItems(row.created_item_ids);
      await this.saveCreated(row.id, []);
    }

    const original = await this.originalOf(row);
    const isPack = isZipName(row.file_name);
    if (isPack) await this.drawings.clear(row); // a pack read again is paired again: what an earlier reading recorded is gone
    let read: Awaited<ReturnType<CadUploadRunner['stepFiles']>>;
    try {
      read = await this.stepFiles(row, original);
    } catch (error) {
      // No model in the pack: it may be the drawings of the parts its BOM already has, and is then done here.
      if (error instanceof NoModelFiles && (await this.attachToBom(row, original, error, startedAt))) return;
      throw error;
    }
    const { files, skipped: notRead, converted } = read;

    const analysed = await this.analyse(files);
    if (analysed.assembly.length === 0) throw new PermanentFailure('no_solids', 'None of the STEP files could be read as a part or assembly.');

    const report = withPackRoot(analysed, row.file_name);
    const items = planItems(report, row.id.slice(0, 6));
    const needsFile = items.filter((i) => i.definition && !i.ownFile).map((i) => i.definition as string);
    const names = new Map(items.flatMap((i) => (i.definition ? [[i.definition, i.name] as const] : [])));
    const { exported, withoutModel } = await this.exportParts(files, [...new Set(needsFile)], names);
    // The drawings that lie beside the models: each goes with its part, and is no longer listed as a file that was not read.
    const drawings = isPack ? await this.drawings.read(row, original, items, files.reduce((sum, file) => sum + file.bytes.length, 0)) : [];
    const skipped = this.drawings.withoutDrawings(notRead, drawings);
    if (row.held) {
      await this.drawings.keep(row, drawings);
      await this.hold(row, analysed, skipped, items, files, exported, withoutModel, converted);
      return;
    }
    const placed = await this.createItems(row, items, files, exported, drawings);
    await this.drawings.save(row, drawings);
    const { error } = await this.admin
      .from('cad_uploads')
      .update({ status: 'done', result: { report, skipped, items: placed, ...(withoutModel.length > 0 ? { withoutModel } : {}), ...(converted.length > 0 ? { converted } : {}) }, finished_at: new Date().toISOString() })
      .eq('id', row.id);
    if (error) throw new Error(`could not save the result: ${error.message}`);
    await this.dropSource(row);
    await this.audit.recordBestEffort({
      action: 'upload.completed',
      targetType: 'cad_upload',
      targetId: row.id,
      organizationId: row.organization_id,
      actor: { kind: 'system' },
      meta: { fileName: row.file_name, parts: report.parts.length, items: items.length, durationMs: Date.now() - startedAt },
    });
    this.logger.log(`CAD upload ${row.id} done in ${Date.now() - startedAt} ms: ${row.file_name}, ${files.length} STEP file(s), ${report.parts.length} distinct parts (attempt ${row.attempts})`);
  }

  /** The stored bytes of an upload. Removed to save space, they are gone for good; not found is the attempt's failure. */
  private async originalOf(row: CadUploadRow): Promise<Buffer> {
    if (row.source_deleted_at) throw new PermanentFailure('source_expired', 'The original upload was removed to save space. Upload the file again.');
    const original = await this.objects.get(CAD_BUCKET, row.storage_path);
    if (!original) throw new Error('could not read the stored upload: not found');
    return original;
  }

  /**
   * A pack that holds drawings and no model, sent to a BOM that has parts: an assembly's models were sent in one zip and its
   * drawings in another. Before, the second zip was refused for holding no STEP file, and the parts stayed without the documents
   * that state their material, finish and tolerances.
   *
   * Each drawing is paired with a part the BOM already holds by the rules a pack's own drawings are paired by, attached and
   * recorded as those are (PackDrawingsService.attachToParts), and the upload ends done: it created no item, and its result
   * lists each drawing that is with a part and each that is with none, with why. A part that already has a drawing keeps it.
   *
   * False when this is not such a pack (it holds no drawing either, or it is held and has no BOM yet): the caller refuses it as
   * before. A BOM with no part has nothing the drawings can go to: that is refused too, and says to import the models first.
   */
  private async attachToBom(row: CadUploadRow, original: Buffer, pack: NoModelFiles, startedAt: number): Promise<boolean> {
    if (row.held || !row.bom_id || !pack.others.some(isDrawingName)) return false;
    const parts = await this.drawings.partsOf(row.bom_id);
    if (parts.length === 0) throw new PermanentFailure('no_step_files', drawingsBeforePartsMessage(pack.others, pack.nested));
    const kept = await this.drawings.attachToParts(row, original, parts);
    // The pack names drawings and none came back: they could not be unpacked just now (the worker's own limits), which another attempt may.
    if (kept.drawings.length === 0) throw new Error('the drawings of the pack could not be read');
    await this.drawings.save(row, kept.drawings);
    const result = {
      report: NO_MODELS, skipped: this.drawings.withoutDrawings(pack.skipped, kept.drawings), items: [],
      drawingsOnly: true, attachedDrawings: kept.attached, unattachedDrawings: kept.unattached,
    };
    const { error } = await this.admin.from('cad_uploads').update({ status: 'done', result, finished_at: new Date().toISOString() }).eq('id', row.id);
    if (error) throw new Error(`could not save the result: ${error.message}`);
    await this.dropSource(row);
    await this.audit.recordBestEffort({
      action: 'upload.completed',
      targetType: 'cad_upload',
      targetId: row.id,
      organizationId: row.organization_id,
      actor: { kind: 'system' },
      meta: { fileName: row.file_name, parts: 0, items: 0, durationMs: Date.now() - startedAt },
    });
    this.logger.log(`CAD upload ${row.id} done in ${Date.now() - startedAt} ms: ${row.file_name}, no model, ${kept.attached.length} of ${kept.drawings.length} drawing(s) kept with parts of the BOM`);
    return true;
  }

  /**
   * A pack of drawings alone that was never queued for the analyser (CadUploadsService `startOf`: the Rust core reads every queued
   * upload and refuses a pack with no STEP file): its drawings are kept with the parts of its BOM here. It is checked as any pack
   * is, and should it hold a model after all, it goes to the queue the analyser reads.
   */
  private async attachUnread(row: CadUploadRow, startedAt: number): Promise<void> {
    const original = await this.originalOf(row);
    await this.drawings.clear(row);
    try {
      await this.stepFiles(row, original);
    } catch (error) {
      if (error instanceof NoModelFiles && (await this.attachToBom(row, original, error, startedAt))) return;
      throw error;
    }
    const { error } = await this.admin.from('cad_uploads').update({ status: 'queued', result: null }).eq('id', row.id);
    if (error) throw new Error(`could not queue the upload: ${error.message}`);
  }

  /**
   * A held upload, read and waiting for its approval (migration 1170): one STEP file per distinct part is stored where the Rust core
   * stores them, and the report is kept as the engine gave it, so the materializer creates the items from these once the upload is
   * approved, with no second analysis. Until then the chat reads the report (GET /cad-uploads/:id) to reason over its parts.
   */
  private async hold(row: CadUploadRow, report: AssemblyReport, skipped: { path: string; reason: string }[], items: PlannedItem[], files: StepFile[],
    exported: Map<string, Buffer>, withoutModel: PartWithoutModel[] = [], converted: ConvertedFile[] = []): Promise<void> {
    const kept = new Set(withoutModel.map((part) => part.definition));
    const bytesOf = new Map(files.map((f) => [f.name, f.bytes]));
    const partsPrefix = `cad-uploads/${row.organization_id}/${row.id}/parts`;
    const stored = new Set<string>();
    for (const item of items) {
      if (!item.definition || stored.has(item.definition) || kept.has(item.definition)) continue;
      const bytes = (item.ownFile ? bytesOf.get(item.ownFile) : undefined) ?? exported.get(item.definition);
      if (!bytes) throw new Error(`no bytes for part ${item.definition}`);
      await this.objects.put(CAD_BUCKET, `${partsPrefix}/${partFileName(item.definition)}`, bytes, { upsert: true });
      stored.add(item.definition);
    }
    const { error } = await this.admin.from('cad_uploads').update({ status: 'analysed', result: { report, skipped, ...(withoutModel.length > 0 ? { withoutModel } : {}), ...(converted.length > 0 ? { converted } : {}) } }).eq('id', row.id);
    if (error) throw new Error(`could not save the analysis: ${error.message}`);
    this.logger.log(`CAD upload ${row.id} read and held for its approval: ${row.file_name}, ${report.parts.length} distinct parts`);
  }

  /** Held uploads nobody approved within HELD_HOURS: their stored parts and original are removed, and the row with them. Never throws. */
  private async sweepHeld(): Promise<void> {
    const cutoff = new Date(Date.now() - HELD_HOURS * 3_600_000).toISOString();
    const { data, error } = await this.admin
      .from('cad_uploads')
      .select('*')
      .eq('held', true)
      .is('approved_at', null)
      .in('status', ['analysed', 'failed'])
      .lt('created_at', cutoff)
      .limit(50);
    if (error) {
      this.logger.warn(`could not list held uploads to sweep: ${error.message}`);
      return;
    }
    for (const row of (data ?? []) as CadUploadRow[]) {
      try {
        const stored = row.result as { report?: unknown } | null;
        const definitions = stored?.report ? [...new Set(planItems(parseAssemblyReport(stored.report), row.id.slice(0, 6)).flatMap((i) => (i.definition ? [i.definition] : [])))] : [];
        const partsPrefix = `cad-uploads/${row.organization_id}/${row.id}/parts`;
        await this.objects.remove(CAD_BUCKET, [...definitions.map((d) => `${partsPrefix}/${partFileName(d)}`), row.storage_path]);
        await this.drawings.clear(row);
        const { error: deleteError } = await this.admin.from('cad_uploads').delete().eq('id', row.id).is('approved_at', null);
        if (deleteError) throw new Error(deleteError.message);
      } catch (sweepError) {
        this.logger.warn(`could not sweep held upload ${row.id}: ${sweepError instanceof Error ? sweepError.message : String(sweepError)}`);
      }
    }
  }

  /**
   * Unpacks a zip in a heavy-work worker. The runner handles one upload at a time, so it takes no request slot; a zip too large or
   * slow to unpack within the worker's limits is the upload's fault, and final.
   */
  private async expand(fileName: string, bytes: Buffer): Promise<ExpandedArchive> {
    try {
      return await expandArchiveInWorker(fileName, bytes, CAD_PACK_LIMITS);
    } catch (error) {
      if (error instanceof PayloadTooLargeException) throw new PermanentFailure('archive_too_large', error.message);
      throw error;
    }
  }

  /**
   * A Parasolid file as STEP, by the engine. A refusal (the engine's verdict on the file, with its own sentence) and an engine
   * that has no reader (an older build: no such route, or no parser) are answers, not failures: the caller says which file was left
   * out and why. Anything else (busy past the client's own waits, down, a timeout) is the attempt's, as for every engine call.
   */
  private async fromParasolid(fileName: string, bytes: Buffer): Promise<FromParasolid> {
    const form = new FormData();
    form.append('file', bytes, { filename: fileName.split('/').pop() ?? fileName, contentType: 'application/octet-stream' });
    try {
      const response = await cadEngineHttp.post(`${this.engineUrl}/convert/parasolid-to-step`, form, {
        timeout: ENGINE_TIMEOUT_MS,
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
        responseType: 'arraybuffer' as const,
        headers: { ...form.getHeaders(), ...(this.engineKey && { 'X-API-Key': this.engineKey }) },
      });
      let report: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(String((response.headers as Record<string, unknown> | undefined)?.['x-conversion-report'] ?? '{}'));
        if (typeof parsed === 'object' && parsed !== null) report = parsed as Record<string, unknown>;
      } catch {
        // the STEP is what matters; a report that cannot be read leaves the record's figures empty
      }
      return { kind: 'converted', bytes: Buffer.from(response.data as ArrayBuffer), report };
    } catch (error: any) {
      const status: number | undefined = error?.response?.status;
      if (status === 501 || status === 404) return { kind: 'no_reader' };
      if (status && FILE_PROBLEM_STATUSES.has(status)) return { kind: 'refused', reason: refusalOf(error.response.data) ?? `the CAD engine answered ${status}` };
      throw error;
    }
  }

  private async stepFiles(row: CadUploadRow, bytes: Buffer): Promise<{ files: StepFile[]; skipped: { path: string; reason: string }[]; converted: ConvertedFile[] }> {
    if (!isZipName(row.file_name)) {
      if (!isParasolidName(row.file_name)) return { files: [{ name: row.file_name, bytes }], skipped: [], converted: [] };
      const made = await this.fromParasolid(row.file_name, bytes);
      if (made.kind === 'no_reader') {
        throw new PermanentFailure('parasolid_no_reader', `${row.file_name} is a Parasolid file, and this installation's CAD engine cannot read one yet. Export the part as STEP (AP242) and upload that.`);
      }
      if (made.kind === 'refused') throw new PermanentFailure('parasolid_not_converted', `${row.file_name} could not be converted from Parasolid: ${made.reason}`);
      return { files: [{ name: stepNameFor(row.file_name, new Set()), bytes: made.bytes }], skipped: [], converted: [convertedFile(row.file_name, made.report)] };
    }

    const archive = await this.expand(row.file_name, bytes);
    if (!archive.ok) throw new PermanentFailure(archive.code, archive.message);
    const skipped = [...archive.skipped];
    const files: StepFile[] = [];
    const converted: ConvertedFile[] = [];
    const notStep: string[] = []; // what the zip holds instead, for the error when it holds no STEP file
    const refused: { path: string; reason: string }[] = []; // Parasolid files the engine did not convert
    const innerOf = (path: string): string => path.slice(archive.root.length + 1);
    // The names the STEP files of the pack go under: a Parasolid file beside a STEP file of the same name keeps its own.
    const taken = new Set(archive.entries.filter((entry) => isStepName(entry.name)).map((entry) => innerOf(entry.path).toLowerCase()));
    for (const entry of archive.entries) {
      const inner = innerOf(entry.path);
      if (isStepName(entry.name)) {
        files.push({ name: inner, bytes: entry.bytes });
      } else if (isParasolidName(entry.name)) {
        const made = await this.fromParasolid(entry.name, entry.bytes);
        if (made.kind === 'converted') {
          const name = stepNameFor(inner, taken);
          taken.add(name.toLowerCase());
          files.push({ name, bytes: made.bytes });
          converted.push(convertedFile(inner, made.report));
        } else if (made.kind === 'refused') {
          skipped.push({ path: inner, reason: `a Parasolid file that could not be converted: ${made.reason}` });
          refused.push({ path: inner, reason: made.reason });
        } else {
          // an engine with no reader: the file is what it was before there was one
          skipped.push({ path: inner, reason: `a native CAD file (.${entry.name.split('.').pop()?.toLowerCase()}), not read: export it as STEP (AP242) and upload that` });
          notStep.push(inner);
        }
      } else {
        skipped.push({ path: inner, reason: skipReason(entry.name) });
        notStep.push(inner);
      }
    }
    // What was never unpacked: files of another kind (a drawing, a native CAD file), and files larger than one file may be.
    const tooLarge: string[] = [];
    for (const left of archive.unread) {
      const inner = innerOf(left.path);
      if (left.why === 'size') {
        skipped.push({ path: inner, reason: tooLargeToRead });
        tooLarge.push(inner);
      } else {
        skipped.push({ path: inner, reason: skipReason(left.name) });
        notStep.push(inner);
      }
    }
    if (files.length === 0 && tooLarge.length > 0) {
      const more = tooLarge.length > 1 ? `, and so ${tooLarge.length === 2 ? 'does 1 more file' : `do ${tooLarge.length - 1} more files`}` : '';
      throw new PermanentFailure('archive_entry_too_large', `${tooLarge[0]} expands to more than ${Math.round(MAX_CAD_FILE_BYTES / 1024 / 1024)} MB${more}.`);
    }
    if (files.length === 0 && refused.length > 0) {
      const first = refused[0]!;
      const more = refused.length > 1 ? ` (${refused.length - 1} more Parasolid ${refused.length === 2 ? 'file was' : 'files were'} not converted either.)` : '';
      throw new PermanentFailure('parasolid_not_converted', `${first.path} could not be converted from Parasolid: ${first.reason}${more}`);
    }
    if (files.length === 0) {
      const nested = archive.skipped.filter((s) => s.reason === NESTED_ARCHIVE_REASON).map((s) => s.path);
      throw new NoModelFiles(skipped, notStep, nested);
    }
    return { files, skipped, converted };
  }

  /** One call to the engine with the same files, in the same order every time (part ids start with the file's position). */
  private async callEngine(path: string, files: StepFile[], fields: Record<string, string> = {}, binary = false): Promise<unknown> {
    const form = new FormData();
    files.forEach((f, i) => form.append('files', f.bytes, { filename: wireName(i, f.name), contentType: 'application/step' }));
    for (const [name, value] of Object.entries(fields)) form.append(name, value);
    try {
      const response = await cadEngineHttp.post(`${this.engineUrl}${path}`, form, {
        timeout: ENGINE_TIMEOUT_MS,
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
        ...(binary && { responseType: 'arraybuffer' as const }),
        headers: { ...form.getHeaders(), ...(this.engineKey && { 'X-API-Key': this.engineKey }) },
      });
      return response.data;
    } catch (error: any) {
      const status: number | undefined = error?.response?.status;
      // Only a verdict on the files themselves is final. Anything else (busy, down, timeout, and 401/403/404, which mean
      // this runner is misconfigured rather than the upload bad) may pass, so another attempt or runner can succeed.
      if (status && FILE_PROBLEM_STATUSES.has(status)) {
        throw new PermanentFailure('engine_rejected', engineDetail(error.response.data) ?? `cad-engine answered ${status}${bodyExcerpt(error.response.data)}`);
      }
      throw error;
    }
  }

  private async analyse(files: StepFile[]): Promise<AssemblyReport> {
    try {
      return restoreFileNames(parseAssemblyReport(await this.callEngine('/analyze/assembly', files)), files);
    } catch (error) {
      if (error instanceof PermanentFailure || !(error instanceof Error) || !/outside its assembly contract/.test(error.message)) throw error;
      throw new PermanentFailure('invalid_engine_result', error.message);
    }
  }

  /**
   * A STEP file of its own for every part that exists only inside an assembly file: definition id -> bytes. The parts are exported in
   * batches (EXPORT_BATCH), so one large assembly is not one all-or-nothing archive. A batch the archive limits refuse is exported again
   * a part at a time, and a part whose own file is still too large to keep is left without a model (`withoutModel`, named by the part,
   * not by the engine's file name): it is created all the same, with its sizes, and the rest of the import goes on. Any other failure
   * of the engine is the attempt's, and fails it as before.
   */
  private async exportParts(files: StepFile[], definitions: string[], names: ReadonlyMap<string, string> = new Map()): Promise<{ exported: Map<string, Buffer>; withoutModel: PartWithoutModel[] }> {
    const exported = new Map<string, Buffer>();
    const withoutModel: PartWithoutModel[] = [];
    const take = async (batch: string[]): Promise<void> => {
      try {
        for (const [definition, bytes] of await this.exportBatch(files, batch)) exported.set(definition, bytes);
      } catch (error) {
        if (!(error instanceof ExportTooLarge)) throw error;
        if (batch.length > 1) {
          for (const one of batch) await take([one]);
          return;
        }
        const [definition] = batch as [string];
        const name = names.get(definition) ?? definition;
        withoutModel.push({ definition, name, reason: `Its own 3D model is too large to keep (${error.message}), so ${name} was created without one.` });
        this.logger.warn(`a part of its own was not kept: ${name} (${definition}): ${error.message}`);
      }
    };
    for (let start = 0; start < definitions.length; start += EXPORT_BATCH) await take(definitions.slice(start, start + EXPORT_BATCH));
    return { exported, withoutModel };
  }

  /** One export call for some parts: definition id -> bytes. ExportTooLarge when the answer holds a file over the limits. */
  private async exportBatch(files: StepFile[], definitions: string[]): Promise<Map<string, Buffer>> {
    const out = new Map<string, Buffer>();
    const zipBytes = Buffer.from((await this.callEngine('/assembly/parts', files, { parts: JSON.stringify(definitions) }, true)) as ArrayBuffer);
    let archive: ExpandedArchive;
    try {
      archive = await expandArchiveInWorker('parts.zip', zipBytes, CAD_ARCHIVE_LIMITS);
    } catch (error) {
      if (error instanceof PayloadTooLargeException) throw new ExportTooLarge(error.message);
      throw error;
    }
    if (!archive.ok) {
      if (archive.code === 'archive_entry_too_large' || archive.code === 'archive_too_large') throw new ExportTooLarge(`over ${Math.round(MAX_CAD_FILE_BYTES / 1024 / 1024)} MB`);
      throw new Error(`cad-engine returned an unreadable parts archive: ${archive.message}`);
    }
    const byName = new Map(archive.entries.map((e) => [e.name, e.bytes]));
    for (const definition of definitions) {
      const bytes = byName.get(partFileName(definition));
      if (!bytes) throw new Error(`cad-engine did not return part ${definition}`);
      out.set(definition, bytes);
    }
    return out;
  }

  /**
   * All or nothing: every item is recorded as it is created, and a failure removes all of them again. `drawings` are the pack's
   * own, each attached to the part it is paired with as that part's 2D file; a drawing that cannot be attached never fails an item.
   */
  private async createItems(row: CadUploadRow, items: PlannedItem[], files: StepFile[], exported: Map<string, Buffer>, drawings: PackDrawing[] = []): Promise<PlacedItem[]> {
    const bytesOf = new Map(files.map((f) => [f.name, f.bytes]));
    const drawingOf = this.drawings.byLine(drawings, items);
    // The drawings' parses run a few at once before the parts are made, so making each part does not wait on its drawing's parse.
    const firstLine = new Map<PackDrawing, string>();
    for (const item of items) { const d = drawingOf.get(item.key); if (d && !firstLine.has(d)) firstLine.set(d, item.partNumber); }
    await this.drawings.parseAll(row, [...firstLine].map(([drawing, partNumber]) => ({ drawing, partNumber })));
    const idByKey = new Map<string, string>();
    const storedPaths = new Map<string, string>(); // one stored object per distinct part: every node of it points at the same file
    const created: string[] = [];
    const placed: PlacedItem[] = [];
    try {
      for (const item of items) {
        const dto = {
          bomId: row.bom_id,
          name: item.name,
          partNumber: item.partNumber,
          description: `Imported from ${row.file_name}`,
          itemType: item.itemType,
          parentItemId: item.parentKey ? idByKey.get(item.parentKey) : undefined,
          quantity: item.quantity,
          unitCost: 0,
          unit: 'pcs',
          ...item.measured,
        } as CreateBOMItemDto;
        const made = await this.bomItems.createForUpload(dto, row.created_by, row.organization_id);
        idByKey.set(item.key, made.id);
        created.push(made.id);
        placed.push({ id: made.id, definition: item.definition });
        await this.saveCreated(row.id, created); // survives a crash: the retry removes exactly these

        const own = item.ownFile ? bytesOf.get(item.ownFile) : undefined;
        const bytes = own ?? (item.definition ? exported.get(item.definition) : undefined);
        if (item.ownFile && !bytes) throw new Error(`no bytes for ${item.ownFile}, which the engine reported as a part of its own`);
        if (bytes) {
          const partKey = item.ownFile ?? item.definition ?? item.key;
          let path = storedPaths.get(partKey);
          if (!path) {
            const fileName = item.ownFile ? (item.ownFile.split('/').pop() ?? item.ownFile) : `${item.name.replace(/[^\w.-]+/g, '_')}.step`;
            const uploaded = await this.files.uploadFile(
              { fieldname: 'file3d', originalname: fileName, encoding: '7bit', mimetype: 'application/octet-stream', size: bytes.length, buffer: bytes },
              '3d',
              row.created_by,
              row.project_id ?? '',
              made.id,
            );
            path = uploaded.storagePath;
            storedPaths.set(partKey, path);
          }
          await this.bomItems.setFile3dPathForUpload(made.id, path);
        }
        const drawing = drawingOf.get(item.key);
        if (drawing) await this.drawings.attach(row, drawing, { id: made.id, partNumber: item.partNumber });
      }
    } catch (error) {
      await this.removeItems(created);
      await this.saveCreated(row.id, []);
      throw error;
    }
    return placed;
  }

  /** Removes items, then their stored files (model, drawing) nothing references any more; a file that will not delete is logged, never allowed to block the cleanup. */
  private async removeItems(ids: string[]): Promise<void> {
    const paths = await this.bomItems.deleteItemsForUpload(ids);
    await this.files.removeUnreferencedFiles(paths).catch((error: unknown) => {
      this.logger.warn(`could not remove stored files: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  private async saveCreated(id: string, ids: string[]): Promise<void> {
    const { error } = await this.admin.from('cad_uploads').update({ created_item_ids: ids }).eq('id', id);
    if (error) throw new Error(`could not record the created items: ${error.message}`);
  }

  private async fail(row: CadUploadRow, error: unknown, materializing = false): Promise<CadUploadOutcome> {
    const permanent = error instanceof PermanentFailure;
    const detail = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    const retry = !permanent && (materializing ? row.materialize_attempts : row.attempts) < MAX_ATTEMPTS;
    this.logger.warn(`CAD upload ${row.id} ${retry ? 'will be retried' : 'failed'}: ${detail}`);
    const { error: writeError } = await this.admin
      .from('cad_uploads')
      .update(
        retry
          ? { status: materializing ? 'analysed' : 'queued', error_detail: detail }
          : { status: 'failed', error_code: permanent ? error.code : 'processing_failed', error_detail: detail, finished_at: new Date().toISOString() },
      )
      .eq('id', row.id);
    if (writeError) this.logger.error(`could not record the failure of CAD upload ${row.id}: ${writeError.message}`);
    if (!retry) {
      await this.audit.recordBestEffort({
        action: 'upload.failed',
        targetType: 'cad_upload',
        targetId: row.id,
        organizationId: row.organization_id,
        outcome: 'error',
        actor: { kind: 'system' },
        meta: { fileName: row.file_name, errorCode: permanent ? error.code : 'processing_failed' },
      });
    }
    return retry ? 'retry' : 'error';
  }
}
