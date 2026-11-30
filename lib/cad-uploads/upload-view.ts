import type { AssemblyNode, CadUpload, CadUploadStatus } from '@/lib/api/cad-uploads';

export const isInFlight = (status: CadUploadStatus | undefined): boolean => status === 'queued' || status === 'running';

const FAILURES: Record<string, string> = {
  archive_unreadable: 'The zip could not be read. Re-create it and try again.',
  archive_encrypted: 'The zip is password-protected. Upload an unencrypted zip.',
  archive_entry_too_large: 'A file in the zip is larger than the upload limit.',
  archive_too_large: 'The zip expands to far more than the upload limit allows.',
  archive_empty: 'The zip holds no files.',
  no_step_files: 'The zip holds no STEP files. Export your parts as STEP (AP242).',
  no_solids: 'None of the STEP files could be read as a part or assembly.',
  engine_rejected: 'The CAD engine refused these files.',
  invalid_engine_result: 'The CAD engine returned an unexpected answer. This is a platform fault, not your file.',
  worker_crashed: 'Processing stopped unexpectedly more than once.',
  processing_failed: 'Processing failed after several attempts.',
};

// The backend's lists (cad-uploads/check-upload.ts NATIVE_CAD, common/archive/expand-archive.ts PACKED_ARCHIVE): the server is the authority, this only spares
// the user an upload the server would refuse, and says why instead of dropping the file silently. They are kept here once, for
// every place that takes CAD files (this card, and the New page's box).

/**
 * The CAD files that are a part's own model and are not read, by extension, with the system each is from. The import reads STEP: a
 * native file needs its own system's kernel to open (Parasolid, CATIA, ...), so it is exported as STEP where it was made.
 */
export const NATIVE_CAD_FORMATS: Readonly<Record<string, string>> = {
  sldasm: 'SolidWorks', sldprt: 'SolidWorks', catpart: 'CATIA', catproduct: 'CATIA', prt: 'NX or Creo', asm: 'Creo or Solid Edge',
  ipt: 'Inventor', iam: 'Inventor', x_t: 'Parasolid', x_b: 'Parasolid', '3dm': 'Rhino', dwg: 'AutoCAD',
};
/** The archives that are not read: only a .zip is opened. */
export const PACKED_ARCHIVES: readonly string[] = ['rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'tbz', 'tbz2', 'xz', 'txz', 'zst', 'cab', 'arj', 'lzh'];

/** A file name's extension, in small letters and without its dot; empty when it has none. */
export const extensionOf = (fileName: string): string => /\.([^.]+)$/.exec(fileName)?.[1]?.toLowerCase() ?? '';
/** The system a native CAD file is from ("Parasolid" for .x_t); null when the file is not one. */
export const nativeCadFormat = (fileName: string): string | null => NATIVE_CAD_FORMATS[extensionOf(fileName)] ?? null;
export const isPackedArchive = (fileName: string): boolean => PACKED_ARCHIVES.includes(extensionOf(fileName));

/** Whether the import reads the file: a .zip of STEP files, or a STEP file. */
export const isReadUpload = (fileName: string): boolean => /\.(zip|step|stp)$/i.test(fileName);

/**
 * What the upload card's file chooser offers: the files the import reads, and the native CAD files and other archives too, so they
 * are not greyed out in the chooser without a word. Those are refused on the card with the reason (rejectedFileMessage), as a dropped
 * one is.
 */
export const UPLOAD_CARD_ACCEPT: Readonly<Record<string, string[]>> = {
  'application/zip': ['.zip'],
  'application/step': ['.step', '.stp'],
  'application/octet-stream': ['.step', '.stp', ...Object.keys(NATIVE_CAD_FORMATS).map(extension => `.${extension}`), ...PACKED_ARCHIVES.map(extension => `.${extension}`)],
};

/** Why a file dropped on the upload card is not sent: the same words the server would answer with. */
export function rejectedFileMessage(file: { name: string; size: number }, maxMb: number): string {
  const extension = /\.[^.]+$/.exec(file.name)?.[0].toLowerCase() ?? '';
  if (isPackedArchive(file.name)) return `${file.name} is a ${extension} archive, which is not read. Unpack it and upload a .zip of the STEP files.`;
  if (nativeCadFormat(file.name) !== null) return `${file.name} is a native CAD file. Export it as STEP (AP242) and upload that.`;
  if (/\.(zip|step|stp)$/i.test(file.name) && file.size > maxMb * 1024 * 1024) return `${file.name} is larger than ${maxMb} MB.`;
  return `${file.name}: upload a .zip of STEP files, or a .step / .stp file.`;
}

const DETAIL_IS_COMPLETE: ReadonlySet<string> = new Set(['no_step_files', 'archive_empty']);

/** What to tell the user about a failed upload: a plain sentence per code, plus the detail the server recorded. */
export function describeFailure(upload: Pick<CadUpload, 'errorCode' | 'errorDetail'>): string {
  // For these the server's detail is the whole answer (it names what the zip held): the plain sentence would only repeat its first half.
  if (upload.errorCode && DETAIL_IS_COMPLETE.has(upload.errorCode) && upload.errorDetail) return upload.errorDetail;
  const base = (upload.errorCode ? FAILURES[upload.errorCode] : undefined) ?? 'Processing failed.';
  return upload.errorDetail && upload.errorDetail !== base ? `${base} ${upload.errorDetail}` : base;
}

export interface UploadSummary {
  items: number;
  distinctParts: number;
  /** Things the user should know about a done upload, most important first. */
  warnings: string[];
}

export function summarize(upload: CadUpload): UploadSummary {
  const report = upload.result?.report;
  const warnings: string[] = [];
  for (const input of report?.inputs ?? []) {
    if (input.status === 'unreadable') warnings.push(`${input.file} could not be read and was left out.`);
    else if (input.inside) warnings.push(`${input.file} is already part of ${input.inside}, so it was not added twice.`);
  }
  for (const skipped of upload.result?.skipped ?? []) warnings.push(`${skipped.path} was skipped (${skipped.reason}).`);
  for (const part of upload.result?.withoutModel ?? []) warnings.push(part.reason);
  const invalid = (report?.problems ?? []).filter((p) => p.code === 'invalid_geometry').length;
  if (invalid > 0) warnings.push(`${invalid} part${invalid > 1 ? 's have' : ' has'} geometry the CAD engine flags as invalid.`);
  return { items: upload.createdItemIds.length, distinctParts: report?.parts.length ?? 0, warnings };
}

export interface TreeRow {
  key: string;
  depth: number;
  name: string;
  quantity: number;
  kind: AssemblyNode['kind'];
  hasChildren: boolean;
}

/** The tree as flat rows, skipping the children of collapsed nodes. A node's key is its position, so it is stable. */
export function visibleRows(roots: AssemblyNode[], collapsed: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (node: AssemblyNode, key: string, depth: number): void => {
    rows.push({ key, depth, name: node.name, quantity: node.quantity, kind: node.kind, hasChildren: node.children.length > 0 });
    if (!collapsed.has(key)) node.children.forEach((child, i) => { walk(child, `${key}.${i}`, depth + 1); });
  };
  roots.forEach((root, i) => { walk(root, String(i), 0); });
  return rows;
}
