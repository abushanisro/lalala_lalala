'use client';

import { useQuery } from '@tanstack/react-query';

import { LookViewer } from '@/components/features/workspace/LookViewer';
import { Button } from '@/components/ui/button';
import { AlertTriangle, Box, CheckCircle2, Download, Eye, Loader2 } from '@/components/ui/icons';
import { lookModelsApi } from '@/lib/api/look-models';
import type { Entry } from '@/lib/intake/conversation';
import { lookPolls } from '@/lib/workspace/look';

type ModelEntry = Extract<Entry, { kind: 'model' }>;

/** What the card's first line says of each state, as a step of the conversation. */
const HEAD: Record<ModelEntry['state'], string> = {
  making: 'Making the 3D model from your picture', ready: 'Created 3D model', failed: 'The 3D model was not made', used: 'Created 3D model', unused: 'Created 3D model',
};

/**
 * A part's 3D model in the conversation, made from its picture before anything is asked: the step that made it, the model itself to
 * turn and look at, a row naming it with its download and its place in the preview, and the person's word on it. Using it means the
 * part is costed from it where that is sound (a solid body, rebuilt as CAD at the stated size); going on without it leaves it shown.
 * It is made by an open model on our own machine: its hidden side is a guess and nothing of it is measured, and the card says so.
 */
export function ModelCard({ entry, waits, busy, onUse, onSkip, onAgain, onPreview }: {
  entry: ModelEntry;
  /** The build waits for the person's word on this model. */
  waits: boolean;
  busy: boolean;
  onUse: () => void; onSkip: () => void; onAgain: () => void; onPreview: () => void;
}) {
  // The same reading the preview makes of the part's look, so both show one model and one of them asks after it.
  const { data: look, isPending } = useQuery({
    queryKey: ['bom-items', entry.itemId, 'look-model'],
    queryFn: () => lookModelsApi.latest(entry.itemId),
    refetchInterval: query => lookPolls(query.state.data),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const url = look?.look?.url ?? null;
  const made = entry.state !== 'making' && entry.state !== 'failed';
  const shown = made && url !== null;
  return (
    <article aria-label={`3D model of ${entry.name}`} className="space-y-3">
      <div className="flex items-start gap-3 text-sm">
        {entry.state === 'making' ? <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
          : entry.state === 'failed' ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
            : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />}
        <p className="min-w-0">
          <span className="break-words font-medium text-foreground">{HEAD[entry.state]}</span>
          <span className="block text-muted-foreground">
            {entry.state === 'making' ? `${entry.name}. About a quarter of a minute.` : entry.state === 'failed' ? entry.failure ?? 'The 3D model could not be made.' : entry.name}
          </span>
        </p>
      </div>
      {entry.state !== 'making' && (
        <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
          {/* The model's place has its height from the first moment, so the conversation scrolls to the card's end once, not twice. */}
          {made && (
            <div className="h-64 border-b border-border sm:h-72">
              {url !== null ? <LookViewer url={url} />
                : <p className="flex h-full items-center justify-center gap-2 px-6 text-center text-sm text-muted-foreground">
                    {isPending && <Loader2 className="h-4 w-4 animate-spin" />}{isPending ? 'Loading the 3D model' : 'The 3D model cannot be shown just now. It is in the preview.'}
                  </p>}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><Box className="h-5 w-5" /></span>
            <div className="min-w-0 flex-1 basis-40">
              <p className="truncate text-sm font-medium text-foreground" title={entry.name}>{entry.name}</p>
              <p className="text-xs text-muted-foreground">
                {entry.state === 'failed' ? 'No 3D model. The cost does not need one.'
                  : entry.state === 'used' ? 'In use: the part is costed from it where that is sound.'
                    : entry.state === 'unused' ? 'Shown only: the cost is from the shape read from the picture.'
                      : 'Made by AI from your picture. Its hidden side is a guess; nothing of it is measured.'}
              </p>
            </div>
            {shown && (
              <div className="flex shrink-0 items-center gap-1">
                <Button asChild variant="ghost" size="icon" title="Download the 3D model (GLB)" aria-label="Download the 3D model (GLB)">
                  <a href={url} download={`${entry.name}.glb`}><Download className="h-4 w-4" /></a>
                </Button>
                <Button type="button" variant="ghost" size="icon" title="Show it in the preview" aria-label="Show it in the preview" onClick={onPreview}><Eye className="h-4 w-4" /></Button>
              </div>
            )}
          </div>
          {waits && (entry.state === 'ready' || entry.state === 'failed') && (
            <div className="flex flex-wrap items-center gap-2 border-t border-border bg-muted/30 px-4 py-3">
              {entry.state === 'ready' && <Button type="button" size="sm" disabled={busy} onClick={onUse}>Use this model</Button>}
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onAgain}>{entry.state === 'ready' ? 'Make it again' : 'Try again'}</Button>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onSkip}>Go on without it</Button>
            </div>
          )}
        </div>
      )}
    </article>
  );
}
