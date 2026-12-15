import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { aiSubjectHeaders } from '@/lib/ai/subject';
import { spendingAi } from '@/lib/ai/usage-events';

import { apiClient } from './client';
import { useAuthEnabledWith } from './hooks/useAuthEnabled';

import type { ModelPreview } from './model-preview';

/**
 * A part's solid built from its vector PDF drawing (backend modules/drawing-readings/drawing-models.service.ts): every size in it is a
 * size printed on the drawing, and it is measured against the drawing's lines and sizes.
 *   building      being built (a minute or two): ask again shortly;
 *   verified      every line and printed size checks out: it is the part's 3D model, and the part is costed from it;
 *   needs_review  built, but something an engineer must look at (`mismatches`, `review`): the part keeps its drawing-measured cost until
 *                 an engineer approves the solid;
 *   not_built, not_vector, failed   none was built; `reason` says why.
 */
export type DrawingModelStatus = 'building' | 'verified' | 'needs_review' | 'not_built' | 'not_vector' | 'failed';

/**
 * What a page of a drawing file is (cad-engine drawing3d/document.py): `vector` CAD lines and text, `mixed` CAD lines and pictures,
 * `bitmap` a picture of a drawing, `outlined` lines whose text was turned into outlines, `text_only` a page of notes, `blank`.
 */
export type DrawingPageClass = 'vector' | 'mixed' | 'bitmap' | 'outlined' | 'text_only' | 'blank';

export interface DrawingDocument {
  pageCount: number;
  /** The sheet the solid is built from. */
  read: number;
  pages: { page: number; class: DrawingPageClass; readable: boolean; pxPerMm: number | null; sheet: { n: number; of: number } | null }[];
}

export interface DrawingModel {
  id: string;
  status: DrawingModelStatus;
  reason: string | null;
  /** Built from the drawing the part has now. */
  current: boolean;
  /** The part's 3D model is this solid. */
  adopted: boolean;
  approvedAt: string | null;
  createdAt: string;
  finishedAt: string | null;
  mismatches: string[];
  review: string[];
  views: { checked: number; of: number };
  sizes: { checked: number; of: number };
  versions: { sheet: string | null; interpreter: string | null; model: string | null; builder: string | null; verifier: string | null };
  /**
   * The unit the drawing's numbers are printed in, kept with the solid (every size of the solid is in millimetres): `converted` when they
   * were inches, `confirmed` when nothing about the unit is left for an engineer, `why` in the engine's own words. Null: no solid, or one
   * built before units were recorded.
   */
  units?: { unit: 'mm' | 'inch' | null; status: string; converted: boolean; confirmed: boolean; why: string | null } | null;
  /**
   * The drawing file's sheets, each with what it is, and the one the solid is built from (`read`). `pxPerMm`: the pixels along one
   * millimetre of paper of a sheet that is a picture. Null: the file is no PDF, or it was built before its pages were classed.
   */
  document?: DrawingDocument | null;
  /** The solid (STEP), a link good for an hour. */
  stepUrl: string | null;
  /** The solid as the page draws it: its mesh, made by the queue that prepares every stored model (null: no solid was built). */
  preview: ModelPreview | null;
}

/**
 * What the page says of the unit of a solid built from a drawing. Nothing for a drawing in millimetres whose unit is confirmed; that its
 * sizes were converted, for one in inches; and, in the engine's own words, what an engineer must confirm when the unit is not certain.
 */
export function drawingUnitText(units: DrawingModel['units']): string | null {
  if (!units) return null;
  if (!units.confirmed) return `Unit to confirm: ${units.why ?? "the drawing does not say what unit its numbers are in"}.`;
  return units.converted ? 'Dimensioned in inches: every size of this model is converted to millimetres (25.4 mm to the inch).' : null;
}

const SHEET_WORDS: Record<DrawingPageClass, { one: string; many: string }> = {
  vector: { one: 'has drawn lines', many: 'have drawn lines' },
  mixed: { one: 'has drawn lines and pictures', many: 'have drawn lines and pictures' },
  bitmap: { one: 'is a picture', many: 'are pictures' },
  outlined: { one: 'has lines but no text', many: 'have lines but no text' },
  text_only: { one: 'is text only', many: 'are text only' },
  blank: { one: 'is blank', many: 'are blank' },
};
const SHEET_ORDER: DrawingPageClass[] = ['vector', 'mixed', 'bitmap', 'outlined', 'text_only', 'blank'];

