import JSZip from 'jszip';

import { RESOURCE_LIMITS } from '../../../../../common/resource-limits';
import { validateDesignFile } from './validate-design-file';
import { FILE_ROLES } from './lookups/file-roles.generated';
import { MAX_UPLOAD_BYTES, validateUpload } from './validate-upload';

import type {
  ArchiveLimits,
  ArchiveEntry,
} from '../../../../../common/archive/expand-archive';
import type { EngineFile } from './board-extraction.client';

export const MAX_BOARD_FILES = 40;

export const BOARD_ARCHIVE_LIMITS: ArchiveLimits = {
  maxEntries: 500,
  maxEntryBytes: MAX_UPLOAD_BYTES,
  maxTotalBytes: RESOURCE_LIMITS.archiveMaxExpandedBytes,
  maxRatio: 100,
};

const TABLE_EXTENSIONS = new Set(['csv', 'tsv', 'txt', 'xlsx', 'xlsm']);

export const BOARD_SET_EXTENSIONS: readonly string[] = [
  ...new Set([...FILE_ROLES.map((r) => r.extension), ...TABLE_EXTENSIONS]),
].sort();

const extensionOf = (name: string) => {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
};

export function isBoardSetName(name: string): boolean {
  return BOARD_SET_EXTENSIONS.includes(extensionOf(name));
}

export interface BoardSetFiles {
  files: EngineFile[];
  skipped: { name: string; reason: string }[];
}

export function boardSetFiles(
  entries: readonly { name: string; bytes: Buffer }[],
): BoardSetFiles {
  const files: EngineFile[] = [];
  const skipped: BoardSetFiles['skipped'] = [];
  const taken = new Set<string>();
  for (const e of entries) {
    const ext = extensionOf(e.name);
    if (!BOARD_SET_EXTENSIONS.includes(ext)) {
      skipped.push({
        name: e.name,
        reason: 'not a board file or a table: kept in the set, not read',
      });
      continue;
    }
    const verdict = validateUpload(e.name, e.bytes);
    if (!verdict.ok) {
      skipped.push({ name: e.name, reason: verdict.message });
      continue;
    }
    let name = e.name;
    for (let i = 2; taken.has(name.toLowerCase()); i++)
      name = e.name.replace(/(\.[^.]+)?$/, ` (${i})$1`);
    taken.add(name.toLowerCase());
    files.push({ name, bytes: e.bytes, role: verdict.role ?? null });
  }
  return { files, skipped };
}

export async function packBoardSet(
  files: readonly { name: string; bytes: Buffer }[],
): Promise<Buffer> {
  const zip = new JSZip();
  const taken = new Set<string>();
  for (const f of files) {
    const base = f.name.replace(/[\\/]/g, '_');
    let name = base;
    for (let i = 2; taken.has(name.toLowerCase()); i++)
      name = base.replace(/(\.[^.]+)?$/, ` (${i})$1`);
    taken.add(name.toLowerCase());
    zip.file(name, f.bytes, { createFolders: false });
  }
  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

export function entriesOf(
  archive: readonly ArchiveEntry[],
): { name: string; bytes: Buffer }[] {
  return archive.map((e) => ({ name: e.name, bytes: e.bytes }));
}

export type BoardUpload =
  | { ok: true; name: string; bytes: Buffer; packed: boolean }
  | { ok: false; message: string };

export async function prepareBoardUpload(
  files: readonly { name: string; bytes: Buffer }[],
  partName: string,
): Promise<BoardUpload> {
  if (files.length === 0) return { ok: false, message: 'No board files were sent.' };
  const [only, ...others] = files;
  if (others.length === 0 && /\.zip$/i.test(only.name)) {
    const verdict = validateDesignFile(only.name, only.bytes, BOARD_ARCHIVE_LIMITS);
    return verdict.ok
      ? { ok: true, name: only.name, bytes: only.bytes, packed: false }
      : { ok: false, message: `${only.name}: ${verdict.message}` };
  }
  const refused: string[] = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      refused.push(`${f.name}: send a .zip on its own, or the board files without it`);
      continue;
    }
    if (!isBoardSetName(f.name)) {
      refused.push(
        `${f.name}: not a board file (${BOARD_SET_EXTENSIONS.map((e) => `.${e}`).join(', ')})`,
      );
      continue;
    }
    const verdict = validateUpload(f.name, f.bytes);
    if (!verdict.ok) refused.push(`${f.name}: ${verdict.message}`);
  }
  if (refused.length)
    return {
      ok: false,
      message: `These files were not accepted as board files: ${refused.join('; ')}`,
    };
  if (files.length > MAX_BOARD_FILES)
    return {
      ok: false,
      message: `A board set holds at most ${MAX_BOARD_FILES} files; ${files.length} were sent.`,
    };
  const stem =
    partName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'board';
  return {
    ok: true,
    name: `${stem}-board-set.zip`,
    bytes: await packBoardSet(files),
    packed: true,
  };
}
