'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Loader2 } from '@/components/ui/icons';
import { ModelViewer } from '@/components/ui/model-viewer';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { apiClient } from '@/lib/api/client';
import type { PartFeature, ShownFeatures } from '@/lib/api/cost-studio-turns';
import type { BOMItem } from '@/lib/api/hooks/useBOMItems';
import { lookModelsApi, type LookState } from '@/lib/api/look-models';
import { modelViewerMessage } from '@/lib/cad-uploads/model-viewer-message';
import { highlightOf, occurrenceOf, pickedFeature } from '@/lib/workspace/features';
import { lookLine, lookOffer, lookPolls, viewOf, type ModelView } from '@/lib/workspace/look';

import { LookViewer } from './LookViewer';
import { MiniDrawing } from './MiniDrawing';

const TONE = { plain: 'text-muted-foreground', busy: 'text-muted-foreground', problem: 'text-destructive' } as const;

/**
 * The part's 3D model in the preview. A part made from a picture can have two: its look (a mesh an open model made from the picture,
 * shown in its own viewer, never measured) and its costed model (the solid the cost is computed from, in the app's own viewer). The
 * bar under the model switches between them, says what the look is, and asks for one to be made.
 *
 * The costed model's file is read through a signed link, asked for again when the part's file changes (a rebuilt model is a new
 * file). `shown` is lit up and zoomed to (all of it, or the one occurrence it names): a lit feature belongs to the costed model, so
 * the preview turns to it. A click on a face of the costed model selects the feature of the part's list (`features`) that has the
 * face; a click on the empty space around the model clears the selection.
 *
 * A part with a 2D drawing attached (the drawing of its STEP model, or the drawing it was built from) has a third view, its drawing,
 * in the same bar. A lit feature turns the preview back to the model, and turning to the drawing lets go of it.
 */
export function MiniModel({ item, features, shown, onShown }: { item: BOMItem; features: PartFeature[]; shown: ShownFeatures | null; onShown: (shown: ShownFeatures | null) => void }) {
  const client = useQueryClient();
  const lookKey = useMemo(() => ['bom-items', item.id, 'look-model'], [item.id]);
  const { data: look } = useQuery({
    queryKey: lookKey,
    queryFn: () => lookModelsApi.latest(item.id),
    refetchInterval: query => lookPolls(query.state.data),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const make = useMutation({
    mutationFn: (again: boolean) => lookModelsApi.make(item.id, again),
    onSuccess: (state: LookState) => { client.setQueryData(lookKey, state); },
  });
  const [chosen, setChosen] = useState<ModelView | null>(null);
  const [onDrawing, setOnDrawing] = useState(false);
  const view = viewOf(look, chosen, shown);
  const hasDrawing = !!item.file2dPath;
  const lit = !!shown && shown.faces.length > 0;
  const drawingShown = hasDrawing && onDrawing && !lit;
  const failed = make.error instanceof Error ? make.error.message : null;
  const line = failed && !make.isPending ? { text: failed, tone: 'problem' as const } : lookLine(look, view);
  const offer = lookOffer(look);
  const choose = (next: string) => {
    if (next === 'drawing') {
      setOnDrawing(true);
      if (shown) onShown(null);
      return;
    }
    if (next !== 'look' && next !== 'costed') return;
    setOnDrawing(false);
    setChosen(next);
    // The look has no faces to light up: going to it lets go of the feature that kept the costed model in view.
    if (next === 'look' && shown) onShown(null);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1">
        {drawingShown ? <MiniDrawing item={item} />
          : view === 'look' && look?.look ? <LookViewer url={look.look.url} /> : <CostedModel item={item} features={features} shown={shown} onShown={onShown} />}
      </div>
      {(hasDrawing || (!!look && (!!look.look || !!line || !!offer))) && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border bg-background px-3 py-1.5" data-testid="look-bar">
          {(!!look?.look || hasDrawing) && (
            <Tabs value={drawingShown ? 'drawing' : view} onValueChange={choose}>
              <TabsList className="h-8">
                {look?.look && <TabsTrigger value="look" className="px-2.5 py-1 text-xs">Real look</TabsTrigger>}
                <TabsTrigger value="costed" className="px-2.5 py-1 text-xs">{look?.look ? 'Costed model' : '3D model'}</TabsTrigger>
                {hasDrawing && <TabsTrigger value="drawing" className="px-2.5 py-1 text-xs">2D drawing</TabsTrigger>}
              </TabsList>
            </Tabs>
          )}
          {line && (
            <p className={`flex min-w-0 flex-1 basis-40 items-center gap-1.5 text-xs ${TONE[line.tone]}`} role={line.tone === 'problem' ? 'alert' : 'status'}>
              {line.tone === 'busy' && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />}
              <span>{line.text}</span>
            </p>
          )}
          {offer && (
            <Button type="button" variant="outline" size="sm" className="ml-auto h-8 shrink-0 text-xs" disabled={make.isPending} onClick={() => { make.mutate(offer.again); }}>
              {make.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              {offer.label}
            </Button>
          )}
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
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 bg-muted/30 p-6 text-center text-sm text-muted-foreground">
      {path !== '' && isFetching && <Loader2 className="h-5 w-5 animate-spin" />}
      <p>{modelViewerMessage(item, error ? 'The 3D model could not be loaded.' : null)}</p>
      {path !== '' && error && <button type="button" className="font-medium text-foreground underline-offset-2 hover:underline" onClick={() => { void refetch(); }}>Try again</button>}
    </div>
  );
}