const joined = (parts: string[]): string => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.slice(-1).join('')}` : parts.join(''));

/** "2", "1 and 3", "1 to 4 and 7": page numbers as a person lists them. */
function sheetList(pages: number[]): string {
  const runs: { from: number; to: number }[] = [];
  for (const page of pages) {
    const last = runs.at(-1);
    if (last && page === last.to + 1) last.to = page;
    else runs.push({ from: page, to: page });
  }
  return joined(runs.flatMap(run => (run.to - run.from >= 2 ? [`${run.from} to ${run.to}`] : run.to > run.from ? [String(run.from), String(run.to)] : [String(run.from)])));
}

/** "about 12 pixels per mm of paper", or a range when the pictures differ. */
function pixelText(values: (number | null)[]): string {
  const known = values.filter((v): v is number => typeof v === 'number' && v > 0).map(v => Math.round(v));
  if (known.length === 0) return '';
  const low = Math.min(...known);
  const high = Math.max(...known);
  return ` (about ${low === high ? String(low) : `${low} to ${high}`} pixels per mm of paper)`;
}

/**
 * What the page says of the drawing file's sheets. Nothing for a drawing of one sheet of CAD lines. For any other: what each sheet is,
 * the pixels per millimetre of paper of the sheets that are pictures, and, when the file has more than one sheet with something on it,
 * that the model is built from one sheet only.
 */
export function drawingSheetsText(document: DrawingModel['document']): string | null {
  if (!document || document.pages.length === 0) return null;
  const { pages, pageCount } = document;
  const pixels = (kind: DrawingPageClass, of: DrawingDocument['pages']) => (kind === 'bitmap' ? pixelText(of.map(page => page.pxPerMm)) : '');
  const groups = SHEET_ORDER.map(kind => ({ kind, of: pages.filter(page => page.class === kind) })).filter(group => group.of.length > 0);
  if (pageCount === 1) {
    if (pages.every(page => page.readable)) return null;
    return groups.map(group => `The sheet ${SHEET_WORDS[group.kind].one}${pixels(group.kind, group.of)}.`).join(' ');
  }
  const said = groups.length === 1 && pages.length === pageCount
    ? groups.map(group => `All ${pageCount} sheets ${SHEET_WORDS[group.kind].many}${pixels(group.kind, group.of)}.`).join('')
    : `${pageCount} sheets: ${[
      ...groups.map(group => `${group.of.length === 1 ? 'sheet' : 'sheets'} ${sheetList(group.of.map(page => page.page))} ${SHEET_WORDS[group.kind][group.of.length === 1 ? 'one' : 'many']}${pixels(group.kind, group.of)}`),
      ...(pages.length < pageCount ? [`${pageCount - pages.length} more were not looked at`] : []),
    ].join('; ')}.`;
  const built = pages.some(page => page.page === document.read && page.readable);
  return built && drawingHasUnreadSheets(document) ? `${said} The model is built from sheet ${document.read} only: the other sheets are not checked against it.` : said;
}

/** Whether the drawing has sheets, beside the one the model is built from, that nothing was checked against. */
export function drawingHasUnreadSheets(document: DrawingModel['document']): boolean {
  if (!document) return false;
  return document.pageCount > document.pages.length || document.pages.some(page => page.page !== document.read && page.class !== 'blank');
}

export const drawingModelsApi = {
  /** GET /drawing-readings/parts/:id/model: the part's latest build, or null when none was started. */
  get: (itemId: string) => apiClient.get<DrawingModel | null>(`/drawing-readings/parts/${itemId}/model`, { timeout: 30_000 }),
  /** POST /drawing-readings/parts/:id/model: starts a build (spends AI: the drawing's views and features are named by the model). */
  build: (itemId: string) => spendingAi(apiClient.post<DrawingModel>(`/drawing-readings/parts/${itemId}/model`, undefined, { timeout: 60_000, retry: false, headers: aiSubjectHeaders() })),
  /** POST /drawing-readings/parts/:id/model-approvals: an engineer's approval of a solid waiting for review. */
  approve: (itemId: string) => apiClient.post<DrawingModel>(`/drawing-readings/parts/${itemId}/model-approvals`, undefined, { timeout: 120_000, retry: false }),
};

export const drawingModelKey = (itemId: string | undefined) => ['bom-items', itemId, 'drawing-model'] as const;

/** How often a build being made (or its mesh being prepared) is asked about. */
const BUILDING_POLL_MS = 4_000;

/** The part's latest solid from its drawing, asked again by itself while it is being built. */
export function useDrawingModel(itemId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: drawingModelKey(itemId),
    queryFn: () => (itemId ? drawingModelsApi.get(itemId) : Promise.reject(new Error('No part to ask about.'))),
    enabled: useAuthEnabledWith(!!itemId && enabled),
    // The STEP link lives an hour; a finished build does not change.
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    // asked again while the solid is built, and while its mesh is prepared for viewing
    refetchInterval: current => {
      const model = current.state.data;
      return model?.status === 'building' || model?.preview?.status === 'preparing' ? BUILDING_POLL_MS : false;
    },
  });
}

/** Starting a build, and approving one: both read the build again, and an approval reads the part again (it has a model now). */
export function useDrawingModelActions(itemId: string | undefined) {
  const queryClient = useQueryClient();
  const settled = (model: DrawingModel) => {
    queryClient.setQueryData(drawingModelKey(itemId), model);
    if (model.adopted) void queryClient.invalidateQueries({ queryKey: ['bom-items'] });
  };
  const part = () => itemId ?? Promise.reject(new Error('No part to build a model for.'));
  const build = useMutation({ mutationFn: async () => drawingModelsApi.build(await part()), onSuccess: settled });
  const approve = useMutation({ mutationFn: async () => drawingModelsApi.approve(await part()), onSuccess: settled });
  return { build, approve };
}

/**
 * Where a part's geometry comes from (backend modules/drawing-readings/geometry-state.ts). It is not stored: it follows from the part's
 * files and from the builds of its drawing that were made its model, so it is always what those records say.
 *   native         the customer's own CAD model (or board files);
 *   reconstructed  a solid built from the part's drawing: verified against it, or approved by an engineer (who, and when);
 *   drawing_only   no solid: the part is read and costed from its drawing;
 *   none           neither a model nor a drawing.
 * No part is ever "estimated": nothing makes a shape from pixels or from a guess.
 */
export interface GeometryState {
  state: 'native' | 'reconstructed' | 'drawing_only' | 'none';
  /** One sentence, as the server words it. */
  says: string;
  reconstruction: {
    buildId: string;
    /** unsupported: the build's record shows neither a passed check nor an approval. */
    validation: 'verified' | 'approved' | 'unsupported';
    builder: string | null;
    verifier: string | null;
    unit: 'mm' | 'inch' | null;
    unitConverted: boolean;
    approvedBy: { id: string; name: string | null } | null;
    approvedAt: string | null;
    adoptedAt: string | null;
    /** False: the part's drawing was replaced after this solid was built from the earlier one. */
    fromCurrentDrawing: boolean;
  } | null;
}

/** Under ['bom-items']: a new file, an approval or an adoption refreshes it with the part. */
export const geometryStateKey = (itemId: string | undefined) => ['bom-items', itemId, 'geometry'] as const;

export function useGeometryState(itemId: string | undefined) {
  return useQuery({
    queryKey: geometryStateKey(itemId),
    queryFn: () => (itemId ? apiClient.get<GeometryState>(`/drawing-readings/parts/${itemId}/geometry`) : Promise.reject(new Error('No part to ask about.'))),
    enabled: useAuthEnabledWith(!!itemId),
    staleTime: 30_000,
  });
}

/**
 * The few words a part's page shows for its geometry, and the sentence behind them. `attention`: something a person should look at (a
 * solid whose record does not support it, or one built from a drawing that was since replaced). Null: nothing to show.
 */
export function geometryChip(geometry: GeometryState | null | undefined): { label: string; detail: string; attention: boolean } | null {
  if (!geometry || geometry.state === 'none') return null;
  if (geometry.state === 'native') return { label: 'CAD model', detail: geometry.says, attention: false };
  if (geometry.state === 'drawing_only') return { label: 'Drawing only', detail: geometry.says, attention: false };
  const built = geometry.reconstruction;
  const label = built?.validation === 'approved' ? 'Model from drawing: approved' : built?.validation === 'verified' ? 'Model from drawing: verified' : 'Model from drawing: not validated';
  const extra = [
    built?.unitConverted ? 'Its sizes were converted from inches.' : null,
    built && !built.fromCurrentDrawing ? "The part's drawing was replaced since: this model is of the earlier drawing." : null,
    built?.builder || built?.verifier ? `Builder ${built.builder ?? 'unknown'}, checker ${built.verifier ?? 'unknown'}.` : null,
  ].filter((line): line is string => line !== null);
  return { label, detail: [geometry.says, ...extra].join(' '), attention: built?.validation === 'unsupported' || built?.fromCurrentDrawing === false };
}

/**
 * What a saved cost says of the geometry it was made from (the state kept with the applied scenario, not the part's state now), and
 * the sentence behind it. Null for a cost applied before the state was recorded, or for a part with neither a model nor a drawing.
 */
export function costGeometryText(geometry: GeometryState | null | undefined): { text: string; detail: string; attention: boolean } | null {
  const chip = geometryChip(geometry);
  if (!chip || !geometry) return null;
  const validation = geometry.reconstruction?.validation;
  const text = geometry.state === 'native' ? 'Costed from the CAD model'
    : geometry.state === 'drawing_only' ? 'Costed from the drawing (no 3D model)'
      : `Costed from a model built from the drawing: ${validation === 'approved' ? 'approved' : validation === 'verified' ? 'verified' : 'not validated'}`;
  return { text, detail: chip.detail, attention: chip.attention };
}

