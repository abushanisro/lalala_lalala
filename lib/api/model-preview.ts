import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { previewPollMs } from '@/lib/models/model-view';
import { mergeModelViews, ModelViewWatcher, type ListedModel, type ModelViewRow } from '@/lib/models/model-view-watch';

import { apiClient } from './client';
import { useAuthEnabledWith } from './hooks/useAuthEnabled';
import { BACKOFF_CAP_MS } from './poll-backoff';

/**
 * Where a part's 3D model stands for viewing (backend modules/model-previews):
 *   none       the part has no 3D model, or one no browser draws;
 *   preparing  its mesh is being made on the server: ask again shortly;
 *   ready      draw modelUrl, showing posterUrl while it downloads;
 *   failed     it could not be prepared; message says why.
 */
export interface ModelPreview {
  status: 'none' | 'preparing' | 'ready' | 'failed';
  /** The mesh to draw (STL), a link good for an hour. */
  modelUrl?: string;
  /** The mesh's file name, as the person named the model. */
  fileName?: string;
  /** A picture of the model. */
  posterUrl?: string;
  message?: string;
  /** The file holds no 3D shape at all (a specification listed in an assembly as a name only): nothing to try again; add its 2D document. */
  noShape?: boolean;
}

export const modelPreviewApi = {
  /** GET /bom-items/:id/model-preview. Asking also moves a waiting model to the front of the server's queue. */
  get: (itemId: string) => apiClient.get<ModelPreview>(`/bom-items/${itemId}/model-preview`, { timeout: 30_000 }),
  /** POST /bom-items/:id/model-preview/retries: another try of a model that could not be prepared. */
  retry: (itemId: string) => apiClient.post<ModelPreview>(`/bom-items/${itemId}/model-preview/retries`, {}, { timeout: 30_000 }),
  /** GET /model-views: what a list shows of the models of up to 100 parts, as they stand now. Null when it could not be read. */
  views: async (itemIds: string[]): Promise<ModelViewRow[] | null> =>
    (await apiClient.get<{ items: ModelViewRow[] }>(`/model-views?itemIds=${itemIds.join(',')}`, { timeout: 30_000, silent: true }))?.items ?? null,
};

export const modelPreviewKey = (itemId: string | undefined) => ['bom-items', itemId, 'model-preview'] as const;

/**
 * The preview of a part's model, asked again by itself while the model is being prepared. Nothing has to be clicked: the answer
 * turns to `ready` and the viewer draws the mesh. When that happens the lists are read again, so the part's row gets its picture.
 */
export function useModelPreview(itemId: string | undefined) {
  const queryClient = useQueryClient();
  const waitingSince = useRef<number | null>(null);
  const query = useQuery({
    queryKey: modelPreviewKey(itemId),
    queryFn: () => (itemId ? modelPreviewApi.get(itemId) : Promise.reject(new Error('No part to ask about.'))),
    enabled: useAuthEnabledWith(!!itemId),
    // The links live an hour and the server hands the same ones out again; a ready answer is good for a while.
    staleTime: 20 * 60_000,
    refetchOnWindowFocus: false,
    refetchInterval: (current) => {
      if (current.state.status === 'error') return Math.min(6_000 * 2 ** Math.min(current.state.fetchFailureCount, 4), BACKOFF_CAP_MS);
      if (current.state.data?.status !== 'preparing') return false;
      waitingSince.current ??= Date.now();
      return previewPollMs(Date.now() - waitingSince.current);
    },
  });

  const status = query.data?.status;
  const wasPreparing = useRef(false);
  useEffect(() => {
    if (status === 'preparing') wasPreparing.current = true;
    else if (status === 'ready' && wasPreparing.current) {
      wasPreparing.current = false;
      waitingSince.current = null;
      // Only the lists: a page showing this part keeps its viewer as it is (the mesh is on screen already).
      void queryClient.invalidateQueries({ queryKey: ['bom-items', 'list'] });
    }
  }, [status, queryClient]);

  return query;
}

// One watcher for the page: every list row whose model is being prepared shares its one loop. It writes into whichever query
// client asked last, which is the application's only one.
let listClient: QueryClient | null = null;
const listWatcher = new ModelViewWatcher({
  fetchViews: (ids) => modelPreviewApi.views(ids),
  apply: (rows) => {
    listClient?.setQueriesData<{ items: ListedModel[] }>({ queryKey: ['bom-items', 'list'] }, (list) => {
      if (!list?.items) return list;
      const items = mergeModelViews(list.items, rows);
      return items === list.items ? list : { ...list, items: [...items] };
    });
  },
});

/**
 * While `awaiting` (the part's row is on screen and its model is being prepared), the row is kept up to date: it takes its mesh
 * and its picture as soon as the server has them, without the list being read again.
 */
export function useModelViewWatch(itemId: string, awaiting: boolean): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!awaiting) return undefined;
    listClient = queryClient;
    return listWatcher.watch(itemId);
  }, [itemId, awaiting, queryClient]);
}
