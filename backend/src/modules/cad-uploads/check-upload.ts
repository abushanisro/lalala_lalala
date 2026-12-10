import { isPackedArchiveName } from '../../common/archive/expand-archive';
import { MAX_CAD_FILE_BYTES } from '../../common/upload-limits';

export type UploadKind = 'zip' | 'step' | 'parasolid' | 'stl';
export type UploadCheck = { ok: true; kind: UploadKind } | { ok: false; code: string; message: string };

/** Native CAD files nothing here reads: each needs its own system's kernel. A Parasolid file is not among them (see below). */
const NATIVE_CAD = /\.(sldasm|sldprt|catpart|catproduct|prt|asm|ipt|iam|3dm|dwg)$/i;
/**
 * A Parasolid transmit file (text .x_t, binary .x_b): what SolidWorks, NX, Solid Edge and Onshape write natively. The CAD engine
 * converts one to STEP (POST /convert/parasolid-to-step), so it is read like a STEP file: on its own, or inside a zip.
 */
const PARASOLID = /\.(x_t|x_b)$/i;

/**
 * An STL mesh: triangles only, what every CAD system and every 3D printing tool writes. The CAD engine finds the part's faces again
 * and builds its solid (POST /convert/mesh-to-step), so it too is read like a STEP file: on its own, or inside a zip.
 */
const STL = /\.(stl)$/i;

export const isParasolidName = (fileName: string): boolean => PARASOLID.test(fileName);
export const isStlName = (fileName: string): boolean => STL.test(fileName);
export const isStepName = (fileName: string): boolean => /\.(step|stp)$/i.test(fileName);

/** A file that is not STEP but is converted to it by the CAD engine, and which format it is; null for every other file. */
export type ConvertibleFormat = 'parasolid' | 'stl';
export const convertibleFormatOf = (fileName: string): ConvertibleFormat | null => (PARASOLID.test(fileName) ? 'parasolid' : STL.test(fileName) ? 'stl' : null);

/**
 * Whether the bytes open as a Parasolid transmit file: the text form with a line of stars around the alphabet (its own check that
 * no character was lost in transfer), the binary form with "PS" and a "TRANSMIT FILE" banner. The engine's own test
 * (cad-engine/parasolid/convert.py `looks_like_parasolid`).
 */
export function looksLikeParasolid(bytes: Buffer): boolean {
  const head = bytes.subarray(0, 256).toString('latin1');
  return head.startsWith('**ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz') || (head.startsWith('PS') && head.includes('TRANSMIT FILE'));
}

/**
 * Whether the bytes open as an STL file: the binary form by its exact length (an 80 byte header, a triangle count, 50 bytes a
 * triangle), the text form by "solid" and its first facet. The engine's own test (cad-engine/mesh/triangles.py `looks_like_stl`).
 */
export function looksLikeStl(bytes: Buffer): boolean {
  if (bytes.length >= 84) {
    const triangles = bytes.readUInt32LE(80);
    if (triangles > 0 && bytes.length === 84 + triangles * 50) return true;
  }
  const head = bytes.subarray(0, 2048).toString('latin1').trimStart().toLowerCase();
  return head.startsWith('solid') && bytes.subarray(0, 65536).toString('latin1').toLowerCase().includes('facet');
}

/**
 * Why a file of a zip that is not read is left out. A native CAD file (SolidWorks, CATIA...) is a part the user expects in the BOM, so the
 * reason names its format and what to do; anything else (a drawing, a note) is just "not a STEP file". The Rust core says the same words
 * (core/crates/runner/src/job.rs `skip_reason`) but for a Parasolid file: its worker has no reader for one, so there it is still a native
 * file that is not read, while here it is converted.
 */
export function skipReason(fileName: string): string {
  const extension = /\.([a-z0-9_]+)$/i.exec(fileName)?.[1]?.toLowerCase();
  return NATIVE_CAD.test(fileName) ? `a native CAD file (.${extension}), not read: export it as STEP (AP242) and upload that` : 'not a STEP file';
}

