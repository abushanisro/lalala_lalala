'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Loader2 } from '@/components/ui/icons';
import { ModelViewer } from '@/components/ui/model-viewer';
import { drawingHasUnreadSheets, drawingSheetsText, drawingUnitText, useDrawingModel, useDrawingModelActions, type DrawingModel } from '@/lib/api/drawing-models';
import type { BOMItem } from '@/lib/api/hooks/useBOMItems';

/** How many of the items to check are listed before "and N more". */
const LISTED = 6;

/**
 * The 3D model of a part that has only its PDF drawing: built from the drawing's printed sizes and checked against its lines and sizes
 * (lib/api/drawing-models.ts). A verified one is the part's model (the part then shows it as any model); one that needs review is shown
 * here with what an engineer must look at, and is the part's model only once approved. Until then the part keeps its drawing-measured cost.
 */
export function DrawingModelPanel({ item }: { item: Pick<BOMItem, 'id' | 'file2dPath'> }) {
  const isPdf = /\.pdf$/i.test(item.file2dPath ?? '');
  const { data: model, isLoading, error, refetch } = useDrawingModel(item.id, isPdf);
  const { build, approve } = useDrawingModelActions(item.id);
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [listed, setListed] = useState(false);

  // A build that finished verified is the part's model now: the part is read again, and shows it as any model.
  const adopted = model?.adopted ?? false;
  useEffect(() => {
    if (adopted) void queryClient.invalidateQueries({ queryKey: ['bom-items', item.id] });
  }, [adopted, item.id, queryClient]);

  if (!isPdf) {
    return <Message title="No 3D model attached" detail="A 3D model is built only from a PDF drawing a CAD program exported, never from a picture." />;
  }
  if (isLoading) return <Message title={<Loader2 className="h-5 w-5 animate-spin" />} />;
  if (error) {
    return <Message title="Could not read whether a 3D model was built from this drawing." action={<Button size="sm" variant="outline" onClick={() => { void refetch(); }}>Try again</Button>} />;
  }

  const starting = build.isPending;
  const buildButton = (label: string) => (
    <Button size="sm" variant={model ? 'outline' : 'default'} disabled={starting} onClick={() => { build.mutate(); }}>
      {starting && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}{label}
    </Button>
  );
  const buildError = build.error instanceof Error ? build.error.message : null;

  if (!model) {
    return (
      <Message
        title="No 3D model yet"
        detail="Build one from the drawing's printed sizes. It is checked against every line and size of the drawing before the part is costed from it."
        action={buildButton('Build 3D model from the drawing')}
        error={buildError}
      />
    );
  }
  if (model.status === 'building') {
    return (
      <Message
        title={<span className="inline-flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />Building the 3D model from the drawing's dimensions</span>}
        detail="Reading the views, building the solid and checking it against the drawing. This takes a minute or two."
      />
    );
  }
  if (model.status === 'not_built' || model.status === 'not_vector' || model.status === 'failed') {
    return (
      <Message
        title="No 3D model could be built from this drawing"
        detail={model.reason ?? undefined}
        note={drawingSheetsText(model.document) ?? undefined}
        action={model.status === 'not_vector' ? undefined : buildButton('Try again')}
        error={buildError}
      />
    );
  }

  // Built: verified (about to be the part's model) or waiting for an engineer.
  const toCheck = [...model.mismatches, ...model.review];
  const waiting = model.status === 'needs_review' && !model.adopted;
  const unitLine = drawingUnitText(model.units);
  const sheetsLine = drawingSheetsText(model.document);
  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1">
        <SolidView model={model} onRetry={() => { void refetch(); }} />
      </div>
      <div className="shrink-0 space-y-2 border-t border-border bg-background px-3 py-2 text-xs" data-testid="drawing-model-status">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className={waiting ? 'font-medium text-amber-700 dark:text-amber-400' : 'font-medium text-emerald-700 dark:text-emerald-400'}>
            {waiting ? 'Built from the drawing: needs review' : model.status === 'verified' ? 'Built from the drawing: verified' : 'Built from the drawing: approved'}
          </span>
          <span className="text-muted-foreground">{checkedText(model)}</span>
          {!model.current && <span className="text-muted-foreground">Built from an earlier drawing.</span>}
          <span className="ml-auto flex flex-wrap gap-2">
            {waiting && model.current && <Button size="sm" disabled={approve.isPending} onClick={() => { setConfirming(true); }}>Approve and use this model</Button>}
            {buildButton('Build again')}
          </span>
        </div>
        {unitLine && (
          <p className={model.units?.confirmed ? 'text-muted-foreground' : 'font-medium text-amber-700 dark:text-amber-400'} data-testid="drawing-model-units">{unitLine}</p>
        )}
        {sheetsLine && (
          <p className={waiting && drawingHasUnreadSheets(model.document) ? 'font-medium text-amber-700 dark:text-amber-400' : 'text-muted-foreground'} data-testid="drawing-model-sheets">{sheetsLine}</p>
        )}
        {waiting && (
          <p className="text-muted-foreground">
            The part keeps its cost from the drawing's measurement until this model is approved.
            {toCheck.length > 0 && (
              <> <button type="button" className="font-medium text-foreground underline-offset-2 hover:underline" onClick={() => { setListed(v => !v); }}>
                {listed ? 'Hide' : 'Show'} {toCheck.length === 1 ? 'the item' : `the ${toCheck.length} items`} to check
              </button></>
            )}
          </p>
        )}
        {waiting && listed && (
          <ul className="max-h-40 list-disc space-y-0.5 overflow-y-auto pl-4 text-muted-foreground">
            {toCheck.slice(0, LISTED).map((line, i) => <li key={i}>{line}</li>)}
            {toCheck.length > LISTED && <li>and {toCheck.length - LISTED} more</li>}
          </ul>
        )}
        {(buildError ?? approve.error) && <p className="text-destructive">{buildError ?? (approve.error instanceof Error ? approve.error.message : 'The model could not be approved.')}</p>}
      </div>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Use this model for the part?</AlertDialogTitle>
            <AlertDialogDescription>
              It was built from the drawing's printed sizes, but {toCheck.length === 1 ? 'one item does' : `${toCheck.length} items do`} not check out against the drawing.
              {model.units && !model.units.confirmed && unitLine ? ` ${unitLine}` : ''}
              Once approved, it is the part's 3D model and the part is costed from it. Your approval is recorded.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { approve.mutate(); }}>Approve</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/**
 * The solid drawn from its mesh (a browser cannot draw a STEP): the mesh is made by the queue that prepares every stored model, in the
 * seconds after the build. Until it is ready, and when it cannot be made, the STEP can still be downloaded.
 */
function SolidView({ model, onRetry }: { model: DrawingModel; onRetry: () => void }) {
  const preview = model.preview;
  if (preview?.status === 'ready' && preview.modelUrl) {
    return <ModelViewer key={preview.modelUrl} fileUrl={preview.modelUrl} fileName={preview.fileName ?? 'model-from-drawing.stl'} fileType="stl" />;
  }
  const download = model.stepUrl ? <Button asChild size="sm" variant="outline"><a href={model.stepUrl} download>Download STEP</a></Button> : undefined;
  if (preview?.status === 'failed' || preview?.status === 'none') {
    return <Message title="The model could not be prepared for viewing." detail={preview.message} action={download} />;
  }
  if (!model.stepUrl && !preview) {
    return <Message title="The model's file could not be linked." action={<Button size="sm" variant="outline" onClick={onRetry}>Try again</Button>} />;
  }
  return <Message title={<span className="inline-flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />Preparing the model for viewing</span>} action={download} />;
}

function checkedText(model: DrawingModel): string {
  const views = `${model.views.checked} of ${model.views.of} views`;
  const sizes = `${model.sizes.checked} of ${model.sizes.of} printed sizes`;
  return `${views} and ${sizes} check out.`;
}

function Message({ title, detail, note, action, error }: { title: React.ReactNode; detail?: string | undefined; note?: string | undefined; action?: React.ReactNode; error?: string | null }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 bg-muted/30 p-6 text-center text-sm text-muted-foreground">
      <div className="font-medium text-foreground">{title}</div>
      {detail && <p className="max-w-md">{detail}</p>}
      {note && <p className="max-w-md text-xs" data-testid="drawing-model-sheets">{note}</p>}
      {action}
      {error && <p className="max-w-md text-destructive">{error}</p>}
    </div>
  );
}
