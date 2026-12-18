import { CASTING_SOURCE_COLUMNS, castingSourcePath } from './casting-source';
import { createHash } from 'node:crypto';

import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { AuditService } from '../../common/audit/audit.service';
import { DatabaseService } from '../../common/database/database.service';
import { OBJECT_STORE, type ObjectStore } from '../../common/storage/object-store';
import { CastingAnalysisRunner } from './casting-analysis-runner';
import {
  fingerprintOf,
  parseFingerprint,
  type GeometryFingerprint,
} from './geometry-fingerprint';
import { overrideBinding, type OverrideBinding } from './override-binding';
import { meshKey, meshNames } from './casting-meshes';
import {
  CASTING_SCHEMA_VERSION,
  CASTING_SOURCE_BUCKET,
  CASTING_WORKER_VERSION,
  configForAxis,
  configHash,
  type CastingAnalysisRow,
  type DrawAxis,
  isDrawAxis,
} from './casting-analysis.types';

type AdminClient = ReturnType<DatabaseService['getPrivilegedClient']>;

export interface DrawDirectionView {
  axis: DrawAxis | null;
  declaredAxis: DrawAxis | null;
  reason: string | null;
  setBy: string | null;
  setAt: string | null;
  status: OverrideBinding['state'] | null;
  notice: string | null;
}

const NO_DRAW_DIRECTION: DrawDirectionView = {
  axis: null,
  declaredAxis: null,
  reason: null,
  setBy: null,
  setAt: null,
  status: null,
  notice: null,
};

export interface CastingRequest {
  bomItemId: string;
  userId: string;
  organizationId: string;
  token: string;
}

const MESH_URL_SECONDS = 300;

export const REQUEUE_COOLDOWN_MS = 60_000;

function failedRecently(row: CastingAnalysisRow, now: number = Date.now()): boolean {
  if (!row.finished_at) return false;
  const finished = Date.parse(row.finished_at);
  return Number.isFinite(finished) && now - finished < REQUEUE_COOLDOWN_MS;
}

@Injectable()
export class SandCastingService {
  constructor(
    private readonly database: DatabaseService,
    private readonly runner: CastingAnalysisRunner,
    private readonly audit: AuditService,
    @Inject(OBJECT_STORE) private readonly objects: ObjectStore,
  ) {}

  async request(
    input: CastingRequest,
  ): Promise<{ analysis: CastingAnalysisRow; reused: boolean }> {
    const item = await this.readItem(input.bomItemId, input.token, input.organizationId);
    const sourcePath = castingSourcePath(item);
    if (!sourcePath)
      throw new UnprocessableEntityException({
        code: 'no_cad_file',
        message: 'This BOM item has no 3D file to analyse.',
      });
    const bytes = await this.objects.get(CASTING_SOURCE_BUCKET, sourcePath);
    if (!bytes)
      throw new ConflictException({
        code: 'cad_file_missing',
        message: 'The stored 3D file of this BOM item could not be read.',
      });

    const config = configForAxis(
      (await this.drawDirection(input.bomItemId, input.token, sourcePath)).axis,
    );
    const key = {
      input_sha256: createHash('sha256').update(bytes).digest('hex'),
      worker_version: CASTING_WORKER_VERSION,
      schema_version: CASTING_SCHEMA_VERSION,
      config_hash: configHash(config),
      config,
    };
    const admin = this.admin();

    const result = await this.queueOrReuse(admin, input, {
      ...key,
      source_path: sourcePath,
    });
    if (!result.reused || result.created) {
      await this.audit.recordBestEffort({
        action: 'casting_analysis.requested',
        targetType: 'casting_analysis',
        targetId: result.analysis.id,
        organizationId: input.organizationId,
        meta: {
          bomItemId: input.bomItemId,
          reused: result.reused,
          drawDirection: config.drawDirection,
        },
      });
    }
    return { analysis: result.analysis, reused: result.reused };
  }

