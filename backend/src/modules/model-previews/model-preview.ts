// The rules of a model preview that need no database, engine or store: what kind of file a stored model is, where what is made from
// it is kept, how a failed attempt is classed and when it is tried again, and what a person is told. Pure.
import { isAxiosError } from 'axios';

/** 'cad': a mesh has to be made from it before a browser can draw it. 'mesh': drawn as it is. */
export type PreviewKind = 'cad' | 'mesh';

const KIND_BY_EXTENSION: Partial<Record<string, PreviewKind>> = { step: 'cad', stp: 'cad', iges: 'cad', igs: 'cad', stl: 'mesh', obj: 'mesh' };

/** The kind of a stored model file, by its extension; null for a file that is not previewed. The same rule as the database's model_preview_kind (migration 1171). */
export function previewKindOf(path: string | null | undefined): PreviewKind | null {
  const extension = /\.([A-Za-z0-9]+)$/.exec(path ?? '')?.[1]?.toLowerCase();
  return (extension ? KIND_BY_EXTENSION[extension] : undefined) ?? null;
}

const withoutExtension = (path: string): string => path.replace(/\.[A-Za-z0-9]+$/, '');

/**
 * Where the mesh made from a CAD file is kept: beside the file, under the file's own name. The name is the file's alone (it starts
 * with the moment it was stored), so preparing the same file twice writes the same object: a retry leaves nothing behind.
 */
export const meshPathFor = (sourcePath: string): string => `${withoutExtension(sourcePath)}.stl`;
/** Where the poster of a stored model is kept: beside the file. */
export const posterPathFor = (sourcePath: string): string => `${withoutExtension(sourcePath)}.poster.webp`;
/** A stored file's name as a person named it: without its folders and the timestamp it was stored under. */
export const fileNameOf = (path: string): string => (path.split('/').pop() ?? path).replace(/^\d+_/, '');

