'use client';

import { Badge } from '@/components/ui/badge';
import { Box, FileText } from '@/components/ui/icons';
import { geometryChip, useGeometryState } from '@/lib/api/drawing-models';
import { cn } from '@/lib/utils';

const CHIP = 'gap-1.5 rounded px-2 py-0.5 text-[11px] font-normal shrink-0';

/**
 * Where the part's geometry comes from, beside its analysis status: the customer's CAD model, a model built from the drawing (verified,
 * or approved by an engineer), or the drawing alone. The full sentence is the chip's title. Amber only when a person should look: a
 * model whose record does not support it, or one built from a drawing that was since replaced.
 */
export function GeometryStateChip({ itemId }: { itemId: string }) {
  const { data } = useGeometryState(itemId);
  const chip = geometryChip(data);
  if (!chip || !data) return null;
  const Icon = data.state === 'drawing_only' ? FileText : Box;
  return (
    <Badge
      variant="outline"
      data-testid="geometry-state"
      data-state={data.state}
      data-validation={data.reconstruction?.validation}
      title={chip.detail}
      className={cn(CHIP, chip.attention ? 'border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-400' : 'border-transparent text-muted-foreground')}
    >
      <Icon className="h-3 w-3" aria-hidden="true" />
      {chip.label}
    </Badge>
  );
}
