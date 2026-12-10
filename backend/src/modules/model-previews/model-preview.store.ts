import { Injectable } from '@nestjs/common';

import { DatabaseService } from '../../common/database/database.service';

import type { ModelPreviewRow, PreviewFailure } from './model-preview';

/** The longest a runner may hold a row before another takes it: longer than the slowest attempt (engine call, uploads, picture). */
export const STALE_SECONDS = 900;
/** A row whose runner died is taken again this often before it is closed as crashed. */
export const MAX_CLAIMS = 3;

/**
 * The model_previews table and its functions (migration 1171). Every call here is the backend's own: the queue is worked by a
 * background runner with no user session, and a person's request reads the row of a file only after the part showing that file
 * was read as that person, under row-level security.
 */
@Injectable()
export class ModelPreviewStore {
  constructor(private readonly database: DatabaseService) {}

  private get admin() {
    return this.database.getPrivilegedClient('model previews: the queue that prepares stored 3D models for viewing');
  }

  /** Queues what is missing and brings the parts up to date with what is ready. Returns how many previews it queued. */
  async sync(): Promise<number> {
    const { data, error } = await this.admin.rpc('sync_model_previews');
    if (error) throw new Error(`could not sync model previews: ${error.message}`);
    return Number(data ?? 0);
  }

  async claimNext(): Promise<ModelPreviewRow | null> {
    const { data, error } = await this.admin.rpc('claim_next_model_preview', { p_stale_seconds: STALE_SECONDS, p_max_attempts: MAX_CLAIMS });
    if (error) throw new Error(`could not claim a model preview: ${error.message}`);
    return (data as ModelPreviewRow[] | null)?.[0] ?? null;
  }

  /** False when the row was no longer this runner's (it went stale and was taken again). */
  async finish(sourcePath: string, made: { meshPath: string; posterPath: string | null; thumbnail: string | null; triangles: number | null }): Promise<boolean> {
    const { data, error } = await this.admin.rpc('finish_model_preview', {
      p_source_path: sourcePath, p_mesh_path: made.meshPath, p_poster_path: made.posterPath, p_thumbnail: made.thumbnail, p_triangles: made.triangles,
    });
    if (error) throw new Error(`could not finish the model preview: ${error.message}`);
    return data === true;
  }

  async fail(sourcePath: string, failure: PreviewFailure): Promise<void> {
    const { error } = await this.admin.rpc('fail_model_preview', {
      p_source_path: sourcePath, p_code: failure.code, p_detail: failure.detail, p_retry_in_seconds: failure.retryInSeconds,
    });
    if (error) throw new Error(`could not record the failed model preview: ${error.message}`);
  }

  /**
   * The BOM lines that show a file holding no shape under an assembly become specification lines with no 3D model (migration 1242,
   * mark_shapeless_bom_lines): an NX specification item imported before the import knew them. Returns how many lines changed.
   */
  async markShapelessLines(sourcePath: string): Promise<number> {
    const { data, error } = await this.admin.rpc('mark_shapeless_bom_lines', { p_source_path: sourcePath });
    if (error) throw new Error(`could not mark the lines of a model with no shape: ${error.message}`);
    return Number(data ?? 0);
  }

  /** The row that covers a shown file: the preview made from it, or the preview whose mesh it is. */
  async find(shownPath: string): Promise<ModelPreviewRow | null> {
    const bySource = await this.admin.from('model_previews').select('*').eq('source_path', shownPath).limit(1);
    if (bySource.error) throw new Error(`could not read the model preview: ${bySource.error.message}`);
    const own = (bySource.data as ModelPreviewRow[] | null)?.[0];
    if (own) return own;
    const byMesh = await this.admin.from('model_previews').select('*').eq('mesh_path', shownPath).order('created_at').limit(1);
    if (byMesh.error) throw new Error(`could not read the model preview: ${byMesh.error.message}`);
    return (byMesh.data as ModelPreviewRow[] | null)?.[0] ?? null;
  }

  /** A person is looking at the part showing this file: its preview is made sure of and moved to the front (see the migration). */
  async request(shownPath: string, organizationId: string | null, retry: boolean): Promise<ModelPreviewRow | null> {
    const { data, error } = await this.admin.rpc('request_model_preview', { p_path: shownPath, p_organization_id: organizationId, p_retry: retry });
    if (error) throw new Error(`could not request the model preview: ${error.message}`);
    return (data as ModelPreviewRow[] | null)?.[0] ?? null;
  }

  /** Previews waiting for a runner; null when it cannot be read. */
  async waitingCount(): Promise<number | null> {
    const { count, error } = await this.admin.from('model_previews').select('source_path', { count: 'exact', head: true }).in('status', ['queued', 'running']);
    return error ? null : (count ?? 0);
  }
}
