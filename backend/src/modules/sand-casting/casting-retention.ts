import { CASTING_SOURCE_COLUMNS, castingSourcePath } from './casting-source';
import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';

import { AuditService } from '../../common/audit/audit.service';
import { DatabaseService } from '../../common/database/database.service';
import { OBJECT_STORE, type ObjectStore } from '../../common/storage/object-store';
import { CASTING_SOURCE_BUCKET, CASTING_WORKER_VERSION } from './casting-analysis.types';

const POLL_MS = 6 * 60 * 60 * 1000;
const BATCH = 200;

export interface RetentionRow {
  id: string;
  status: string;
  finished_at: string | null;
  worker_version: string;
  source_path: string | null;
  output_prefix: string | null;
  bom_item_id: string;
  organization_id: string;
}

export function prunable(
  rows: readonly RetentionRow[],
  currentFileOf: ReadonlyMap<string, string | null>,
  cutoff: Date,
  currentWorker: string,
): string[] {
  return rows
    .filter((r) => {
      if (r.status === 'queued' || r.status === 'running') return false;
      if (!r.finished_at || new Date(r.finished_at).getTime() >= cutoff.getTime())
        return false;
      if (r.status === 'failed') return true;
      if (r.worker_version !== currentWorker) return true;
      return (
        currentFileOf.has(r.bom_item_id) &&
        currentFileOf.get(r.bom_item_id) !== r.source_path
      );
    })
    .map((r) => r.id);
}

export function retentionDays(value: string | undefined): number | null {
  const n = Number(value);
  return value != null && value.trim() !== '' && Number.isInteger(n) && n > 0 ? n : null;
}

@Injectable()
export class CastingRetention implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CastingRetention.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
    @Inject(OBJECT_STORE) private readonly objects: ObjectStore,
  ) {}

  private get admin() {
    return this.database.getPrivilegedClient(
      'casting retention: remove old, superseded or failed casting analyses and the files nothing else points at',
    );
  }

  onModuleInit(): void {
    const days = retentionDays(process.env.CASTING_RETENTION_DAYS);
    if (days == null) {
      this.logger.log(
        'casting retention is off (CASTING_RETENTION_DAYS is not set): analyses and their files are kept',
      );
      return;
    }
    this.timer = setInterval(
      () =>
        void this.run(days).catch((e: unknown) =>
          this.logger.error(`casting retention failed: ${String(e)}`),
        ),
      POLL_MS,
    );
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  async run(
    days: number,
    now: Date = new Date(),
  ): Promise<{ rows: number; files: number }> {
    const cutoff = new Date(now.getTime() - days * 86_400_000);
    const admin = this.admin;
    const { data, error } = await admin
      .from('casting_analyses')
      .select(
        'id, status, finished_at, worker_version, source_path, output_prefix, bom_item_id, organization_id',
      )
      .in('status', ['succeeded', 'partial', 'failed'])
      .lt('finished_at', cutoff.toISOString())
      .order('finished_at', { ascending: true })
      .limit(BATCH);
    if (error) throw new Error(`could not read the casting analyses: ${error.message}`);
    const rows = (data ?? []) as RetentionRow[];
    if (rows.length === 0) return { rows: 0, files: 0 };

    const itemIds = [...new Set(rows.map((r) => r.bom_item_id))];
    const items = await admin
      .from('bom_items')
      .select(`id, ${CASTING_SOURCE_COLUMNS}`)
      .in('id', itemIds);
    if (items.error)
      throw new Error(`could not read the BOM items: ${items.error.message}`);
    const currentFile = new Map(
      (
        (items.data ?? []) as Array<{
          id: string;
          file_3d_path: string | null;
          file_step_path: string | null;
        }>
      ).map((i) => [i.id, castingSourcePath(i)]),
    );

    const ids = prunable(rows, currentFile, cutoff, CASTING_WORKER_VERSION);
    if (ids.length === 0) return { rows: 0, files: 0 };
    const gone = await admin.from('casting_analyses').delete().in('id', ids);
    if (gone.error)
      throw new Error(`could not remove the casting analyses: ${gone.error.message}`);

    const removed = rows.filter((r) => ids.includes(r.id));
    const filesOf = new Map<string, number>();
    const prefixes = new Map<string, string>();
    for (const r of removed)
      if (r.output_prefix) prefixes.set(r.output_prefix, r.organization_id);
    for (const [prefix, organization] of prefixes) {
      const still = await admin
        .from('casting_analyses')
        .select('id', { count: 'exact', head: true })
        .eq('output_prefix', prefix);
      if (still.error || (still.count ?? 1) > 0) continue;
      filesOf.set(
        organization,
        (filesOf.get(organization) ?? 0) + (await this.removeTree(prefix)),
      );
    }
    const files = [...filesOf.values()].reduce((a, b) => a + b, 0);
    this.logger.log(
      `casting retention: removed ${ids.length} analyses and ${files} files older than ${days} days`,
    );
    for (const organization of new Set(removed.map((r) => r.organization_id))) {
      await this.audit.recordBestEffort({
        action: 'casting_retention.pruned',
        targetType: 'casting_analysis',
        targetId: removed.find((r) => r.organization_id === organization)!.id,
        organizationId: organization,
        actor: { kind: 'system' },
        meta: {
          rows: removed.filter((r) => r.organization_id === organization).length,
          files: filesOf.get(organization) ?? 0,
          days,
        },
      });
    }
    return { rows: ids.length, files };
  }

  private async removeTree(prefix: string): Promise<number> {
    const keys: string[] = [];
    for (const name of await this.objects.list(CASTING_SOURCE_BUCKET, prefix)) {
      if (name.includes('.')) keys.push(`${prefix}/${name}`);
      else
        for (const inner of await this.objects.list(
          CASTING_SOURCE_BUCKET,
          `${prefix}/${name}`,
        ))
          keys.push(`${prefix}/${name}/${inner}`);
    }
    if (keys.length > 0) await this.objects.remove(CASTING_SOURCE_BUCKET, keys);
    return keys.length;
  }
}