  private async queueOrReuse(
    admin: AdminClient,
    input: CastingRequest,
    key: Pick<
      CastingAnalysisRow,
      | 'input_sha256'
      | 'worker_version'
      | 'schema_version'
      | 'config_hash'
      | 'config'
      | 'source_path'
    >,
  ): Promise<{ analysis: CastingAnalysisRow; reused: boolean; created: boolean }> {
    const existing = await this.find(admin, input.bomItemId, key);
    if (existing && existing.status !== 'failed') {
      if (existing.source_path !== key.source_path) {
        const moved = await admin
          .from('casting_analyses')
          .update({ source_path: key.source_path })
          .eq('id', existing.id)
          .select('*')
          .single();
        if (!moved.error)
          return {
            analysis: moved.data as CastingAnalysisRow,
            reused: true,
            created: false,
          };
      }
      return { analysis: existing, reused: true, created: false };
    }
    if (existing && failedRecently(existing))
      return { analysis: existing, reused: true, created: false };
    if (existing)
      return {
        analysis: await this.requeue(admin, existing.id),
        reused: false,
        created: false,
      };

    const done = await this.findFinished(admin, input.organizationId, key);
    const base = {
      organization_id: input.organizationId,
      bom_item_id: input.bomItemId,
      requested_by: input.userId,
      ...key,
    };
    const row = done
      ? {
          ...base,
          status: done.status,
          result: done.result,
          output_prefix: done.output_prefix,
          finished_at: new Date().toISOString(),
        }
      : base;
    const inserted = await admin
      .from('casting_analyses')
      .insert(row)
      .select('*')
      .single();
    if (!inserted.error) {
      if (!done) this.runner.wake();
      return {
        analysis: inserted.data as CastingAnalysisRow,
        reused: Boolean(done),
        created: true,
      };
    }
    if (inserted.error.code !== '23505')
      throw new Error(`Could not queue the casting analysis: ${inserted.error.message}`);

    const raced = await this.find(admin, input.bomItemId, key);
    if (!raced) throw new Error('Could not read the existing casting analysis');
    return { analysis: raced, reused: true, created: false };
  }

  async get(id: string, token: string): Promise<CastingAnalysisRow> {
    const { data, error } = await this.database
      .getUserClient(token)
      .from('casting_analyses')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(`Could not read the casting analysis: ${error.message}`);
    if (!data) throw new NotFoundException(`Casting analysis ${id} not found`);
    return data as CastingAnalysisRow;
  }

  async latestResult(
    bomItemId: string,
    sourcePath: string | null,
    token: string,
  ): Promise<{ result: unknown; workerVersion: string } | null> {
    if (!sourcePath) return null;
    const config = configForAxis(
      (await this.drawDirection(bomItemId, token, sourcePath)).axis,
    );
    const { data, error } = await this.database
      .getUserClient(token)
      .from('casting_analyses')
      .select('result, worker_version')
      .eq('bom_item_id', bomItemId)
      .eq('source_path', sourcePath)
      .eq('worker_version', CASTING_WORKER_VERSION)
      .eq('schema_version', CASTING_SCHEMA_VERSION)
      .eq('config_hash', configHash(config))
      .in('status', ['succeeded', 'partial'])
      .order('created_at', { ascending: false })
      .limit(1);
    if (error || !data || data.length === 0) return null;
    const row = data[0] as { result: unknown; worker_version: string };
    return row.result == null
      ? null
      : { result: row.result, workerVersion: row.worker_version };
  }

  async currentStatuses(
    bomItemId: string,
    sourcePath: string | null,
    token: string,
  ): Promise<string[]> {
    if (!sourcePath) return [];
    const config = configForAxis(
      (await this.drawDirection(bomItemId, token, sourcePath)).axis,
    );
    const { data, error } = await this.database
      .getUserClient(token)
      .from('casting_analyses')
      .select('status')
      .eq('bom_item_id', bomItemId)
      .eq('source_path', sourcePath)
      .eq('worker_version', CASTING_WORKER_VERSION)
      .eq('schema_version', CASTING_SCHEMA_VERSION)
      .eq('config_hash', configHash(config));
    if (error)
      throw new Error(`Could not read the casting analysis status: ${error.message}`);
    return ((data ?? []) as { status: string }[]).map((r) => r.status);
  }

  async meshUrl(
    id: string,
    name: string,
    token: string,
  ): Promise<{ name: string; url: string; expiresInSeconds: number }> {
    const analysis = await this.get(id, token);
    const notFound = () =>
      new NotFoundException({
        code: 'mesh_not_found',
        message: 'This analysis has no such 3D file.',
      });
    if (!analysis.output_prefix || !meshNames(analysis.result).includes(name))
      throw notFound();
    const key = meshKey(analysis.output_prefix, name);
    if (!(await this.objects.exists(CASTING_SOURCE_BUCKET, key))) throw notFound();
    return {
      name,
      url: await this.objects.signedGetUrl(CASTING_SOURCE_BUCKET, key, MESH_URL_SECONDS),
      expiresInSeconds: MESH_URL_SECONDS,
    };
  }

