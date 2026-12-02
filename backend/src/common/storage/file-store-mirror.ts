import { readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { copyObjects } from './copy-objects';
import { FolderObjectStore } from './folder-object-store';

import type { ObjectStore } from './object-store';
import type { StoredObject } from './s3-object-store';

/**
 * A mirror is a copy of every file of a store in a folder, for a backup (infra/onprem/backup.sh archives and encrypts it):
 *   files/        the files, as `<bucket>/<key>`
 *   mirror.json   what was copied, with the tag the store gave each file, so a night copies only what is new or changed
 * mirrorStore brings the folder to the store's present state; restoreMirror sends a folder back to a store.
 */
export interface ObjectLister {
  listEverything(): AsyncIterable<StoredObject>;
}

export interface MirrorSummary {
  /** Files the store holds now. */
  listed: number;
  /** New or changed since the last run: copied into the folder. */
  copied: number;
  /** Already in the folder, unchanged. */
  unchanged: number;
  /** In the folder but no longer in the store: removed from the folder (earlier archives still hold them). */
  removed: number;
  /** Could not be copied, with the reason. A mirror with failures is not a backup. */
  failed: { bucket: string; key: string; reason: string }[];
}

export interface RestoreSummary {
  /** Files in the folder. */
  found: number;
  /** Sent now (or, without `apply`, that would be sent). */
  copied: number;
  /** Already in the store with the same bytes. */
  skipped: number;
  failed: { bucket: string; key: string; reason: string }[];
}

/** `<bucket>/<key>` -> the tag and size the file had when it was copied. */
type Copied = Map<string, { etag: string; size: number }>;
const FILES = 'files';
const RECORD = 'mirror.json';
const name = (bucket: string, key: string): string => `${bucket}/${key}`;

async function readRecord(folder: string): Promise<Copied> {
  try {
    return new Map(Object.entries(JSON.parse(await readFile(path.join(folder, RECORD), 'utf8')) as Record<string, { etag: string; size: number }>));
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return new Map();
    throw error;
  }
}

/** Store to folder. Reads the store, never writes to it. */
export async function mirrorStore(options: { source: Pick<ObjectStore, 'get'> & ObjectLister; folder: string }): Promise<MirrorSummary> {
  const { source, folder } = options;
  const files = new FolderObjectStore(path.join(folder, FILES));
  const before = await readRecord(folder);
  const after: Copied = new Map();
  const summary: MirrorSummary = { listed: 0, copied: 0, unchanged: 0, removed: 0, failed: [] };

  for await (const object of source.listEverything()) {
    summary.listed += 1;
    const id = name(object.bucket, object.key);
    const known = before.get(id);
    try {
      // The store's tag changes when the bytes do. A file is trusted as unchanged only if the folder still holds it.
      if (known && object.etag !== '' && known.etag === object.etag && known.size === object.size && (await files.exists(object.bucket, object.key))) {
        after.set(id, known);
        summary.unchanged += 1;
        continue;
      }
      const bytes = await source.get(object.bucket, object.key);
      // listed a moment ago and gone now: it was deleted meanwhile, which is not a failure of the copy
      if (!bytes) continue;
      await files.put(object.bucket, object.key, bytes, { upsert: true });
      after.set(id, { etag: object.etag, size: object.size });
      summary.copied += 1;
    } catch (error) {
      if (known) after.set(id, known);
      summary.failed.push({ bucket: object.bucket, key: object.key, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  // What the store no longer holds leaves the folder too, but only after a listing that found something: a store that answers
  // "nothing" (wiped, or the wrong bucket) must never empty the one copy that is left.
  if (summary.listed > 0) {
    for (const id of [...before.keys()].filter((known) => !after.has(known))) {
      const slash = id.indexOf('/');
      await files.remove(id.slice(0, slash), [id.slice(slash + 1)]);
      summary.removed += 1;
    }
  } else {
    for (const [id, known] of before) after.set(id, known);
  }

  // The record replaces the old one in one step: a run that dies leaves the old record, and the next run copies again.
  const next = path.join(folder, `${RECORD}.next`);
  await writeFile(next, JSON.stringify(Object.fromEntries(after)));
  await rename(next, path.join(folder, RECORD));
  return summary;
}

/** Folder to store: every file under `<folder>/files`. Never deletes; a file already there with the same bytes is skipped. */
export async function restoreMirror(options: { folder: string; destination: ObjectStore; apply: boolean }): Promise<RestoreSummary> {
  const { folder, destination, apply } = options;
  const root = path.join(folder, FILES);
  const files = new FolderObjectStore(root);
  const summary: RestoreSummary = { found: 0, copied: 0, skipped: 0, failed: [] };
  const buckets = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  for (const bucket of buckets.sort()) {
    const entries = await readdir(path.join(root, bucket), { recursive: true, withFileTypes: true });
    const keys = entries
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(path.join(root, bucket), path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
      .sort();
    summary.found += keys.length;
    const report = await copyObjects({ source: files, destination, bucket, keys, apply });
    summary.copied += report.copied.length;
    summary.skipped += report.skipped.length;
    summary.failed.push(...report.failed.map((failure) => ({ bucket, ...failure })));
  }
  return summary;
}