/** A row of model_previews (migration 1171). */
export interface ModelPreviewRow {
  source_path: string;
  organization_id: string | null;
  kind: PreviewKind;
  status: 'queued' | 'running' | 'ready' | 'failed';
  attempts: number;
  run_after: string;
  requested_at: string | null;
  mesh_path: string | null;
  poster_path: string | null;
  thumbnail: string | null;
  triangles: number | null;
  error_code: string | null;
  error_detail: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

/** Why an attempt failed, as the row records it. `retryInSeconds` null: given up. */
export interface PreviewFailure {
  code: PreviewFailureCode;
  /** For the people who run the service: what happened, as exactly as is known. Never shown to a user. */
  detail: string;
  retryInSeconds: number | null;
}

export type PreviewFailureCode = 'no_geometry' | 'engine_rejected' | 'source_missing' | 'mesh_too_large' | 'conversion_timeout' | 'service_unavailable' | 'worker_crashed';

/** The file itself cannot be prepared: trying again cannot help. */
export class UnpreparableModel extends Error {
  constructor(readonly code: Extract<PreviewFailureCode, 'no_geometry' | 'source_missing' | 'mesh_too_large'>, message: string) {
    super(message);
  }
}

/** The engine's answers that are a verdict on the file: bad request, too large, wrong type, unreadable. */
const FILE_PROBLEM_STATUSES = new Set([400, 413, 415, 422]);
/** A model that takes too long is tried this often in all; then it is the file that is at fault, not the moment. */
export const MAX_TIMEOUT_ATTEMPTS = 3;
/** The service being down or busy is waited out this often (about an hour with the delays below) before the preview is closed. */
export const MAX_SERVICE_ATTEMPTS = 8;
const FIRST_RETRY_SECONDS = 30;
const LONGEST_RETRY_SECONDS = 900;

/** The wait before the next attempt: 30 s, doubling, at most 15 minutes. */
export const retryDelaySeconds = (attempts: number): number => Math.min(LONGEST_RETRY_SECONDS, FIRST_RETRY_SECONDS * 2 ** Math.max(0, attempts - 1));

function engineDetail(data: unknown): string | undefined {
  try {
    const body = (Buffer.isBuffer(data) || data instanceof ArrayBuffer ? JSON.parse(Buffer.from(data as ArrayBuffer).toString('utf8')) : data) as { detail?: unknown; error?: unknown } | null;
    const detail = body?.detail ?? body?.error;
    return typeof detail === 'string' ? detail : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What an attempt's error means for the row. Only a verdict on the file is final at once. A timeout is the file's fault once it has
 * happened MAX_TIMEOUT_ATTEMPTS times. Everything else (the engine down, restarting, busy, the store unreachable, this process
 * misconfigured) is the service's: waited out with growing delays, and even when given up on, tried again later (migration 1171).
 */
export function classifyFailure(error: unknown, attempts: number): PreviewFailure {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 400);
  if (error instanceof UnpreparableModel) return { code: error.code, detail: message, retryInSeconds: null };
  if (isAxiosError(error)) {
    const status = error.response?.status;
    if (status && FILE_PROBLEM_STATUSES.has(status)) {
      const detail = engineDetail(error.response?.data);
      if (detail && /no solid geometry/i.test(detail)) return { code: 'no_geometry', detail: detail.slice(0, 400), retryInSeconds: null };
      return { code: 'engine_rejected', detail: (engineDetail(error.response?.data) ?? `The CAD engine answered ${status}.`).slice(0, 400), retryInSeconds: null };
    }
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT' || /timeout/i.test(error.message)) {
      return { code: 'conversion_timeout', detail: message, retryInSeconds: attempts < MAX_TIMEOUT_ATTEMPTS ? retryDelaySeconds(attempts) : null };
    }
  }
  return { code: 'service_unavailable', detail: message, retryInSeconds: attempts < MAX_SERVICE_ATTEMPTS ? retryDelaySeconds(attempts) : null };
}

/** What a person is told when their model could not be prepared. Fixed sentences: an error's own text can carry paths or internals. */
const FAILURE_MESSAGES: Partial<Record<string, string>> & Record<PreviewFailureCode, string> = {
  no_geometry: 'This entry has no 3D shape: it is a specification or a note listed in the assembly (a name only), or an empty file. Add its 2D document (PDF) to keep it with this entry.',
  engine_rejected: 'This file could not be read as a 3D model. Check that it opens in your CAD system, export it again as STEP, and upload it.',
  source_missing: 'The model file is no longer in storage. Upload it again.',
  mesh_too_large: 'This model is too detailed to show in the browser. Download it to open it in your CAD system.',
  conversion_timeout: 'This model took too long to prepare for viewing. Try again, or download it to open it in your CAD system.',
  service_unavailable: 'The 3D service is unavailable right now. The model is prepared by itself as soon as it is back.',
  worker_crashed: 'Preparing this model stopped unexpectedly. Try again, or download it to open it in your CAD system.',
};

export const failureMessage = (code: string | null): string =>
  FAILURE_MESSAGES[code ?? ''] ?? 'This model could not be prepared for viewing.';

/**
 * What a viewer is told about a part's model:
 *   none       the part has no 3D model, or one that is never drawn (a format no browser or engine here reads);
 *   preparing  its mesh is being made: ask again shortly;
 *   ready      the mesh can be drawn (and the poster shown while it downloads, when there is one);
 *   failed     it could not be prepared; `message` says why. `noShape`: the file holds no 3D shape at all (a specification listed in an
 *              assembly as a name only): there is nothing to try again, its 2D document is what it has.
 */
export type PreviewStatus = 'none' | 'preparing' | 'ready' | 'failed';

export interface PreviewState {
  status: PreviewStatus;
  /** The stored mesh to draw (ready). */
  meshPath?: string;
  posterPath?: string;
  message?: string;
  noShape?: boolean;
}

/** The state of the part showing `shownPath`, given the preview row that covers that file (none yet: null). */
export function previewStateOf(shownPath: string | null | undefined, row: ModelPreviewRow | null): PreviewState {
  const kind = previewKindOf(shownPath);
  if (!shownPath || !kind) return { status: 'none' };
  const poster = row?.status === 'ready' && row.poster_path ? { posterPath: row.poster_path } : {};
  // A mesh is drawn as it is, whatever became of its picture.
  if (kind === 'mesh') return { status: 'ready', meshPath: shownPath, ...poster };
  if (row?.status === 'ready' && row.mesh_path) return { status: 'ready', meshPath: row.mesh_path, ...poster };
  if (row?.status === 'failed') return { status: 'failed', message: failureMessage(row.error_code), ...(row.error_code === 'no_geometry' ? { noShape: true } : {}) };
  return { status: 'preparing' };
}

/** How long ago a person last asked for this preview counts as "still looking at it": no need to move it to the front again. */
const REQUEST_FRESH_MS = 15_000;

/**
 * Whether a person opening the part should touch the queue: no row yet, a waiting row not asked for lately, or (when they ask for
 * another try) a row given up on. A running or ready row needs nothing. A failed one is passed on too: the database decides whether
 * it may be tried again (the person asked, or it was the service's fault: migration 1171 request_model_preview).
 */
export function needsRequest(row: ModelPreviewRow | null, now: number): boolean {
  if (!row) return true;
  if (row.status === 'failed') return true;
  if (row.status !== 'queued') return false;
  return !row.requested_at || now - Date.parse(row.requested_at) > REQUEST_FRESH_MS;
}
