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
