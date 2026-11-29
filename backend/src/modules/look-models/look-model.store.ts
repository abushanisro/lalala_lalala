import { Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';

import { DatabaseService } from '../../common/database/database.service';

import type { LookRow, LookStatus } from './look-model';

interface Row {
  id: string; bom_item_id: string | null; organization_id: string; created_by: string; created_at: string; status: LookStatus; provider: string;
  model: string; request_id: string | null; picture_path: string; picture_sha256: string; file_path: string | null; file_bytes: number | null;
  failure: string | null; finished_at: string | null;
}

const COLUMNS = 'id, bom_item_id, organization_id, created_by, created_at, status, provider, model, request_id, picture_path, picture_sha256, file_path, file_bytes, failure, finished_at';
const view = (r: Row): LookRow => ({
  id: r.id, bomItemId: r.bom_item_id, organizationId: r.organization_id, createdBy: r.created_by, createdAt: r.created_at, status: r.status,
  provider: r.provider, model: r.model, requestId: r.request_id, picturePath: r.picture_path, pictureSha256: r.picture_sha256, filePath: r.file_path,
  fileBytes: r.file_bytes, failure: r.failure, finishedAt: r.finished_at,
});

/** What of a part a look needs: whose it is, where its files go, and its picture. */
export interface LookPart { id: string; bomId: string; organizationId: string; picturePath: string | null }

/** The looks kept of a part, the newest first: enough to find the one shown and the newest asking. */
const KEPT_IN_VIEW = 12;
/** Postgres: a unique index refused the row. */
const UNIQUE_VIOLATION = '23505';

/**
 * The look models of parts (migration 1169). Every read and write goes through the caller's own client, so row-level security decides
 * it: a look is the caller's organization's, of a part the caller can see. Nothing here uses the service role.
 */
@Injectable()
export class LookModelStore {
  constructor(private readonly database: DatabaseService) {}

  private as(token: string) {
    return this.database.getUserClient(token).from('bom_item_look_models');
  }

  /** The part as the caller sees it (404 when it is not theirs): only what a look needs, never the part's whole record. */
  async part(bomItemId: string, token: string): Promise<LookPart> {
    const { data, error } = await this.database.getUserClient(token).from('bom_items').select('id, bom_id, organization_id, file_2d_path').eq('id', bomItemId).limit(1);
    if (error) throw new InternalServerErrorException(`Could not read the part: ${error.message}`);
    const row = (data as { id: string; bom_id: string; organization_id: string; file_2d_path: string | null }[] | null)?.[0];
    if (!row) throw new NotFoundException(`BOM item with ID ${bomItemId} not found`);
    return { id: row.id, bomId: row.bom_id, organizationId: row.organization_id, picturePath: row.file_2d_path };
  }

  /** The project a BOM belongs to: a part's files are kept under it. */
  async projectOf(bomId: string, token: string): Promise<string> {
    const { data, error } = await this.database.getUserClient(token).from('boms').select('project_id').eq('id', bomId).limit(1);
    const row = (data as { project_id: string }[] | null)?.[0];
    if (error || !row) throw new InternalServerErrorException(`Could not read the part's project: ${error?.message ?? 'no BOM'}`);
    return row.project_id;
  }

  /** A part's looks, the newest first. */
  async list(bomItemId: string, token: string): Promise<LookRow[]> {
    const { data, error } = await this.as(token).select(COLUMNS).eq('bom_item_id', bomItemId).order('created_at', { ascending: false }).limit(KEPT_IN_VIEW);
    if (error) throw new InternalServerErrorException(`Could not read the part's looks: ${error.message}`);
    return ((data ?? []) as Row[]).map(view);
  }

  /** The looks an organization asked for since a moment (the start of the day), for the day's limit. */
  async askedSince(organizationId: string, since: string, token: string): Promise<Pick<LookRow, 'status' | 'requestId'>[]> {
    const { data, error } = await this.as(token).select('status, request_id').eq('organization_id', organizationId).gte('created_at', since).limit(2_000);
    if (error) throw new InternalServerErrorException(`Could not count the day's looks: ${error.message}`);
    return ((data ?? []) as Pick<Row, 'status' | 'request_id'>[]).map(r => ({ status: r.status, requestId: r.request_id }));
  }

  /**
   * Takes the part's one place for a look being made. Null when another asking already holds it (the database allows one generating
   * look per part), so two requests arriving together pay the generator once.
   */
  async begin(input: { bomItemId: string; organizationId: string; userId: string; provider: string; model: string; picturePath: string; pictureSha256: string }, token: string): Promise<LookRow | null> {
    const { data, error } = await this.as(token).insert({
      bom_item_id: input.bomItemId, organization_id: input.organizationId, created_by: input.userId, provider: input.provider, model: input.model,
      picture_path: input.picturePath, picture_sha256: input.pictureSha256,
    }).select(COLUMNS).single();
    if (error?.code === UNIQUE_VIOLATION) return null;
    if (error || !data) throw new InternalServerErrorException(`Could not keep the look: ${error?.message ?? 'no row'}`);
    return view(data as Row);
  }

  /** The generator took the request: its own id of it, kept so a restart of the backend can still ask for the mesh. */
  async sent(id: string, requestId: string, token: string): Promise<void> {
    await this.write(id, { request_id: requestId }, token, 'generating');
  }

  /** The mesh is stored: the look is ready. False when the look was already closed by another request. */
  async finish(id: string, file: { path: string; bytes: number }, token: string): Promise<boolean> {
    return this.write(id, { status: 'ready', file_path: file.path, file_bytes: file.bytes, finished_at: new Date().toISOString() }, token, 'generating');
  }

  /** No mesh came of it. */
  async fail(id: string, failure: string, token: string): Promise<void> {
    await this.write(id, { status: 'failed', failure: failure.trim().slice(0, 300) || 'The 3D look could not be made.', finished_at: new Date().toISOString() }, token, 'generating');
  }

  /** The look's mesh was deleted: a newer look replaced it, or its part is gone. */
  async removed(id: string, token: string): Promise<void> {
    await this.write(id, { status: 'removed', file_path: null }, token, 'ready');
  }

  /** The looks of parts that are gone and still hold a place or a stored mesh, in one organization. */
  async orphans(organizationId: string, token: string): Promise<LookRow[]> {
    const { data, error } = await this.as(token).select(COLUMNS).eq('organization_id', organizationId).is('bom_item_id', null).in('status', ['ready', 'generating']).limit(50);
    if (error) throw new InternalServerErrorException(`Could not read the looks of deleted parts: ${error.message}`);
    return ((data ?? []) as Row[]).map(view);
  }

  /** A generating look of a part that is gone is closed: no mesh is fetched for a part nobody has. */
  async abandon(id: string, token: string): Promise<void> {
    await this.write(id, { status: 'failed', failure: 'The part was deleted.', finished_at: new Date().toISOString() }, token, 'generating');
  }

  /** Writes a look that is still in the state the write is for, and says whether a row was written. */
  private async write(id: string, patch: Record<string, unknown>, token: string, from: LookStatus): Promise<boolean> {
    const { data, error } = await this.as(token).update(patch).eq('id', id).eq('status', from).select('id');
    if (error) throw new InternalServerErrorException(`Could not write the look: ${error.message}`);
    return ((data ?? []) as unknown[]).length > 0;
  }
}
