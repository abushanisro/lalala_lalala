'use client';

import { AlertTriangle } from '@/components/ui/icons';
import { type GeometryState } from '@/lib/api/geometry-state';

import { PartFileButton } from './PartFileUpload';

const mm = (values: readonly number[]) => `${values.join(' × ')} mm`;

/**
 * Said over the viewer of a part whose 3D model and drawing are not the same size: one of the two is another part's file, and the
 * part is analysed and costed from the model all the same. Both sizes are given, with the way to replace either file. Nothing is
 * shown when they agree, or when there is nothing to compare.
 */
export function ModelDrawingMismatch({ itemId, geometry }: { itemId: string; geometry: GeometryState | null | undefined }) {
  const compared = geometry?.modelAgainstDrawing;
  if (!compared || compared.agrees) return null;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
      <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-foreground">The 3D model does not match the drawing</p>
        <p className="tabular-nums text-muted-foreground">Model {mm(compared.modelMm)} · Drawing {mm(compared.drawingMm)}</p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <PartFileButton itemId={itemId} kind="model" has size="sm" variant="outline" />
        <PartFileButton itemId={itemId} kind="drawing" has size="sm" variant="outline" />
      </div>
    </div>
  );
}
