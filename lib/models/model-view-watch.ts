/**
 * Keeps the rows of a list up to date while their 3D models are being prepared on the server.
 *
 * A part stored a moment ago shows its CAD file and has no picture yet; seconds later the server has made its mesh and its picture.
 * Each such row on screen says so here (watch), and one loop asks the server about all of them together every few seconds and puts
 * what changed into the lists already in memory. So a row takes its picture the moment it is ready, and the list itself (every row,
 * every picture: megabytes for a large bill of material) is never read again for it. The loop runs only while a row is waiting.
 */
import { pollDelay } from '@/lib/api/poll-backoff';

/** What a list shows of one part's 3D model (backend ModelViewDto). */
export interface ModelViewRow {
  id: string;
  file3dPath: string | null;
  fileStepPath: string | null;
  thumbnailUrl: string | null;
}

/** A row of a list, as far as its model goes. */
export interface ListedModel {
  id: string;
  file3dPath?: string | undefined;
  fileStepPath?: string | undefined;
  thumbnailUrl?: string | undefined;
}

/**
 * The list with the server's rows put in. A row is replaced only when its shown file or its picture changed, and the list itself
 * only when a row was: the same array comes back when there is nothing new, so nothing is drawn again for nothing. Pure.
 */
export function mergeModelViews<T extends ListedModel>(items: readonly T[], rows: readonly ModelViewRow[]): readonly T[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  let changed = false;
  const merged = items.map((item) => {
    const row = byId.get(item.id);
    if (!row) return item;
    const file3dPath = row.file3dPath ?? undefined, fileStepPath = row.fileStepPath ?? undefined, thumbnailUrl = row.thumbnailUrl ?? undefined;
    if (item.file3dPath === file3dPath && item.fileStepPath === fileStepPath && item.thumbnailUrl === thumbnailUrl) return item;
    changed = true;
    // an absent value is left out rather than set to undefined, as the list's own rows have it
    const { file3dPath: _shown, fileStepPath: _analysed, thumbnailUrl: _picture, ...rest } = item;
    return {
      ...rest,
      ...(file3dPath !== undefined ? { file3dPath } : {}),
      ...(fileStepPath !== undefined ? { fileStepPath } : {}),
      ...(thumbnailUrl !== undefined ? { thumbnailUrl } : {}),
    } as T;
  });
  return changed ? merged : items;
}

/** The most ids one call asks about (the server's limit). */
export const WATCH_BATCH = 100;
const WATCH_EVERY_MS = 4_000;

export interface WatcherDeps {
  /** The server's rows for these parts; null when it could not be read. */
  fetchViews: (ids: string[]) => Promise<ModelViewRow[] | null>;
  /** Puts the rows into the lists in memory. */
  apply: (rows: ModelViewRow[]) => void;
  schedule?: (run: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
}

export class ModelViewWatcher {
  private readonly watched = new Map<string, number>();
  private handle: unknown = null;
  private failures = 0;
  private readonly schedule: NonNullable<WatcherDeps['schedule']>;
  private readonly cancel: NonNullable<WatcherDeps['cancel']>;

  constructor(private readonly deps: WatcherDeps) {
    this.schedule = deps.schedule ?? ((run, ms) => setTimeout(run, ms));
    this.cancel = deps.cancel ?? ((handle) => { clearTimeout(handle as ReturnType<typeof setTimeout>); });
  }

  /** A row whose model is being prepared is on screen. Returns the function that says it no longer is. */
  watch(itemId: string): () => void {
    this.watched.set(itemId, (this.watched.get(itemId) ?? 0) + 1);
    if (this.handle === null) this.handle = this.schedule(() => void this.tick(), WATCH_EVERY_MS);
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      const left = (this.watched.get(itemId) ?? 1) - 1;
      if (left > 0) this.watched.set(itemId, left);
      else this.watched.delete(itemId);
      if (this.watched.size === 0 && this.handle !== null) {
        this.cancel(this.handle);
        this.handle = null;
      }
    };
  }

  get size(): number {
    return this.watched.size;
  }

  private async tick(): Promise<void> {
    this.handle = null;
    const ids = [...this.watched.keys()].slice(0, WATCH_BATCH);
    if (ids.length === 0) return;
    let failed = false;
    try {
      const rows = await this.deps.fetchViews(ids);
      if (rows) this.deps.apply(rows);
      else failed = true;
    } catch {
      failed = true;
    }
    this.failures = failed ? this.failures + 1 : 0;
    // a row may have stopped waiting while the server was asked; another may have started
    if (this.watched.size > 0 && this.handle === null) this.handle = this.schedule(() => void this.tick(), pollDelay(WATCH_EVERY_MS, failed, this.failures));
  }
}
