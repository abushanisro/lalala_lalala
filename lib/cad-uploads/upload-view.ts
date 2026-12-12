import type { AssemblyNode, CadUpload, CadUploadStatus, ConvertedFile } from '@/lib/api/cad-uploads';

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
  parasolid_not_converted: 'The Parasolid file could not be converted to a solid.',
  parasolid_no_reader: 'This installation cannot read Parasolid files yet.',
  not_parasolid: 'The file is named as a Parasolid file but is not one.',
  stl_not_converted: 'The STL mesh could not be rebuilt as a solid.',
  stl_no_reader: 'This installation cannot read STL meshes yet.',
  not_stl: 'The file is named as an STL file but is not one.',
};

// The backend's lists (cad-uploads/check-upload.ts NATIVE_CAD, common/archive/expand-archive.ts PACKED_ARCHIVE): the server is the authority, this only spares
// the user an upload the server would refuse, and says why instead of dropping the file silently. They are kept here once, for
// every place that takes CAD files (this card, and the New page's box).

/**
 * The CAD files that are a part's own model and are not read, by extension, with the system each is from. The import reads STEP and
 * Parasolid: any other native file needs its own system's kernel to open (CATIA, Creo, ...), so it is exported as STEP where it was made.
 */
export const NATIVE_CAD_FORMATS: Readonly<Record<string, string>> = {
  sldasm: 'SolidWorks', sldprt: 'SolidWorks', catpart: 'CATIA', catproduct: 'CATIA', prt: 'NX or Creo', asm: 'Creo or Solid Edge',
  ipt: 'Inventor', iam: 'Inventor', '3dm': 'Rhino', dwg: 'AutoCAD',
};
/**
 * A Parasolid transmit file (text .x_t, binary .x_b): what SolidWorks, NX, Solid Edge and Onshape write natively. The server has
 * the CAD engine convert one to STEP (backend cad-uploads/check-upload.ts PARASOLID), so it is read like a STEP file.
 */
export const PARASOLID_EXTENSIONS: readonly string[] = ['x_t', 'x_b'];
export const isParasolid = (fileName: string): boolean => PARASOLID_EXTENSIONS.includes(extensionOf(fileName));
/**
 * An STL mesh: triangles only, what every CAD system and 3D printing tool writes. The server has the CAD engine find the part's
 * faces again and build its solid (backend cad-uploads/check-upload.ts STL), so it too is read like a STEP file.
 */
