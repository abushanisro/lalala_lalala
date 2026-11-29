/**
 * A part's look: a triangle mesh an image-to-3D generator makes from the part's picture, shown beside the part's cost. It is shown only.
 * It has no real size, its hidden side is invented and it has no wall, so nothing here measures it and no cost engine reads it: the cost
 * comes from the solid our own CAD engine builds at the stated size. This file is the rules of a look, with no I/O.
 */

/** generating: asked of the generator; ready: its mesh is stored; failed: no mesh came of it; removed: its mesh was deleted. */
export type LookStatus = 'generating' | 'ready' | 'failed' | 'removed';

/** One look as it is kept (bom_item_look_models, migration 1169). */
export interface LookRow {
  id: string;
  /** Null once the part is deleted: the row stays so the day's looks stay counted and the stored mesh can still be removed. */
  bomItemId: string | null;
  organizationId: string;
  createdBy: string;
  createdAt: string;
  status: LookStatus;
  provider: string;
  model: string;
  /** The generator's own id of the request. Null until the generator has taken it. */
  requestId: string | null;
  picturePath: string;
  pictureSha256: string;
  filePath: string | null;
  fileBytes: number | null;
  failure: string | null;
  finishedAt: string | null;
}

/** The mesh as the page shows it. */
export interface ReadyLook {
  id: string;
  /** A link to the mesh (GLB), good for an hour. */
  url: string;
  createdAt: string;
  /** The generator's model that made it, as the person may be told. */
  model: string;
  /** The part's picture was replaced since: this look shows the earlier picture. */
  stale: boolean;
}

/** The newest asking when it is not the look shown: one being made, or one that failed. */
export interface LookAttempt {
  id: string;
  status: 'generating' | 'failed';
  createdAt: string;
  /** Why no mesh came of it, in words for the person. */
  failure: string | null;
}

/** What the page needs to show a part's look and to offer making one. */
export interface LookState {
  /** A generator is set up on this server. */
  enabled: boolean;
  /** The part has a picture a look can be made from (PNG or JPEG). */
  picture: boolean;
  look: ReadyLook | null;
  attempt: LookAttempt | null;
}

export type PictureType = 'image/png' | 'image/jpeg';

/** The kind of a stored picture a look can be made from, by its name: PNG and JPEG only (a PDF drawing is not a picture of the part). */
export function pictureTypeOf(path: string | null | undefined): PictureType | null {
  const name = (path ?? '').toLowerCase();
  if (name.endsWith('.png')) return 'image/png';
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg';
  return null;
}

/** The bytes are the picture their name says: a PNG or a JPEG by its first bytes. A renamed file is not sent to the generator. */
export function isPicture(bytes: Buffer, type: PictureType): boolean {
  if (type === 'image/png') return bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

/** The most a picture may weigh to be sent, and the most a mesh may weigh to be kept. */
export const MAX_PICTURE_BYTES = 20 * 1024 * 1024;
export const MAX_LOOK_BYTES = 40 * 1024 * 1024;

/**
 * Why the bytes are not a mesh we keep, or null when they are: a binary glTF 2 (GLB) whose stated length is its own, within the size
 * limit. Checked before anything is stored: the bytes come from outside.
 */
export function glbProblem(bytes: Buffer, maxBytes = MAX_LOOK_BYTES): string | null {
  if (bytes.length > maxBytes) return 'the mesh is larger than is kept';
  if (bytes.length < 20) return 'the mesh is empty';
  if (bytes.readUInt32LE(0) !== 0x46546c67) return 'the file is not a GLB mesh';
  if (bytes.readUInt32LE(4) !== 2) return 'the mesh is not glTF 2';
  if (bytes.readUInt32LE(8) !== bytes.length) return 'the mesh is cut short';
  return null;
}

/** The folder of a part's look, inside its own files: the database refuses a look kept anywhere else (migration 1169). */
export const lookFolderOf = (bomItemId: string): string => `/bom-items/${bomItemId}/look/`;
export const isLookFileOf = (bomItemId: string, path: string): boolean => path.includes(lookFolderOf(bomItemId)) && !path.includes('..');

/** 00:00 UTC of the day `now` is in: the looks of a day are counted from it. */
export function dayStart(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
}

/**
 * How many of the rows are looks the generator was asked for (and so may be billed): every one it took, and every one still being
 * asked. One refused before it reached the generator is not counted.
 */
export function countStarted(rows: Pick<LookRow, 'status' | 'requestId'>[]): number {
  return rows.filter(row => row.requestId !== null || row.status === 'generating').length;
}

/**
 * A look the generator has had for this long is given up (it makes one at a time, so a look can wait behind others); one it never
 * took is given up sooner (the request that asked died).
 */
export const LOOK_TIMEOUT_MS = 45 * 60_000;
export const UNSENT_TIMEOUT_MS = 2 * 60_000;

/** Why a look still being made is given up now, or null while it may still come. */
export function givenUp(row: Pick<LookRow, 'status' | 'requestId' | 'createdAt'>, now: Date): string | null {
  if (row.status !== 'generating') return null;
  const age = now.getTime() - new Date(row.createdAt).getTime();
  if (row.requestId === null) return age > UNSENT_TIMEOUT_MS ? 'The 3D generator was not reached. Make the 3D look again.' : null;
  return age > LOOK_TIMEOUT_MS ? 'The 3D generator took too long. Make the 3D look again.' : null;
}

/** The look a new asking would only repeat: one of the same picture that is ready, or one being made now. */
export function reusable(rows: LookRow[], pictureSha256: string): LookRow | null {
  const generating = rows.find(row => row.status === 'generating');
  if (generating) return generating;
  return rows.find(row => row.status === 'ready' && row.pictureSha256 === pictureSha256) ?? null;
}

/** The look that is shown: the newest one whose mesh is stored. */
export function shownLook(rows: LookRow[]): LookRow | null {
  return rows.find(row => row.status === 'ready' && row.filePath !== null) ?? null;
}

/**
 * What the page is told of a part's looks (the newest first): the newest ready one is the look shown (`url` is the link to its mesh),
 * and the newest asking is told beside it while it is being made or when it failed after that look.
 */
export function stateOf(rows: LookRow[], part: { picturePath: string | null }, enabled: boolean, url: string | null): LookState {
  const ready = shownLook(rows);
  const newest = rows.find(row => row.status !== 'removed') ?? null;
  const attempt: LookAttempt | null = newest && (newest.status === 'generating' || newest.status === 'failed')
    ? { id: newest.id, status: newest.status, createdAt: newest.createdAt, failure: newest.status === 'failed' ? (newest.failure ?? 'The 3D look could not be made.') : null }
    : null;
  return {
    enabled,
    picture: pictureTypeOf(part.picturePath) !== null,
    look: ready && url ? { id: ready.id, url, createdAt: ready.createdAt, model: ready.model, stale: ready.picturePath !== part.picturePath } : null,
    attempt,
  };
}
