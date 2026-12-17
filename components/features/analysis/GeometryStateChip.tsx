'use client';

import { Badge } from '@/components/ui/badge';
import { Box, FileText } from '@/components/ui/icons';
import { geometryChip, useGeometryState } from '@/lib/api/geometry-state';

const CHIP = 'gap-1.5 rounded px-2 py-0.5 text-[11px] font-normal shrink-0';

/**
 * Where the part's geometry comes from, beside its analysis status: the customer's CAD model, or the drawing alone. The full sentence
 * is the chip's title.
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
      title={chip.detail}
      className={`${CHIP} border-transparent text-muted-foreground`}
    >
      <Icon className="h-3 w-3" aria-hidden="true" />
      {chip.label}
    </Badge>
  );
}
