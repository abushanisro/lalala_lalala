import { createHash } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { copyObjects } from './copy-objects';
import { FolderObjectStore } from './folder-object-store';

import type { ObjectStore } from './object-store';

/**
 * A file pack carries the files of one organization from one file store to another that it cannot reach, inside a folder:
 *   files.txt       the files the organization's rows name, one `<bucket><TAB><key>` a line (infra/onprem/customer-database.sh writes it)
 *   files/          the files themselves, as `<bucket>/<key>`                                  (exportFiles)
 *   files.sha256    the hash of every file that was packed, `<sha256>  <bucket>/<key>` a line  (exportFiles; importFiles checks it)
 *   files-missing.txt   listed files the source store did not hold, if any                     (exportFiles)
 * Nothing is ever deleted from a store, both ways are safe to repeat, and without `apply` each only reports what it would do.
 */
export interface FileRef {
  bucket: string;
  key: string;
}

export interface PackSummary {
  /** Files named by files.txt. */
  listed: number;
  /** Written now (or, without `apply`, that would be written). */
  copied: number;
  /** Already at the destination with the same bytes. */
  skipped: number;
  /** Listed, but the source store does not hold them: nothing can carry these. */
  missing: FileRef[];
  /** Could not be copied, with the reason. A pack with failures is not finished. */
  failed: { bucket: string; key: string; reason: string }[];
}

const LIST = 'files.txt';
const FILES = 'files';
const MANIFEST = 'files.sha256';
const MISSING = 'files-missing.txt';
const MISSING_AT_SOURCE = 'missing at the source';

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const name = (ref: FileRef): string => `${ref.bucket}/${ref.key}`;

/** The lines of files.txt. A line that is not `<bucket><TAB><key>` stops the run: a damaged list must not become a partial copy. */
export function parseFileList(text: string): FileRef[] {
  const refs: FileRef[] = [];
  const seen = new Set<string>();
  text.split('\n').forEach((raw, index) => {
    const line = raw.replace(/\r$/, '');
    if (line === '') return;
    const tab = line.indexOf('\t');
    const bucket = tab < 0 ? '' : line.slice(0, tab);
    const key = tab < 0 ? '' : line.slice(tab + 1);
    if (bucket === '' || key === '' || bucket.includes('/') || key.includes('\t')) throw new Error(`${LIST} line ${index + 1} is not "<bucket><TAB><key>"`);
    if (seen.has(`${bucket}\t${key}`)) return;
    seen.add(`${bucket}\t${key}`);
    refs.push({ bucket, key });
  });
  return refs;
}

/** The lines of files.sha256, as `<bucket>/<key>` -> hash. */
export function parseManifest(text: string): Map<string, string> {
  const hashes = new Map<string, string>();
  text.split('\n').forEach((line, index) => {
    if (line === '') return;
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (!match?.[1] || !match[2]) throw new Error(`${MANIFEST} line ${index + 1} is not "<sha256>  <bucket>/<key>"`);
    hashes.set(match[2], match[1]);
  });
  return hashes;
}

function byBucket(refs: FileRef[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const ref of refs) groups.set(ref.bucket, [...(groups.get(ref.bucket) ?? []), ref.key]);
  return groups;
}

async function copyAll(source: ObjectStore, destination: ObjectStore, refs: FileRef[], apply: boolean): Promise<Omit<PackSummary, 'listed'>> {
  const summary: Omit<PackSummary, 'listed'> = { copied: 0, skipped: 0, missing: [], failed: [] };
  for (const [bucket, keys] of byBucket(refs)) {
    const report = await copyObjects({ source, destination, bucket, keys, apply });
    summary.copied += report.copied.length;
    summary.skipped += report.skipped.length;
    for (const failure of report.failed) {
      if (failure.reason === MISSING_AT_SOURCE) summary.missing.push({ bucket, key: failure.key });
      else summary.failed.push({ bucket, ...failure });
    }
  }
  return summary;
}

/** Store to folder: copies every listed file into `<folder>/files`, then writes the hashes of what the folder now holds. */
export async function exportFiles(options: { store: ObjectStore; folder: string; apply: boolean }): Promise<PackSummary> {
  const { store, folder, apply } = options;
  const refs = parseFileList(await readFile(path.join(folder, LIST), 'utf8'));
  const packed = new FolderObjectStore(path.join(folder, FILES));
  const summary = await copyAll(store, packed, refs, apply);
  if (apply) {
    const gone = new Set([...summary.missing, ...summary.failed].map(name));
    const lines: string[] = [];
    for (const ref of refs.filter((r) => !gone.has(name(r)))) {
      const bytes = await packed.get(ref.bucket, ref.key);
      if (!bytes) throw new Error('a file that was just packed is not in the folder');
      lines.push(`${sha256(bytes)}  ${name(ref)}`);
    }
    await writeFile(path.join(folder, MANIFEST), lines.map((line) => `${line}\n`).join(''));
    if (summary.missing.length > 0) await writeFile(path.join(folder, MISSING), summary.missing.map((r) => `${r.bucket}\t${r.key}\n`).join(''));
    else await rm(path.join(folder, MISSING), { force: true });
  }
  return { listed: refs.length, ...summary };
}

/**
 * Folder to store. Before a single file is sent, every packed file must be on the list and have the hash it was packed with: a
 * folder that changed on the way is refused whole.
 */
export async function importFiles(options: { store: ObjectStore; folder: string; apply: boolean }): Promise<PackSummary> {
  const { store, folder, apply } = options;
  const refs = parseFileList(await readFile(path.join(folder, LIST), 'utf8'));
  const manifest = parseManifest(await readFile(path.join(folder, MANIFEST), 'utf8'));
  const packed = new FolderObjectStore(path.join(folder, FILES));
  const listed = new Set(refs.map(name));
  const unlisted = [...manifest.keys()].filter((file) => !listed.has(file));
  if (unlisted.length > 0) throw new Error(`${MANIFEST} names ${unlisted.length} file(s) that ${LIST} does not: refused`);

  const carried = refs.filter((ref) => manifest.has(name(ref)));
  let changed = 0;
  for (const ref of carried) {
    const bytes = await packed.get(ref.bucket, ref.key);
    if (!bytes || sha256(bytes) !== manifest.get(name(ref))) changed += 1;
  }
  if (changed > 0) throw new Error(`${changed} packed file(s) are absent or differ from ${MANIFEST}: refused, nothing was sent`);

  const summary = await copyAll(packed, store, carried, apply);
  // what the source never held was never packed: it is reported, and is not a failure of this copy
  const missing = refs.filter((ref) => !manifest.has(name(ref)));
  return { listed: refs.length, ...summary, missing: [...missing, ...summary.missing] };
}
