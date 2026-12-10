import { createHash } from 'node:crypto';

import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';

import { CadUploadRunner } from './cad-upload-runner';
import { CAD_BUCKET, rustCoreAnalyses, type CadUploadRow } from './cad-upload.types';
import { checkUpload, type UploadKind } from './check-upload';
import { isDrawingsOnlyPack, type CadUploadDrawingRow } from './pack-drawings.service';
import { AuditService } from '../../common/audit/audit.service';
import { DatabaseService } from '../../common/database/database.service';
import { OBJECT_STORE, type ObjectStore } from '../../common/storage/object-store';
import { BOMItemsService } from '../bom-items/bom-items.service';


export interface NewUpload {
  fileName: string;
  bytes: Buffer;
  /** The BOM it goes in. Left out for a held upload (`held`): read first, put in a BOM when it is approved. */
  bomId?: string;
  /** Read before it is put in a BOM (migration 1170): analysed, then held until `approve` names its BOM. */
  held?: boolean;
  userId: string;
  organizationId: string;
  token: string;
}

/** How many of an upload's item ids are looked up at once (a long id list would make the request line too long). */
const ITEM_CHECK_BATCH = 200;

/** Where an upload starts: in the analyser's queue, or, for a pack of drawings alone under the Rust core, past it (`startOf`). */
type UploadStart = { status: 'queued' } | { status: 'analysed'; result: { drawingsOnly: true } };

/**
 * Where a new or retried upload starts. It is queued for the analyser, with one exception. With the Rust core the analyser is
 * `cad-runner`, which reads every queued upload and refuses a zip that holds no STEP file. A zip of drawings alone is no failure:
 * its drawings are kept with the parts its BOM already has, and that is done by this backend's own runner. So such a zip is not
 * queued for the Rust core. It starts at `analysed`, the state this backend's runner claims, marked as what it is
 * (CadUploadRunner.materialize). Without the Rust core the runner here reads every queued upload itself and finds this out then,
 * so nothing is looked at in the request.
 */
function startOf(kind: UploadKind, bytes: Buffer): UploadStart {
  return rustCoreAnalyses() && kind === 'zip' && isDrawingsOnlyPack(bytes) ? { status: 'analysed', result: { drawingsOnly: true } } : { status: 'queued' };
}

// The API half of ZIP / STEP assembly upload: store the bytes, queue one row, never parse CAD. The runner does the rest.
/** The extension the original is stored under: what it is, so the stored object is never a Parasolid file or a mesh named .step. */
function storedExtension(kind: UploadKind, fileName: string): string {
  if (kind === 'zip') return 'zip';
  if (kind === 'parasolid') return /\.x_b$/i.test(fileName) ? 'x_b' : 'x_t';
  if (kind === 'stl') return 'stl';
  return 'step';
}

@Injectable()
export class CadUploadsService {
  private readonly logger = new Logger(CadUploadsService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly bomItems: BOMItemsService,
    private readonly runner: CadUploadRunner,
    private readonly audit: AuditService,
    @Inject(OBJECT_STORE) private readonly objects: ObjectStore,
  ) {}

  /** `duplicate` is true when these exact bytes were already uploaded to this BOM (the existing upload is returned). */
  async create(input: NewUpload): Promise<{ upload: CadUploadRow; duplicate: boolean }> {
    const result = await this.storeAndQueue(input);
    // A repeat of an upload already on record adds nothing to the trail; a new or retried one does.
    if (!result.duplicate) {
      await this.audit.recordBestEffort({
        action: 'upload.created',
        targetType: 'cad_upload',
        targetId: result.upload.id,
        organizationId: input.organizationId,
        meta: { fileName: input.fileName, sizeBytes: input.bytes.length },
      });
    }
    return result;
  }