/** What the API accepts: a zip of STEP, Parasolid and STL files, or one such file. Content is checked, not just the name. */
export function checkUpload(name: string, bytes: Buffer): UploadCheck {
  const reject = (code: string, message: string): UploadCheck => ({ ok: false, code, message });
  if (bytes.length === 0) return reject('empty_file', `${name} is empty.`);
  if (bytes.length > MAX_CAD_FILE_BYTES) return reject('file_too_large', `${name} is larger than ${MAX_CAD_FILE_BYTES / 1024 / 1024} MB.`);

  if (/\.zip$/i.test(name)) {
    return bytes.readUInt32LE(0) === 0x04034b50 ? { ok: true, kind: 'zip' } : reject('not_a_zip', `${name} is not a zip archive.`);
  }
  if (/\.(step|stp)$/i.test(name)) {
    const head = bytes.subarray(0, 64).toString('utf8').replace(/^﻿/, '').trimStart();
    return head.startsWith('ISO-10303-21') ? { ok: true, kind: 'step' } : reject('not_a_step', `${name} is not a STEP file.`);
  }
  if (PARASOLID.test(name)) {
    return looksLikeParasolid(bytes) ? { ok: true, kind: 'parasolid' } : reject('not_parasolid', `${name} is not a Parasolid file.`);
  }
  if (STL.test(name)) {
    return looksLikeStl(bytes) ? { ok: true, kind: 'stl' } : reject('not_stl', `${name} is not an STL file.`);
  }
  if (NATIVE_CAD.test(name)) {
    return reject('native_cad_not_supported', `${name} is a native CAD file. Export it as STEP (AP242) and upload that.`);
  }
  if (isPackedArchiveName(name)) {
    return reject('unsupported_type', `${name} is a ${extensionOf(name)} archive, which is not read. Unpack it and upload a .zip of the STEP files.`);
  }
  return reject('unsupported_type', `${name}: upload a .zip of STEP files, or a .step / .stp file (a Parasolid .x_t / .x_b file and an .stl mesh are read too).`);
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** ".rar", ".gz", or "(no extension)": the last extension of a file name, lower-case. */
function extensionOf(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '(no extension)';
}

/** What a zip holds, by kind, the most frequent first: "2 .pdf, 1 .zip". Empty for a zip that holds nothing to name. */
function heldByKind(paths: readonly string[]): string {
  const byType = new Map<string, number>();
  for (const path of paths) {
    const type = extensionOf(path);
    byType.set(type, (byType.get(type) ?? 0) + 1);
  }
  return [...byType].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([type, n]) => `${n} ${type}`).join(', ');
}

/** What to do about the archives inside a zip, which are never unpacked: the parts are most likely inside them. */
function nestedAdvice(nested: readonly string[]): string {
  const names = nested.slice(0, 3).map(baseName).join(', ') + (nested.length > 3 ? ` and ${nested.length - 3} more` : '');
  return `An archive inside a zip is not unpacked: unpack ${names} and zip the STEP files ${nested.length === 1 ? 'it holds' : 'they hold'}.`;
}

const NO_STEP_FILES = 'The archive holds no STEP files.';

/**
 * What a zip with no STEP file says about itself: the kinds of file it does hold, so "no STEP files" is never a bare verdict. `nested` are
 * the archives inside it (a .rar zipped for e-mail, a zip of zips), which are never unpacked: when there are any, the advice names them,
 * because the parts are most likely inside. The Rust core says the same words (core/crates/runner/src/job.rs `no_step_files_message`).
 */
export function noStepFilesMessage(others: readonly string[], nested: readonly string[] = []): string {
  const advice = nested.length > 0 ? nestedAdvice(nested) : 'Export your parts as STEP (AP242) and zip those.';
  const found = heldByKind([...others, ...nested]);
  return found === '' ? `${NO_STEP_FILES} ${advice}` : `${NO_STEP_FILES} It holds ${found}. ${advice}`;
}

/**
 * What a zip of drawings alone says when the BOM it was sent to has no part. Such a zip is kept with the parts its BOM already
 * holds (cad-upload-runner.ts `attachToBom`): an assembly's models are sent in one zip and its drawings in another. With no part
 * there, the drawings have nothing to go to, so the zip is refused as any zip with no STEP file is, and the person is told which
 * of the two to send first.
 */
export function drawingsBeforePartsMessage(others: readonly string[], nested: readonly string[] = []): string {
  const advice = 'Drawings sent on their own are attached to the parts already in the BOM, and this BOM has no part yet, so there is nothing to attach them to. Import the 3D models first, then send this zip again.';
  return `${NO_STEP_FILES} It holds ${heldByKind([...others, ...nested])}. ${advice}${nested.length > 0 ? ` ${nestedAdvice(nested)}` : ''}`;
}