  private admin(): AdminClient {
    return this.database.getPrivilegedClient(
      'casting analysis: queue and read analyses and store the draw-direction override after an RLS check of the BOM item',
    );
  }

  async drawDirection(
    bomItemId: string,
    token: string,
    knownPath?: string | null,
  ): Promise<DrawDirectionView> {
    const { data, error } = await this.database
      .getUserClient(token)
      .from('casting_draw_directions')
      .select('axis, reason, set_by, set_at, source_path, geometry')
      .eq('bom_item_id', bomItemId)
      .maybeSingle();
    if (error) throw new Error(`Could not read the draw direction: ${error.message}`);
    const row = data as {
      axis: unknown;
      reason: string;
      set_by: string;
      set_at: string;
      source_path: string | null;
      geometry: unknown;
    } | null;
    if (!row || !isDrawAxis(row.axis)) return NO_DRAW_DIRECTION;
    const currentPath =
      knownPath !== undefined ? knownPath : await this.currentFilePath(bomItemId, token);
    const replaced = currentPath != null && row.source_path !== currentPath;
    const current =
      replaced && row.geometry != null
        ? await this.automaticGeometry(bomItemId, currentPath, token)
        : null;
    const binding = overrideBinding({
      override: { sourcePath: row.source_path, geometry: parseFingerprint(row.geometry) },
      currentPath,
      current,
    });
    return {
      axis: binding.state === 'in_force' ? row.axis : null,
      declaredAxis: row.axis,
      reason: row.reason,
      setBy: row.set_by,
      setAt: row.set_at,
      status: binding.state,
      notice: binding.notice,
    };
  }

  private async currentFilePath(
    bomItemId: string,
    token: string,
  ): Promise<string | null> {
    return castingSourcePath(await this.readItem(bomItemId, token));
  }

  private async automaticGeometry(
    bomItemId: string,
    path: string,
    token: string,
  ): Promise<GeometryFingerprint | null> {
    const { data, error } = await this.database
      .getUserClient(token)
      .from('casting_analyses')
      .select('result')
      .eq('bom_item_id', bomItemId)
      .eq('source_path', path)
      .eq('config_hash', configHash(configForAxis(null)))
      .in('status', ['succeeded', 'partial'])
      .order('created_at', { ascending: false })
      .limit(1);
    if (error || !data || data.length === 0) return null;
    return fingerprintOf((data[0] as { result: unknown }).result);
  }

  async setDrawDirection(
    input: CastingRequest,
    axis: DrawAxis,
    reason: string,
  ): Promise<{
    drawDirection: DrawDirectionView;
    analysis: CastingAnalysisRow;
    reused: boolean;
  }> {
    const item = await this.readItem(input.bomItemId, input.token, input.organizationId);
    const sourcePath = castingSourcePath(item);
    const previous = await this.drawDirection(input.bomItemId, input.token, sourcePath);
    const geometry = sourcePath
      ? await this.automaticGeometry(input.bomItemId, sourcePath, input.token)
      : null;
    const { error } = await this.admin().from('casting_draw_directions').upsert(
      {
        bom_item_id: input.bomItemId,
        organization_id: input.organizationId,
        axis,
        reason: reason.trim(),
        set_by: input.userId,
        set_at: new Date().toISOString(),
        source_path: sourcePath,
        geometry,
      },
      { onConflict: 'bom_item_id' },
    );
    if (error) throw new Error(`Could not store the draw direction: ${error.message}`);
    await this.audit.recordBestEffort({
      action: 'casting_draw_direction.set',
      targetType: 'bom_item',
      targetId: input.bomItemId,
      organizationId: input.organizationId,
      meta: { axis, reason: reason.trim(), previousAxis: previous.declaredAxis },
    });
    const requested = await this.request(input);
    return {
      drawDirection: await this.drawDirection(input.bomItemId, input.token, sourcePath),
      ...requested,
    };
  }