  private async storeAndQueue(input: NewUpload): Promise<{ upload: CadUploadRow; duplicate: boolean }> {
    const check = checkUpload(input.fileName, input.bytes);
    if (!check.ok) throw new BadRequestException({ code: check.code, message: check.message });
    if (input.held) return this.storeHeld(input, check.kind);
    if (!input.bomId) throw new BadRequestException({ code: 'no_bom', message: 'bomId is required.' });
    const bomId = input.bomId;

    // Row-level security decides whether this user can see the BOM; everything after runs as the service.
    const projectId = await this.bomItems.getProjectIdForBOM(bomId, input.userId, input.token);

    const admin = this.database.getPrivilegedClient('cad-upload: store the uploaded file and queue its job after an RLS check of the BOM');
    const sha256 = createHash('sha256').update(input.bytes).digest('hex');
    const storagePath = `cad-uploads/${input.organizationId}/${sha256}.${storedExtension(check.kind, input.fileName)}`;

    // The same bytes again must cost nothing: check for them BEFORE touching storage (a repeat used to re-upload the whole file).
    const existing = await this.find(admin, bomId, sha256);
    if (existing && (await this.isRepeat(admin, existing))) return { upload: existing, duplicate: true };

    // New, failed earlier, or finished but with every item since deleted. Only an upload whose original is still stored can be retried without sending the bytes again.
    if (!existing || existing.source_deleted_at) await this.objects.put(CAD_BUCKET, storagePath, input.bytes, { upsert: true });

    const start = startOf(check.kind, input.bytes);
    if (existing) return { upload: await this.requeue(admin, existing.id, start), duplicate: false };

    const inserted = await admin
      .from('cad_uploads')
      .insert({
        organization_id: input.organizationId,
        created_by: input.userId,
        bom_id: bomId,
        project_id: projectId,
        file_name: input.fileName,
        sha256,
        size_bytes: input.bytes.length,
        storage_path: storagePath,
        ...(start.status === 'analysed' ? start : {}),
      })
      .select('*')
      .single();
    if (!inserted.error) {
      this.runner.wake(); // the runner sleeps between slow fallback polls; this starts the job now
      return { upload: inserted.data as CadUploadRow, duplicate: false };
    }
    if (inserted.error.code !== '23505') throw new Error(`Could not queue the upload: ${inserted.error.message}`);

    // Lost a race with the same upload arriving at the same moment: it is the existing row now.
    const raced = await this.find(admin, bomId, sha256);
    if (!raced) throw new Error('Could not read the existing upload');
    return (await this.isRepeat(admin, raced)) ? { upload: raced, duplicate: true } : { upload: await this.requeue(admin, raced.id, start), duplicate: false };
  }

  /**
   * A held upload: stored and queued with no BOM, to be read before anything is created. The same bytes dropped again by the same
   * person, while their earlier one still waits for its approval, are that upload (one reading, not two).
   */
  private async storeHeld(input: NewUpload, kind: UploadKind): Promise<{ upload: CadUploadRow; duplicate: boolean }> {
    const admin = this.database.getPrivilegedClient('cad-upload: store a held upload of the caller and queue its reading');
    const sha256 = createHash('sha256').update(input.bytes).digest('hex');
    const waiting = await admin.from('cad_uploads').select('*')
      .eq('created_by', input.userId).eq('organization_id', input.organizationId).eq('sha256', sha256).eq('held', true).is('approved_at', null)
      .neq('status', 'failed').order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (waiting.error) throw new Error(`Could not look up the upload: ${waiting.error.message}`);
    if (waiting.data) return { upload: waiting.data as CadUploadRow, duplicate: true };

    const storagePath = `cad-uploads/${input.organizationId}/${sha256}.${storedExtension(kind, input.fileName)}`;
    await this.objects.put(CAD_BUCKET, storagePath, input.bytes, { upsert: true });
    const inserted = await admin.from('cad_uploads').insert({
      organization_id: input.organizationId, created_by: input.userId, bom_id: null, project_id: null, held: true,
      file_name: input.fileName, sha256, size_bytes: input.bytes.length, storage_path: storagePath,
    }).select('*').single();
    if (inserted.error) throw new Error(`Could not queue the upload: ${inserted.error.message}`);
    this.runner.wake();
    return { upload: inserted.data as CadUploadRow, duplicate: false };
  }

