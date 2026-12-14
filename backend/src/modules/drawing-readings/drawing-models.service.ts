import { BadRequestException, ConflictException, HttpException, Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { isAxiosError } from 'axios';

import { unreadSheets, type DrawingDocument } from './drawing-document';
import { DRAWING_INTERPRETER_VERSION, type DrawingInterpretation, type ReadSheet } from './drawing-interpretation';
import { DrawingInterpretationService } from './drawing-interpretation.service';
import {
  BUILD_STALE_MS, DRAWING_MODEL_COLUMNS, buildRefusal, builtStatus, drawingModelView, stepFileName, unitsConfirmed,
  type DrawingModelRow, type DrawingModelStatus, type DrawingModelView, type EngineBuild,
} from './drawing-model';
import { geometryStateOf, type AdoptedBuild, type GeometryState } from './geometry-state';
import type { AiCaller } from '../../common/ai/ai-budget.service';
import { AuditService } from '../../common/audit/audit.service';
import { DatabaseService } from '../../common/database/database.service';
import { DEFAULT_CAD_ENGINE_URL } from '../../common/engine-urls';
import { cadEngineHttp } from '../../common/resilience/engine-http';
import { BOMItemsService } from '../bom-items/bom-items.service';
import type { BOMItemResponseDto } from '../bom-items/dto/bom-item-response.dto';
import { AnalysisRunService } from '../bom-items/services/analysis-run.service';
import { FileStorageService } from '../bom-items/services/file-storage.service';
import { MaterialResolutionService } from '../bom-items/services/material-resolution.service';
import { ModelPreviewsService, type ModelPreview } from '../model-previews/model-previews.service';

/** How long the engine may take to build a body and measure it against its sheet: a plate of a few hundred holes takes about a minute. */
const BUILD_TIMEOUT_MS = 10 * 60 * 1000;
/** The sheet sent with the build: a dense sheet's strokes are a few megabytes of JSON. */
const MAX_BODY_BYTES = 200 * 1024 * 1024;

type Caller = AiCaller & { organizationId: string };

/** The drawing's unit as the audit keeps it with a build, an approval and an adoption. */
function unitsMeta(row: Pick<DrawingModelRow, 'verification'>): { unit: string | null; unitStatus: string | null; unitConverted: boolean; unitConfirmed: boolean } {
  const units = row.verification?.units;
  return { unit: units?.unit ?? null, unitStatus: units?.status ?? null, unitConverted: units?.converted === true, unitConfirmed: unitsConfirmed(units) };
}

/** The drawing's sheets as the audit keeps them with a build: how many the file has, and how many of them nothing was checked against. */
function sheetsMeta(document: DrawingDocument | null | undefined, unread: number[] | null): { pages: number | null; unreadSheets: number | null } {
  return { pages: document?.pageCount ?? null, unreadSheets: unread ? unread.length : null };
}

/**
 * A part's solid built from its vector PDF drawing (drawing-model.ts): the sheet read and interpreted (stage 2, one AI call from the
 * caller's budget), the body built and measured against the sheet by the cad-engine (stages 3 and 4), one drawing_models row per build.
 *
 * A build runs after the request that starts it has answered (a minute or two); the pages read the part's latest build until it is done.
 * A `verified` solid becomes the part's 3D model at once and the part is analysed and costed again from it; a `needs_review` one only
 * when an engineer approves it (audited). Until then the part keeps its drawing-measured cost: nothing here changes that path.
 *
 * The drawing's unit travels with the solid: the engine's unit record is kept in the build's verification, answered with every read of
 * the build, and written into the audit of the build, the approval and the adoption. No solid is adopted without an approval unless
 * its unit is confirmed (drawing-model.ts unitsConfirmed), whatever status it carries.
 *
 * Every page of the drawing file is classed first (drawing-document.ts) and the record is kept with the build, whatever becomes of it.
 * A solid is built from one sheet: when the file has other sheets that are not blank, it is held for an engineer.
 */
@Injectable()
export class DrawingModelsService {
  private readonly logger = new Logger(DrawingModelsService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly items: BOMItemsService,
    private readonly files: FileStorageService,
    private readonly interpretations: DrawingInterpretationService,
    private readonly materials: MaterialResolutionService,
    private readonly analysisRuns: AnalysisRunService,
    private readonly audit: AuditService,
    private readonly previews: ModelPreviewsService,
  ) {}

  /** The part's latest build, or null when none was ever started. */
  async latest(id: string, caller: Caller): Promise<DrawingModelView | null> {
    const item = await this.items.findOne(id, caller.userId, caller.accessToken); // a part of another organization is "not found"
    const row = await this.latestRow(id, caller.accessToken);
    return row ? this.view(row, item, caller) : null;
  }

  /**
   * Where the part's geometry comes from (geometry-state.ts): its own model, a solid built from its drawing with how that solid was
   * validated, or its drawing alone. Read from the part's files and its adopted builds, as the caller.
   */
  async geometryOf(id: string, caller: Pick<Caller, 'userId' | 'accessToken'>): Promise<GeometryState> {
    const item = await this.items.findOne(id, caller.userId, caller.accessToken); // a part of another organization is "not found"
    const { data, error } = await this.database.getUserClient(caller.accessToken).from('drawing_models')
      .select('id, status, drawing_path, builder_version, verifier_version, verification, step_path, approved_by, approved_at, adopted_at')
      .eq('bom_item_id', id).not('adopted_at', 'is', null);
    if (error) throw new InternalServerErrorException('The part\'s solids from its drawing could not be read.');
    const adopted = (data ?? []) as unknown as AdoptedBuild[];
    return geometryStateOf(item, adopted, await this.approverNames(adopted, caller.accessToken));
  }

  /** The display names of the people who approved these builds. A name that cannot be read is left out: the state then says "an engineer". */
  private async approverNames(adopted: readonly AdoptedBuild[], token: string): Promise<Map<string, string>> {
    const ids = [...new Set(adopted.flatMap(row => (row.approved_by ? [row.approved_by] : [])))];
    if (ids.length === 0) return new Map();
    const { data, error } = await this.database.getUserClient(token).from('user_profiles').select('user_id, display_name').in('user_id', ids);
    if (error) return new Map();
    return new Map(((data ?? []) as Array<{ user_id: string; display_name: string | null }>).flatMap(p => (p.display_name ? [[p.user_id, p.display_name] as const] : [])));
  }

  /** Starts a build of the part's solid from its stored drawing; answers at once with the build `building`. */
  async build(id: string, caller: Caller): Promise<DrawingModelView> {
    const item = await this.items.findOne(id, caller.userId, caller.accessToken);
    const refused = buildRefusal(item, await this.adoptedSteps(id, caller.accessToken));
    if (refused) throw new BadRequestException(refused);
    const last = await this.latestRow(id, caller.accessToken);
    if (last?.status === 'building' && Date.now() - Date.parse(last.created_at) <= BUILD_STALE_MS) {
      throw new ConflictException('A solid is already being built from this part\'s drawing.');
    }
    const { data, error } = await this.writer().from('drawing_models').insert({
      bom_item_id: id, organization_id: caller.organizationId, status: 'building', drawing_path: item.file2dPath, created_by: caller.userId,
    }).select(DRAWING_MODEL_COLUMNS).single();
    if (error || !data) throw new InternalServerErrorException('The build could not be started.');
    const row = data as unknown as DrawingModelRow;
    void this.run(row, item, caller).catch(failure => this.logger.error(`Drawing model ${row.id}: ${failure instanceof Error ? failure.message : failure}`));
    return this.view(row, item, caller);
  }

  /** An engineer's approval of the part's latest `needs_review` solid: it becomes the part's 3D model, and the part is costed from it. */
  async approve(id: string, caller: Caller): Promise<DrawingModelView> {
    const item = await this.items.findOne(id, caller.userId, caller.accessToken);
    const row = await this.latestRow(id, caller.accessToken);
    if (!row || row.status !== 'needs_review' || !row.step_path) throw new BadRequestException('There is no solid built from this part\'s drawing waiting for review.');
    if (row.drawing_path !== item.file2dPath) throw new BadRequestException('The part has a newer drawing than this solid was built from: build it again.');
    if (row.approved_at) return this.view(row, item, caller);
    const { data, error } = await this.writer().from('drawing_models')
      .update({ approved_by: caller.userId, approved_at: new Date().toISOString() })
      .eq('id', row.id).is('approved_at', null).select(DRAWING_MODEL_COLUMNS).single();
    if (error || !data) throw new InternalServerErrorException('The approval could not be kept.');
    await this.audit.record({
      action: 'drawing_model.approved', targetType: 'bom_item', targetId: id, organizationId: caller.organizationId, actor: { kind: 'user', userId: caller.userId },
      meta: { drawingModelId: row.id, mismatches: row.verification?.mismatches?.length ?? 0, review: row.interpretation?.review.length ?? 0, ...unitsMeta(row) },
    });
    const adopted = await this.adopt(data as unknown as DrawingModelRow, item, caller);
    return this.view(adopted, await this.items.findOne(id, caller.userId, caller.accessToken), caller);
  }

  // ── the build ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async run(row: DrawingModelRow, item: BOMItemResponseDto, caller: Caller): Promise<void> {
    let status: DrawingModelStatus = 'failed';
    let reason: string | null = 'The solid could not be built: build it again.';
    // What each page of the file is: kept with the build whatever becomes of it, also when a later stage fails.
    let document: DrawingDocument | null = null;
    try {
      const pdf = await this.files.download(item.file2dPath!);
      if (!pdf) return void (await this.finish(row, caller, { status: 'failed', reason: "This part's drawing is not in file storage. Upload it again on the part." }));

      document = await this.interpretations.documentOf(pdf);
      const { result, sheet } = await this.interpretations.interpretSheet({ buffer: pdf }, caller);
      if (result.status === 'not_vector' || !sheet) {
        status = 'not_vector';
        return void (await this.finish(row, caller, { document, status, reason: result.status === 'not_vector' ? result.reason : 'The drawing could not be read.', sheet_version: result.status === 'not_vector' ? result.sheetVersion : null }));
      }
      const interpretation = result.interpretation;
      const versions = { document, sheet_version: sheet.version, interpreter: DRAWING_INTERPRETER_VERSION, interpretation_model: result.model, interpretation };
      if (!interpretation.isPartDrawing) {
        status = 'not_built';
        return void (await this.finish(row, caller, { ...versions, status, reason: 'The drawing is not the drawing of one part.' }));
      }

      const density = item.materialGrade ? await this.materials.resolveDensityKgM3(caller.accessToken, item.materialGrade, item.familyClassification ?? 'unknown') : null;
      const built = await this.engineBuild(sheet, interpretation, item.name, density ? density / 1000 : null);
      if ('refused' in built) {
        status = 'not_built';
        return void (await this.finish(row, caller, { ...versions, status, reason: built.refused }));
      }

      const projectId = await this.items.getProjectIdForBOM(item.bomId, caller.userId, caller.accessToken);
      const step = Buffer.from(built.stepBase64, 'base64');
      const stored = await this.files.uploadFile(
        { fieldname: 'file3d', originalname: stepFileName(item.name), encoding: '7bit', mimetype: 'application/step', size: step.length, buffer: step },
        '3d', caller.userId, projectId, item.id,
      );
      // Its mesh is made now, by the queue that prepares every stored model, so the solid can be looked at as soon as it is done.
      void this.preview(stored.storagePath, caller);
      // The solid is built from one sheet: the file's other sheets that are not blank were checked against nothing.
      const unread = unreadSheets(document, sheet.pages);
      const judged = builtStatus(built, interpretation, unread);
      status = judged.status;
      reason = judged.reason;
      const done = await this.finish(row, caller, {
        ...versions, status, reason, builder_version: built.version, verifier_version: built.verification.version ?? null,
        verification: built.verification, evidence: built.coordinates, flags: built.flags, measured: built.measured, step_path: stored.storagePath,
      }, unread);
      // A verified solid is the part's model at once, if the part still has the drawing it was built from and no model of its own.
      // Its unit must be confirmed in the record that was kept: a solid of the wrong size is wrong for every consumer after this line.
      if (done.status === 'verified' && unitsConfirmed(done.verification?.units)) {
        const now = await this.items.findOne(item.id, caller.userId, caller.accessToken);
        if (now.file2dPath === row.drawing_path && !buildRefusal(now, await this.adoptedSteps(item.id, caller.accessToken))) await this.adopt(done, now, caller);
      }
    } catch (failure) {
      this.logger.warn(`Drawing model ${row.id} failed: ${failure instanceof Error ? failure.message : failure}`);
      // A refusal the caller can act on (the AI budget spent, files not to be sent to the AI) is said as it is.
      if (failure instanceof HttpException && failure.getStatus() < 500) reason = failure.message;
      await this.finish(row, caller, { status: 'failed', reason, ...(document ? { document } : {}) }).catch(() => undefined);
    }
  }

  /** POST /drawing/build; a body the drawing does not give is the engine's own sentence (422). */
  private async engineBuild(sheet: ReadSheet, interpretation: DrawingInterpretation, name: string, densityGCm3: number | null): Promise<EngineBuild | { refused: string }> {
    const key = process.env.CAD_ENGINE_API_KEY || '';
    try {
      const response = await cadEngineHttp.post<EngineBuild>(
        `${process.env.CAD_ENGINE_URL || DEFAULT_CAD_ENGINE_URL}/drawing/build`,
        { sheet, interpretation, name: name || 'part', ...(densityGCm3 ? { densityGCm3 } : {}) },
        {
          headers: { 'Content-Type': 'application/json', ...(key && { 'X-API-Key': key }) },
          timeout: BUILD_TIMEOUT_MS, maxBodyLength: MAX_BODY_BYTES, maxContentLength: MAX_BODY_BYTES,
        },
      );
      return response.data;
    } catch (error) {
      if (isAxiosError(error) && error.response?.status === 422) {
        const detail = (error.response.data as { detail?: unknown } | undefined)?.detail;
        return { refused: typeof detail === 'string' && detail ? detail : 'The drawing does not give a body that can be built.' };
      }
      throw error;
    }
  }

  private async finish(row: DrawingModelRow, caller: Caller, patch: Record<string, unknown>, unread: number[] | null = null): Promise<DrawingModelRow> {
    const { data, error } = await this.writer().from('drawing_models').update({ ...patch, finished_at: new Date().toISOString() })
      .eq('id', row.id).select(DRAWING_MODEL_COLUMNS).single();
    if (error || !data) throw new InternalServerErrorException('The build could not be kept.');
    await this.audit.recordBestEffort({
      action: 'drawing_model.built', targetType: 'bom_item', targetId: row.bom_item_id, organizationId: caller.organizationId, actor: { kind: 'user', userId: caller.userId },
      meta: {
        drawingModelId: row.id, status: String(patch.status), builder: (patch.builder_version as string | undefined) ?? null, verifier: (patch.verifier_version as string | undefined) ?? null,
        ...unitsMeta(data as unknown as DrawingModelRow), ...sheetsMeta(patch.document as DrawingDocument | null | undefined, unread),
      },
    });
    return data as unknown as DrawingModelRow;
  }

  /** The solid becomes the part's 3D model: its preview is made by the model preview queue, and the part is analysed and costed again. */
  private async adopt(row: DrawingModelRow, item: BOMItemResponseDto, caller: Caller): Promise<DrawingModelRow> {
    await this.items.update(item.id, { file3dPath: row.step_path!, fileStepPath: row.step_path! }, caller.userId, caller.accessToken);
    const { data, error } = await this.writer().from('drawing_models').update({ adopted_at: new Date().toISOString() })
      .eq('id', row.id).select(DRAWING_MODEL_COLUMNS).single();
    if (error || !data) throw new InternalServerErrorException('The solid was set as the part\'s model, but that could not be recorded.');
    await this.audit.recordBestEffort({
      action: 'drawing_model.adopted', targetType: 'bom_item', targetId: item.id, organizationId: caller.organizationId, actor: { kind: 'user', userId: caller.userId },
      meta: { drawingModelId: row.id, status: row.status, approved: !!row.approved_at, ...unitsMeta(row) },
    });
    await this.analysisRuns.start({ bomItemId: item.id, userId: caller.userId, organizationId: caller.organizationId, token: caller.accessToken });
    return data as unknown as DrawingModelRow;
  }

  // ── reads ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async latestRow(id: string, token: string): Promise<DrawingModelRow | null> {
    const { data, error } = await this.database.getUserClient(token).from('drawing_models').select(DRAWING_MODEL_COLUMNS)
      .eq('bom_item_id', id).order('created_at', { ascending: false }).limit(1);
    if (error) throw new InternalServerErrorException('The part\'s solids from its drawing could not be read.');
    return ((data ?? []) as unknown as DrawingModelRow[])[0] ?? null;
  }

  private async adoptedSteps(id: string, token: string): Promise<string[]> {
    const { data, error } = await this.database.getUserClient(token).from('drawing_models').select('step_path')
      .eq('bom_item_id', id).not('adopted_at', 'is', null);
    if (error) throw new InternalServerErrorException('The part\'s solids from its drawing could not be read.');
    return ((data ?? []) as Array<{ step_path: string | null }>).flatMap(r => (r.step_path ? [r.step_path] : []));
  }

  /** Read only after the part was read as the caller (row-level security): the links are to that part's own solid. */
  private async view(row: DrawingModelRow, item: BOMItemResponseDto, caller: Caller): Promise<DrawingModelView> {
    if (!row.step_path) return drawingModelView(row, item, { stepUrl: null, preview: null });
    const [stepUrl, preview] = await Promise.all([
      // the record is still worth showing without a link: both are asked for again with the next read
      this.files.getSignedUrl(row.step_path).catch(() => null),
      this.preview(row.step_path, caller),
    ]);
    return drawingModelView(row, item, { stepUrl, preview });
  }

  /** The solid's preview, asked for (queued, or moved to the front) as a viewer of a part's own model asks for it. */
  private async preview(stepPath: string, caller: Caller): Promise<ModelPreview> {
    try {
      return await this.previews.ofFile(stepPath, caller.organizationId, caller.userId);
    } catch (failure) {
      this.logger.warn(`The preview of ${stepPath} could not be asked for: ${failure instanceof Error ? failure.message : failure}`);
      return { status: 'preparing' };
    }
  }

  private writer() {
    return this.database.getPrivilegedClient('drawing models: keep a solid built from a part\'s drawing after an RLS check of the BOM item');
  }
}

