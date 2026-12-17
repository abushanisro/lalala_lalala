'use client';

import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';

import { Loader2 } from '@/components/ui/icons';
import { ModelViewer } from '@/components/ui/model-viewer';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { apiClient } from '@/lib/api/client';
import type { PartFeature, ShownFeatures } from '@/lib/api/cost-studio-turns';
import type { BOMItem } from '@/lib/api/hooks/useBOMItems';
import { modelViewerMessage } from '@/lib/cad-uploads/model-viewer-message';
import { highlightOf, occurrenceOf, pickedFeature } from '@/lib/workspace/features';

import { MiniDrawing } from './MiniDrawing';
import { UploadModelPrompt } from './UploadModelPrompt';

/**
 * The part's 3D model in the preview: its own CAD file, the solid the cost is computed from, in the app's own viewer. No model is ever
 * made from a drawing or a picture: a part with only a drawing shows its drawing.
 *
 * The model's file is read through a signed link, asked for again when the part's file changes. `shown` is lit up and zoomed to (all
 * of it, or the one occurrence it names). A click on a face of the model selects the feature of the part's list (`features`) that has
 * the face; a click on the empty space around the model clears the selection.
 *
 * A part with a 2D drawing attached has a second view, its drawing, in a bar under the model. A lit feature turns the preview back
 * to the model, and turning to the drawing lets go of it.
 */
export function MiniModel({ item, features, shown, onShown }: { item: BOMItem; features: PartFeature[]; shown: ShownFeatures | null; onShown: (shown: ShownFeatures | null) => void }) {
  const [chosen, setChosen] = useState<'model' | 'drawing' | null>(null);
  const hasDrawing = !!item.file2dPath;
  const lit = !!shown && shown.faces.length > 0;
  // Until the person chooses, a part with a model opens on the model; a part with only a drawing opens on the drawing.
  const opensOnModel = !!item.file3dPath;
  const drawingShown = hasDrawing && (chosen ?? (opensOnModel ? 'model' : 'drawing')) === 'drawing' && !lit;
  const choose = (next: string) => {
    setChosen(next === 'drawing' ? 'drawing' : 'model');
    if (next === 'drawing' && shown) onShown(null);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1">
        {drawingShown ? <MiniDrawing item={item} /> : <CostedModel item={item} features={features} shown={shown} onShown={onShown} />}
      </div>
      {hasDrawing && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border bg-background px-3 py-1.5" data-testid="view-bar">
          <Tabs value={drawingShown ? 'drawing' : 'model'} onValueChange={choose}>
            <TabsList className="h-8">
              <TabsTrigger value="model" className="px-2.5 py-1 text-xs">3D model</TabsTrigger>
              <TabsTrigger value="drawing" className="px-2.5 py-1 text-xs">2D drawing</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      )}
    </div>
  );
}

/** The solid the cost is computed from, in the app's own viewer. */
function CostedModel({ item, features, shown, onShown }: { item: BOMItem; features: PartFeature[]; shown: ShownFeatures | null; onShown: (shown: ShownFeatures | null) => void }) {
  const highlight = useMemo(() => highlightOf(shown), [shown]);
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
        bomItemId={item.id} faceMap={faceMap} {...(item.featureGraph ? { annotationSource: item.featureGraph } : {})}
        highlightOccurrences={highlight} selectedOccurrenceIndex={occurrenceOf(shown)}
        onBrepFacePick={faceId => { const picked = pickedFeature(features, faceId, shown); if (picked) onShown(picked); }} onEmptySpaceClick={() => { if (shown) onShown(null); }} />
    );
  }
  // A part with only its drawing: its own model can be uploaded here, and it is then costed from it.
  if (path === '' && item.itemType === 'child_part' && item.file2dPath) return <UploadModelPrompt itemId={item.id} />;
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 bg-muted/30 p-6 text-center text-sm text-muted-foreground">
      {path !== '' && isFetching && <Loader2 className="h-5 w-5 animate-spin" />}
      <p>{modelViewerMessage(item, error ? 'The 3D model could not be loaded.' : null)}</p>
      {path !== '' && error && <button type="button" className="font-medium text-foreground underline-offset-2 hover:underline" onClick={() => { void refetch(); }}>Try again</button>}
    </div>
  );
}
