'use client';

import { useQuery } from '@tanstack/react-query';

import { Loader2 } from '@/components/ui/icons';
import { ModelViewer } from '@/components/ui/model-viewer';
import { apiClient } from '@/lib/api/client';
import type { BOMItem } from '@/lib/api/hooks/useBOMItems';
import { modelViewerMessage } from '@/lib/cad-uploads/model-viewer-message';

/**
 * The part's 3D model in the preview, in the app's own viewer. The model file is read through a signed link, asked for again when the
 * part's file changes (a rebuilt model is a new file).
 */
export function MiniModel({ item }: { item: BOMItem }) {
  const path = item.file3dPath ?? '';
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['bom-items', item.id, 'file-url', '3d', path],
    queryFn: () => apiClient.get<{ url: string }>(`/bom-items/${item.id}/file-url/3d`, { timeout: 45_000 }),
    enabled: path !== '',
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
  if (data?.url) {
    const faceMap = item.featureGraph?.feature_graph_v2?.metadata.face_map ?? item.featureGraph?.machining_features?.face_map ?? null;
    return (
      <ModelViewer key={data.url} fileUrl={data.url} fileName={(path.split('/').pop() ?? 'model').replace(/^\d+_/, '')} fileType={path.split('.').pop() ?? 'stl'}
        bomItemId={item.id} faceMap={faceMap} {...(item.featureGraph ? { annotationSource: item.featureGraph } : {})} />
    );
  }
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 bg-muted/30 p-6 text-center text-sm text-muted-foreground">
      {path !== '' && isFetching && <Loader2 className="h-5 w-5 animate-spin" />}
      <p>{modelViewerMessage(item, error ? 'The 3D model could not be loaded.' : null)}</p>
      {path !== '' && error && <button type="button" className="font-medium text-foreground underline-offset-2 hover:underline" onClick={() => { void refetch(); }}>Try again</button>}
    </div>
  );
}