export const MESH_EXTENSIONS: readonly string[] = ['stl'];
export const isMesh = (fileName: string): boolean => MESH_EXTENSIONS.includes(extensionOf(fileName));
/** The single files that are converted to STEP on the way in, with their dots: what a chooser offers beside .step and .stp. */
const CONVERTED_EXTENSIONS: readonly string[] = [...PARASOLID_EXTENSIONS, ...MESH_EXTENSIONS].map(extension => `.${extension}`);
/** The archives that are not read: only a .zip is opened. */
export const PACKED_ARCHIVES: readonly string[] = ['rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'tbz', 'tbz2', 'xz', 'txz', 'zst', 'cab', 'arj', 'lzh'];

/** A file name's extension, in small letters and without its dot; empty when it has none. */
export const extensionOf = (fileName: string): string => /\.([^.]+)$/.exec(fileName)?.[1]?.toLowerCase() ?? '';
/** The system a native CAD file that is not read is from ("CATIA" for .catpart); null when the file is not one. */
export const nativeCadFormat = (fileName: string): string | null => NATIVE_CAD_FORMATS[extensionOf(fileName)] ?? null;
export const isPackedArchive = (fileName: string): boolean => PACKED_ARCHIVES.includes(extensionOf(fileName));

/** Whether the import reads the file: a .zip of STEP, Parasolid and STL files, or one such file. */
export const isReadUpload = (fileName: string): boolean => /\.(zip|step|stp|x_t|x_b|stl)$/i.test(fileName);

/** Whether a file is a drawing a CAD pack carries beside its models (the server's pack drawings: PDF, PNG, JPEG). */
export const isDrawingFile = (fileName: string): boolean => /\.(pdf|png|jpe?g)$/i.test(fileName);

/**
 * How the files of one drop are sent. Drawings are paired with their parts by name only inside a pack (the server's
 * pair-drawings.ts): beside the models of the same pack, or, in a pack of drawings alone, with the parts the BOM already holds.
 * So when a drop holds drawings, they and the loose STEP / Parasolid files dropped with them are sent as one zip (`packed`), and
 * each drawing goes inside the entry it names. A zip is sent as it is (`alone`); with no drawing in the drop every file is.
 */
export function sendingOf<T extends { name: string }>(files: readonly T[]): { packed: T[]; alone: T[] } {
  if (!files.some((f) => isDrawingFile(f.name))) return { packed: [], alone: [...files] };
  const packed = files.filter((f) => isDrawingFile(f.name) || (isReadUpload(f.name) && extensionOf(f.name) !== 'zip'));
  return { packed, alone: files.filter((f) => !packed.includes(f)) };
}

/** The name the zip of a drop is sent under: the model's own name when the drop held one model, else what it holds. */
export function packNameOf(files: readonly { name: string }[]): string {
  const models = files.filter((f) => !isDrawingFile(f.name));
  const drawings = files.length - models.length;
  if (models.length === 1) return `${models[0]?.name.replace(/\.[^.]+$/, '') ?? 'model'} with drawings.zip`;
  const drawingsWord = `${drawings} drawing${drawings === 1 ? '' : 's'}`;
  return models.length === 0 ? `${drawingsWord}.zip` : `${models.length} models and ${drawingsWord}.zip`;
}

/**
 * What the upload card's file chooser offers: the files the import reads, and the native CAD files and other archives too, so they
 * are not greyed out in the chooser without a word. Those are refused on the card with the reason (rejectedFileMessage), as a dropped
 * one is.
 */
export const UPLOAD_CARD_ACCEPT: Readonly<Record<string, string[]>> = {
  'application/zip': ['.zip'],
  // Drawings, sent in a zip with what was dropped beside them (sendingOf) and kept inside the entries they name.
  'application/pdf': ['.pdf'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'application/step': ['.step', '.stp'],
  'model/stl': ['.stl'],
  'application/octet-stream': ['.step', '.stp', ...CONVERTED_EXTENSIONS, ...Object.keys(NATIVE_CAD_FORMATS).map(extension => `.${extension}`), ...PACKED_ARCHIVES.map(extension => `.${extension}`)],
};

/** Why a file dropped on the upload card is not sent: the same words the server would answer with. */
export function rejectedFileMessage(file: { name: string; size: number }, maxMb: number): string {
  const extension = /\.[^.]+$/.exec(file.name)?.[0].toLowerCase() ?? '';
  if (isPackedArchive(file.name)) return `${file.name} is a ${extension} archive, which is not read. Unpack it and upload a .zip of the STEP files.`;
  if (nativeCadFormat(file.name) !== null) return `${file.name} is a native CAD file. Export it as STEP (AP242) and upload that.`;
  if (isReadUpload(file.name) && file.size > maxMb * 1024 * 1024) return `${file.name} is larger than ${maxMb} MB.`;
  return `${file.name}: upload a .zip of STEP files, or a .step / .stp file (a Parasolid .x_t / .x_b file and an .stl mesh are read too).`;
}

const DETAIL_IS_COMPLETE: ReadonlySet<string> = new Set(['no_step_files', 'archive_empty']);

/** What to tell the user about a failed upload: a plain sentence per code, plus the detail the server recorded. */
export function describeFailure(upload: Pick<CadUpload, 'errorCode' | 'errorDetail'>): string {
  // For these the server's detail is the whole answer (it names what the zip held): the plain sentence would only repeat its first half.
  if (upload.errorCode && DETAIL_IS_COMPLETE.has(upload.errorCode) && upload.errorDetail) return upload.errorDetail;
  const base = (upload.errorCode ? FAILURES[upload.errorCode] : undefined) ?? 'Processing failed.';
  return upload.errorDetail && upload.errorDetail !== base ? `${base} ${upload.errorDetail}` : base;
}

const UNIT_NAMES: Readonly<Record<string, string>> = { mm: 'millimetres', cm: 'centimetres', m: 'metres', in: 'inches', ft: 'feet' };
const counted = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * What to say of an STL mesh that was rebuilt as a solid. A mesh says less than a model does, and the line says which of that was
 * filled in: its unit (an STL file has none: the numbers are taken as millimetres), and the faces that lie on no exact surface.
 * "bracket.stl was rebuilt from its STL mesh (1,760 triangles, read as millimetres): 43 faces, 2 of them free-form."
 * When pieces of a curved face stayed flat triangles, a second sentence says how many, as features found on them are not the part's.
 */
function meshLine(made: ConvertedFile): string {
  const mesh = made.mesh;
  const unit = mesh?.unit ?? 'mm';
  const held = [
    mesh?.triangles != null ? counted(mesh.triangles, 'triangle') : '',
    `read as ${UNIT_NAMES[unit] ?? unit}`,
  ].filter(Boolean).join(', ');
  const faces = made.faces !== null ? `: ${counted(made.faces, 'face')}${mesh?.freeFormFaces ? `, ${mesh.freeFormFaces.toLocaleString('en-US')} of them free-form` : ''}` : '';
  // Triangles of a curved face that could not be rebuilt stay flat faces of their own: what is found on them is not the part's.
  const left = mesh?.piecesLeftFlat ? ` ${counted(mesh.piecesLeftFlat, 'small piece')} of curved faces could not be rebuilt and stayed flat: check the features found there.` : '';
  return `${made.path} was rebuilt from its STL mesh (${held})${faces}.${left}`;
}

/**
 * What to say of a file that was converted to STEP: where its model came from and how exactly it was built, so the person knows the
 * part is costed from a converted model. "Front Top Cover.x_t was converted from Parasolid (SOLIDWORKS 2021): 595 faces, within 0.062 mm."
 */
export function convertedLine(made: ConvertedFile): string {
  if (made.from === 'stl') return meshLine(made);
  const by = made.writtenBy ? ` (${made.writtenBy.replace(/-\d+$/, '')})` : '';
  const facts = [
    made.faces !== null ? `${made.faces.toLocaleString('en-US')} face${made.faces === 1 ? '' : 's'}` : '',
    made.maxToleranceMm !== null ? `within ${Number(made.maxToleranceMm.toPrecision(2))} mm` : '',
    made.filletsApproximated > 0 ? `${made.filletsApproximated} fillet${made.filletsApproximated === 1 ? '' : 's'} approximated` : '',
  ].filter(Boolean).join(', ');
  return `${made.path} was converted from Parasolid${by}${facts ? `: ${facts}` : ''}.`;
}

export interface UploadSummary {
  items: number;
  distinctParts: number;
  /** How many of the pack's drawings are kept with their parts. */
  drawings: number;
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
  for (const made of upload.result?.converted ?? []) warnings.push(convertedLine(made));
  for (const drawing of upload.drawings ?? []) if (!drawing.attached) warnings.push(`${drawing.path} was not kept with a part (${drawing.reason ?? 'no part of the pack shares its name'}).`);
  for (const part of upload.result?.withoutModel ?? []) warnings.push(part.reason);
  const invalid = (report?.problems ?? []).filter((p) => p.code === 'invalid_geometry').length;
  if (invalid > 0) warnings.push(`${invalid} part${invalid > 1 ? 's have' : ' has'} geometry the CAD engine flags as invalid.`);
  return { items: upload.createdItemIds.length, distinctParts: report?.parts.length ?? 0, drawings: (upload.drawings ?? []).filter((drawing) => drawing.attached).length, warnings };
}

/**
 * What a done upload made, in one line: "5 BOM items created from 5 distinct parts · 2 drawings kept with their parts". A zip of
 * drawings alone creates no item: its drawings went to parts the BOM already had, and the line says only that.
 */
export function madeLine(summary: UploadSummary): string {
  const made = `${summary.items} BOM items created from ${summary.distinctParts} distinct parts`;
  if (summary.drawings === 0) return made;
  const kept = summary.drawings === 1 ? '1 drawing kept with its part' : `${summary.drawings} drawings kept with their parts`;
  return summary.items === 0 && summary.distinctParts === 0 ? kept : `${made} · ${kept}`;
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
