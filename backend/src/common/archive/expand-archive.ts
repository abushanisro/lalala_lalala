// Unpacks an uploaded .zip into the files it holds, so a pack is read exactly like the folder it was made from. Pure: bytes in,
// entries out; nothing touches the filesystem.
//
// Both layers of the shared gate apply (inspect-zip.ts): the whole archive is measured before any entry is inflated (entry count,
// per-file limit, total budget, overlapping data, unsafe paths, encryption), then each entry is inflated capped at its stated size,
// which must be honoured exactly. Folders are kept as paths. Entries that are not design files of the pack (a nested archive, macOS
// resource forks) are listed as skipped, never silently dropped. An entry the gate marked `unread` (of a kind the caller does not
// read, or declared larger than one file may be, where the caller asked for such entries to be left) is never inflated: it is listed
// under `unread`, for the caller to say in its own words why the file is not among the pack's.
import { inflateEntry, inspectZip, unreadableEntry, type ZipLimits } from './inspect-zip';

/** What the caller allows: each domain has its own file sizes (a Gerber is small, a CAD part is not). */
export type ArchiveLimits = ZipLimits;

export interface ArchiveEntry {
  /** File name (last path segment). */
  name: string;
  /** '/'-separated path starting with the archive's own name, as a dropped folder would report it. */
  path: string;
  bytes: Buffer;
}

/** An entry that was never inflated: of a kind the caller does not read ('kind'), or declared larger than one file may be ('size'). */
export interface UnreadEntry {
  name: string;
  path: string;
  why: 'kind' | 'size';
}

export type ExpandedArchive =
  | { ok: true; root: string; entries: ArchiveEntry[]; skipped: { path: string; reason: string }[]; unread: UnreadEntry[] }
  | { ok: false; code: 'archive_unreadable' | 'archive_encrypted' | 'archive_entry_too_large' | 'archive_too_large' | 'archive_empty'; message: string };

/** Why an archive inside the archive is left packed; callers that need to tell the user about it match on this. */
export const NESTED_ARCHIVE_REASON = 'an archive inside the archive is not unpacked: unpack it and zip the files it holds';

/**
 * Archive formats people pack design files in. Only a .zip is ever unpacked, and only one level: any of these inside it (a .rar
 * zipped for e-mail, a zip of zips) is listed as skipped by name, so the user is told what to unpack instead of "no files found".
 * The Rust core keeps the same list (core/crates/archive/src/lib.rs `PACKED_EXTENSIONS`).
 */
const PACKED_ARCHIVE = /\.(zip|rar|7z|tar|gz|tgz|bz2|tbz|tbz2|xz|txz|zst|cab|arj|lzh)$/i;

/** The folder name a pack stands for: its file name without the extension, and without characters a path cannot hold. */
export function archiveRootName(fileName: string): string {
  const stem = fileName.replace(/\.zip$/i, '').replace(/[\\/]/g, ' ').trim();
  return stem.length > 0 ? stem : 'Design pack';
}

/** A .zip: the one archive format that is unpacked. */
export function isZipName(fileName: string): boolean {
  return /\.zip$/i.test(fileName);
}

/** Any archive format (.zip, .rar, .7z, .tar.gz...), whether or not it can be unpacked. */
export function isPackedArchiveName(fileName: string): boolean {
  return PACKED_ARCHIVE.test(fileName);
}

/**
 * Why an archive yields no file. When it holds only archives (a .rar zipped for e-mail, a zip of zips) it is not empty: the files are
 * one level down, so the message names what to unpack. The Rust core says the same words (core/crates/archive/src/lib.rs).
 */
export function emptyArchiveMessage(nestedPaths: readonly string[]): string {
  if (nestedPaths.length === 0) return 'The archive holds no files.';
  const names = nestedPaths.slice(0, 3).map((p) => p.slice(p.lastIndexOf('/') + 1)).join(', ') + (nestedPaths.length > 3 ? ` and ${nestedPaths.length - 3} more` : '');
  const one = nestedPaths.length === 1;
  return `The archive holds only ${names}, and an archive inside an archive is not unpacked. Unpack ${one ? 'it' : 'them'} and zip the files ${one ? 'it holds' : 'they hold'}.`;
}

/** A file the archiving tool wrote about the files, not one of them: macOS resource forks and folder settings, Windows thumbnails. */
function isSystemEntry(entryName: string): boolean {
  const segments = entryName.split('/');
  const name = segments[segments.length - 1];
  return segments[0] === '__MACOSX' || name.startsWith('._') || name === '.DS_Store' || name === 'Thumbs.db';
}

