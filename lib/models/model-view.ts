/**
 * A part's 3D model as a browser sees it. A browser draws a triangle mesh; a CAD file (STEP, IGES) becomes one on the server, by
 * itself, a moment after it is stored, and the part is then pointed at the mesh. These are the small rules the pages share while
 * that is under way. Pure, so they are tested without a browser.
 */

/** 'cad': a mesh is made from it on the server. 'mesh': drawn as it is. null: never drawn. The same rule as the backend's. */
export type ModelFileKind = 'cad' | 'mesh' | null;

const KIND_BY_EXTENSION: Partial<Record<string, Exclude<ModelFileKind, null>>> = { step: 'cad', stp: 'cad', iges: 'cad', igs: 'cad', stl: 'mesh', obj: 'mesh' };

/** The kind of a model file, by its path or link (a link's query string is ignored). */
export function modelFileKind(path: string | null | undefined): ModelFileKind {
  const extension = /\.([A-Za-z0-9]+)$/.exec((path ?? '').split('?')[0] ?? '')?.[1]?.toLowerCase();
  return (extension ? KIND_BY_EXTENSION[extension] : undefined) ?? null;
}

/**
 * How long after a part's model was stored its mesh is still expected by itself. A model is normally ready within seconds, a large
 * upload within minutes; past this the part either could not be prepared or waits on a service that is down, and a list stops
 * showing it as on its way (the part's own viewer always says exactly where it stands).
 */
export const MODEL_VIEW_EXPECTED_WITHIN_MS = 15 * 60_000;

/** The part shows a CAD file stored a short while ago: its mesh and its picture are on their way. */
export function isAwaitingModelView(item: { file3dPath?: string | null | undefined; updatedAt?: string | null | undefined }, now: number): boolean {
  if (modelFileKind(item.file3dPath) !== 'cad') return false;
  const storedAt = Date.parse(item.updatedAt ?? '');
  return Number.isFinite(storedAt) && now - storedAt < MODEL_VIEW_EXPECTED_WITHIN_MS;
}

/**
 * How long a viewer waits before asking again whether its model is ready: quickly at first (most are ready within seconds), then
 * less often, so a model that takes minutes or waits behind a large upload is not asked about every second.
 */
export function previewPollMs(waitedMs: number): number {
  if (waitedMs < 20_000) return 1_500;
  if (waitedMs < 120_000) return 3_000;
  return 6_000;
}