  /**
   * "Create project": a held upload is put in its BOM, and its items are created from what its reading stored (no second analysis).
   * Only the person who dropped it approves it, into a BOM they can see; the same file already imported into that BOM is refused, as
   * a second upload of it there would be. Approving before the reading is done is fine: the items follow as soon as it is.
   */
  async approve(id: string, bomId: string, userId: string, token: string): Promise<CadUploadRow> {
    const upload = await this.get(id, token);
    if (!upload.held || upload.created_by !== userId) throw new NotFoundException(`Upload ${id} not found`);
    if (upload.approved_at) {
      if (upload.bom_id === bomId) return upload;     // asked again (a retried request): the same approval
      throw new ConflictException({ code: 'upload_already_approved', message: 'This upload was already put in another BOM.' });
    }
    if (upload.status === 'failed') throw new ConflictException({ code: 'upload_failed', message: upload.error_detail ?? 'This upload could not be read. Drop the file again.' });
    const projectId = await this.bomItems.getProjectIdForBOM(bomId, userId, token);   // row-level security: a BOM the caller can see

    const admin = this.database.getPrivilegedClient('cad-upload: approve a held upload of the caller into a BOM they can see');
    const already = await this.find(admin, bomId, upload.sha256);
    if (already) throw new ConflictException({ code: 'upload_already_in_bom', message: 'This file is already imported into that BOM.' });
    const approved = await admin.from('cad_uploads')
      .update({ bom_id: bomId, project_id: projectId, approved_at: new Date().toISOString() })
      .eq('id', id).is('approved_at', null).select('*').maybeSingle();
    if (approved.error) {
      if (approved.error.code === '23505') throw new ConflictException({ code: 'upload_already_in_bom', message: 'This file is already imported into that BOM.' });
      throw new Error(`Could not approve the upload: ${approved.error.message}`);
    }
    if (!approved.data) return this.get(id, token);      // approved at the same moment by another request
    this.runner.wake();
    await this.audit.recordBestEffort({ action: 'upload.approved', targetType: 'cad_upload', targetId: id, organizationId: upload.organization_id, meta: { fileName: upload.file_name, bomId } });
    return approved.data as CadUploadRow;
  }

  /** Read as the user, so row-level security keeps other organizations' uploads invisible. */
  async get(id: string, token: string): Promise<CadUploadRow> {
    const { data, error } = await this.database.getUserClient(token).from('cad_uploads').select('*').eq('id', id).maybeSingle();
    if (error) throw new Error(`Could not read the upload: ${error.message}`);
    if (!data) throw new NotFoundException(`Upload ${id} not found`);
    return data as CadUploadRow;
  }

  /**
   * The drawings found in an upload's pack, each with the part it is kept with or why it is with none (migration 1176). Read as
   * the user, like the upload itself. They are an addition to an upload: when they cannot be read the upload is still answered,
   * without them.
   */
  async drawings(id: string, token: string): Promise<CadUploadDrawingRow[]> {
    const { data, error } = await this.database.getUserClient(token).from('cad_upload_drawings').select('*').eq('upload_id', id).order('path', { ascending: true });
    if (error) {
      this.logger.warn(`The drawings of upload ${id} could not be read: ${error.message}`);
      return [];
    }
    return data as CadUploadDrawingRow[];
  }

  private async find(admin: ReturnType<DatabaseService['getPrivilegedClient']>, bomId: string, sha256: string): Promise<CadUploadRow | null> {
    const { data, error } = await admin.from('cad_uploads').select('*').eq('bom_id', bomId).eq('sha256', sha256).maybeSingle();
    if (error) throw new Error(`Could not look up the upload: ${error.message}`);
    return (data as CadUploadRow | null) ?? null;
  }

  /**
   * Whether these bytes, arriving again, add nothing: the upload is still being processed, or it finished and what it created is still in the BOM.
   * A failed upload is retried, and so is a finished one whose items have all been deleted since: the file is wanted in the BOM again, and
   * answering "already uploaded" would show the result of items that no longer exist.
   */
  private async isRepeat(admin: ReturnType<DatabaseService['getPrivilegedClient']>, upload: CadUploadRow): Promise<boolean> {
    if (upload.status === 'failed') return false;
    if (upload.status !== 'done') return true;
    return this.anyItemLeft(admin, upload.created_item_ids);
  }

  private async anyItemLeft(admin: ReturnType<DatabaseService['getPrivilegedClient']>, ids: string[]): Promise<boolean> {
    for (let i = 0; i < ids.length; i += ITEM_CHECK_BATCH) {
      const { data, error } = await admin.from('bom_items').select('id').in('id', ids.slice(i, i + ITEM_CHECK_BATCH)).limit(1);
      if (error) throw new Error(`Could not check the items of the earlier upload: ${error.message}`);
      if (data && data.length > 0) return true;
    }
    return false;
  }

  /** Uploading the same file again after a failure (or after its items were deleted) is a request to import it again, from where such an upload starts. */
  private async requeue(admin: ReturnType<DatabaseService['getPrivilegedClient']>, id: string, start: UploadStart): Promise<CadUploadRow> {
    const retried = await admin
      .from('cad_uploads')
      .update({ ...start, attempts: 0, materialize_attempts: 0, error_code: null, error_detail: null, finished_at: null, source_deleted_at: null })
      .eq('id', id)
      .select('*')
      .single();
    if (retried.error) throw new Error(`Could not requeue the upload: ${retried.error.message}`);
    this.runner.wake();
    return retried.data as CadUploadRow;
  }
}