export function expandArchive(fileName: string, buf: Buffer, limits: ArchiveLimits): ExpandedArchive {
  const unreadable = (message: string): ExpandedArchive => ({ ok: false, code: 'archive_unreadable', message });
  const inspected = inspectZip(buf, limits);
  if (!inspected.ok) {
    const { code, message } = inspected;
    if (code === 'archive_entry_too_large' || code === 'archive_too_large' || code === 'archive_encrypted') return { ok: false, code, message };
    return unreadable(message);
  }

  const root = archiveRootName(fileName);
  const entries: ArchiveEntry[] = [];
  const skipped: { path: string; reason: string }[] = [];
  const unread: UnreadEntry[] = [];
  for (const entry of inspected.entries) {
    if (entry.name.endsWith('/')) continue; // a directory entry: folders come from the file paths
    const segments = entry.name.split('/');
    const path = `${root}/${entry.name}`;
    const name = segments[segments.length - 1];
    if (isSystemEntry(entry.name)) {
      skipped.push({ path, reason: 'system metadata written by the archiving tool' });
      continue;
    }
    if (isPackedArchiveName(name)) {
      skipped.push({ path, reason: NESTED_ARCHIVE_REASON });
      continue;
    }
    if (entry.unread) {
      unread.push({ name, path, why: entry.unread });
      continue;
    }
    const inflated = inflateEntry(buf, entry);
    if (!inflated.ok) return unreadable(inflated.message);
    entries.push({ name, path, bytes: inflated.bytes });
  }
  // An archive whose only files are ones the caller does not read is not empty: the caller says what it holds instead.
  if (entries.length === 0 && unread.length === 0) {
    const nested = skipped.filter((s) => s.reason === NESTED_ARCHIVE_REASON).map((s) => s.path);
    return { ok: false, code: 'archive_empty', message: emptyArchiveMessage(nested) };
  }
  return { ok: true, root, entries, skipped, unread };
}

/** What a pick may take out of an archive: which entries, how many, and how large each and all of them together. */
export interface PickLimits {
  /** The endings (lower case, with the dot) of the names of the entries picked. */
  suffixes: readonly string[];
  /** The most entries the archive itself may hold: its directory is read whole. */
  maxEntries: number;
  /** The most entries picked. */
  maxFiles: number;
  /** Largest size of one picked entry. */
  maxFileBytes: number;
  /** Largest size of all picked entries together. */
  maxTotalBytes: number;
}

export interface PickedEntry {
  /** File name (last path segment). */
  name: string;
  /** '/'-separated path as the archive stores it (no archive name in front). */
  path: string;
  bytes: Buffer;
}

/**
 * Why an entry of a picked kind was left where it is: 'encrypted', packed by a 'method' that is not read, 'empty', over the size
 * one file may be ('size'), past the number of files ('count') or the size all may be together ('total'), or its bytes do not
 * inflate to what the directory states ('damaged').
 */
export type LeftWhy = 'encrypted' | 'method' | 'empty' | 'size' | 'count' | 'total' | 'damaged';

export type PickedArchive =
  | { ok: true; picked: PickedEntry[]; left: { name: string; path: string; why: LeftWhy }[] }
  | { ok: false; message: string };

/**
 * Some entries of a .zip, picked by the ending of their names, without unpacking the rest: the drawings that lie beside the models
 * of a CAD pack. This is not the pack's gate (expandArchive is, with the caller's limits): it never refuses the archive for one of
 * the entries it is asked for. An entry that is encrypted, too large, or damaged is left where it is with the reason, and the others
 * are picked. Nothing an entry declares is trusted further than the gate trusts it: the directory is read by inspectZip (every
 * entry's bytes inside the archive, none shared with another), and each picked entry is inflated capped at its declared size, which
 * it must match exactly.
 *
 * The smallest are picked first, so one large file does not use the room of many small ones. Pure: bytes in, entries out.
 */
export function pickFromArchive(buf: Buffer, limits: PickLimits): PickedArchive {
  // `readSuffixes: []` marks every file unread: no size is held against a limit here, only each entry's place in the archive.
  const inspected = inspectZip(buf, { maxEntries: limits.maxEntries, maxEntryBytes: 0, maxTotalBytes: 0, readSuffixes: [] });
  if (!inspected.ok) return { ok: false, message: inspected.message };

  const wanted = inspected.entries
    .filter((entry) => !entry.name.endsWith('/') && !isSystemEntry(entry.name) && limits.suffixes.some((suffix) => entry.name.toLowerCase().endsWith(suffix)))
    .sort((a, b) => a.size - b.size || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const picked: PickedEntry[] = [];
  const left: { name: string; path: string; why: LeftWhy }[] = [];
  let total = 0;
  for (const entry of wanted) {
    const name = entry.name.slice(entry.name.lastIndexOf('/') + 1);
    const leave = (why: LeftWhy): void => { left.push({ name, path: entry.name, why }); };
    const unreadable = unreadableEntry(entry);
    if (unreadable) { leave(unreadable); continue; }
    if (entry.size === 0) { leave('empty'); continue; }
    if (entry.size > limits.maxFileBytes) { leave('size'); continue; }
    if (picked.length >= limits.maxFiles) { leave('count'); continue; }
    if (total + entry.size > limits.maxTotalBytes) { leave('total'); continue; }
    const { unread: _never, ...readable } = entry;
    const inflated = inflateEntry(buf, readable);
    if (!inflated.ok) { leave('damaged'); continue; }
    total += entry.size;
    picked.push({ name, path: entry.name, bytes: inflated.bytes });
  }
  return { ok: true, picked, left };
}
