import { Injectable } from '@nestjs/common';

import { DatabaseService } from '../../common/database/database.service';

import type { CostInputs } from './cost-change';

export interface Checkpoint {
  id: string;
  bomItemId: string;
  createdBy: string;
  createdAt: string;
  summary: string;
  revisionBefore: number;
  /** Null until the change it was taken for has been applied. */
  revisionAfter: number | null;
  snapshot: CostInputs;
  restoredAt: string | null;
}

interface Row {
  id: string; bom_item_id: string; created_by: string; created_at: string; summary: string; revision_before: number; revision_after: number | null;
  snapshot: CostInputs; restored_at: string | null;
}

const COLUMNS = 'id, bom_item_id, created_by, created_at, summary, revision_before, revision_after, snapshot, restored_at';
const KEPT = 20;
const KEPT_DAYS = 30;
const view = (r: Row): Checkpoint => ({
  id: r.id, bomItemId: r.bom_item_id, createdBy: r.created_by, createdAt: r.created_at, summary: r.summary, revisionBefore: r.revision_before,
  revisionAfter: r.revision_after, snapshot: r.snapshot, restoredAt: r.restored_at,
});

/**
 * The checkpoints of the cost workspace (migration 1167). Reads go through the caller's client, so row-level security limits them to
 * the caller's organization. Writes use the service role, and are only made after the BOM item was read as the caller.
 */
@Injectable()
export class CheckpointStore {
  constructor(private readonly database: DatabaseService) {}

  private admin() {
    return this.database.getPrivilegedClient('cost studio: keep and mark a checkpoint of a part\'s cost inputs after an RLS check of the BOM item');
  }

  /** Keeps the inputs as they are before a change, and drops the part's checkpoints that are no longer kept. */
  async insert(input: { bomItemId: string; organizationId: string; userId: string; summary: string; revisionBefore: number; snapshot: CostInputs }): Promise<string> {
    const { data, error } = await this.admin().from('cost_studio_checkpoints').insert({
      bom_item_id: input.bomItemId, organization_id: input.organizationId, created_by: input.userId, summary: input.summary.trim().slice(0, 500),
      revision_before: input.revisionBefore, snapshot: input.snapshot,
    }).select('id').single();
    if (error || !data) throw new Error(`Could not keep the checkpoint: ${error?.message ?? 'no row'}`);
    await this.prune(input.bomItemId);
    return (data as { id: string }).id;
  }

  /** The change the checkpoint was taken for is applied: the revision it led to. */
  async finish(id: string, revisionAfter: number): Promise<void> {
    const { error } = await this.admin().from('cost_studio_checkpoints').update({ revision_after: revisionAfter }).eq('id', id);
    if (error) throw new Error(`Could not finish the checkpoint: ${error.message}`);
  }

  /** The change failed and its inputs were put back: there is nothing to undo, so the checkpoint is not kept. */
  async discard(id: string): Promise<void> {
    const { error } = await this.admin().from('cost_studio_checkpoints').delete().eq('id', id);
    if (error) throw new Error(`Could not drop the checkpoint: ${error.message}`);
  }

  async get(id: string, token: string): Promise<Checkpoint | null> {
    const { data, error } = await this.database.getUserClient(token).from('cost_studio_checkpoints').select(COLUMNS).eq('id', id).maybeSingle();
    if (error) throw new Error(`Could not read the checkpoint: ${error.message}`);
    return data ? view(data as Row) : null;
  }

  /** The part's checkpoints, the newest first. */
  async list(bomItemId: string, token: string): Promise<Checkpoint[]> {
    const { data, error } = await this.database.getUserClient(token).from('cost_studio_checkpoints').select(COLUMNS).eq('bom_item_id', bomItemId)
      .order('created_at', { ascending: false }).limit(KEPT);
    if (error) throw new Error(`Could not read the checkpoints: ${error.message}`);
    return ((data ?? []) as Row[]).map(view);
  }

  /** A checkpoint was restored: it and every later one of the part are undone, as their changes are no longer in the part. */
  async markRestoredFrom(bomItemId: string, createdAt: string, userId: string): Promise<void> {
    const { error } = await this.admin().from('cost_studio_checkpoints').update({ restored_at: new Date().toISOString(), restored_by: userId })
      .eq('bom_item_id', bomItemId).gte('created_at', createdAt).is('restored_at', null);
    if (error) throw new Error(`Could not mark the checkpoint restored: ${error.message}`);
  }

  /** Keeps the newest checkpoints of a part, and none older than the kept days. */
  private async prune(bomItemId: string): Promise<void> {
    const admin = this.admin();
    const cutoff = new Date(Date.now() - KEPT_DAYS * 24 * 3600 * 1000).toISOString();
    await admin.from('cost_studio_checkpoints').delete().eq('bom_item_id', bomItemId).lt('created_at', cutoff);
    const { data } = await admin.from('cost_studio_checkpoints').select('id').eq('bom_item_id', bomItemId).order('created_at', { ascending: false }).range(KEPT, KEPT + 200);
    const old = ((data ?? []) as { id: string }[]).map(r => r.id);
    if (old.length > 0) await admin.from('cost_studio_checkpoints').delete().in('id', old);
  }
}