  async clearDrawDirection(input: CastingRequest): Promise<{
    drawDirection: DrawDirectionView;
    analysis: CastingAnalysisRow;
    reused: boolean;
  }> {
    const sourcePath = castingSourcePath(
      await this.readItem(input.bomItemId, input.token, input.organizationId),
    );
    const previous = await this.drawDirection(input.bomItemId, input.token, sourcePath);
    const { error } = await this.admin()
      .from('casting_draw_directions')
      .delete()
      .eq('bom_item_id', input.bomItemId);
    if (error) throw new Error(`Could not remove the draw direction: ${error.message}`);
    if (previous.declaredAxis) {
      await this.audit.recordBestEffort({
        action: 'casting_draw_direction.cleared',
        targetType: 'bom_item',
        targetId: input.bomItemId,
        organizationId: input.organizationId,
        meta: { previousAxis: previous.declaredAxis, previousReason: previous.reason },
      });
    }
    const requested = await this.request(input);
    return {
      drawDirection: await this.drawDirection(input.bomItemId, input.token, sourcePath),
      ...requested,
    };
  }

  async listForItem(bomItemId: string, token: string): Promise<CastingAnalysisRow[]> {
    const { data, error } = await this.database
      .getUserClient(token)
      .from('casting_analyses')
      .select('*')
      .eq('bom_item_id', bomItemId)
      .order('created_at', { ascending: false });
    if (error) throw new Error(`Could not list the casting analyses: ${error.message}`);
    return (data ?? []) as CastingAnalysisRow[];
  }

  private async readItem(
    bomItemId: string,
    token: string,
    organizationId?: string,
  ): Promise<{ id: string; file_3d_path: string | null; file_step_path: string | null }> {
    const { data, error } = await this.database
      .getUserClient(token)
      .from('bom_items')
      .select(`id, organization_id, ${CASTING_SOURCE_COLUMNS}`)
      .eq('id', bomItemId)
      .maybeSingle();
    if (error) throw new Error(`Could not read the BOM item: ${error.message}`);
    const owner = (data as { organization_id?: string | null } | null)?.organization_id;
    if (!data || (organizationId && owner && owner !== organizationId))
      throw new NotFoundException(`BOM item ${bomItemId} not found`);
    return data as {
      id: string;
      file_3d_path: string | null;
      file_step_path: string | null;
    };
  }

  private async find(
    admin: AdminClient,
    bomItemId: string,
    key: Pick<
      CastingAnalysisRow,
      'input_sha256' | 'worker_version' | 'schema_version' | 'config_hash'
    >,
  ): Promise<CastingAnalysisRow | null> {
    const { data, error } = await admin
      .from('casting_analyses')
      .select('*')
      .eq('bom_item_id', bomItemId)
      .eq('input_sha256', key.input_sha256)
      .eq('worker_version', key.worker_version)
      .eq('schema_version', key.schema_version)
      .eq('config_hash', key.config_hash)
      .maybeSingle();
    if (error)
      throw new Error(`Could not look up the casting analysis: ${error.message}`);
    return (data as CastingAnalysisRow | null) ?? null;
  }

  private async findFinished(
    admin: AdminClient,
    organizationId: string,
    key: Pick<
      CastingAnalysisRow,
      'input_sha256' | 'worker_version' | 'schema_version' | 'config_hash'
    >,
  ): Promise<CastingAnalysisRow | null> {
    const { data, error } = await admin
      .from('casting_analyses')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('input_sha256', key.input_sha256)
      .eq('worker_version', key.worker_version)
      .eq('schema_version', key.schema_version)
      .eq('config_hash', key.config_hash)
      .in('status', ['succeeded', 'partial'])
      .limit(1);
    if (error)
      throw new Error(`Could not look up a finished casting analysis: ${error.message}`);
    return ((data as CastingAnalysisRow[] | null) ?? [])[0] ?? null;
  }

  private async requeue(admin: AdminClient, id: string): Promise<CastingAnalysisRow> {
    const retried = await admin
      .from('casting_analyses')
      .update({
        status: 'queued',
        attempts: 0,
        error_code: null,
        error_detail: null,
        finished_at: null,
      })
      .eq('id', id)
      .select('*')
      .single();
    if (retried.error)
      throw new Error(`Could not requeue the casting analysis: ${retried.error.message}`);
    this.runner.wake();
    return retried.data as CastingAnalysisRow;
  }
}
