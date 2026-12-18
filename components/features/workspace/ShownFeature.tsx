'use client';

import { Button } from '@/components/ui/button';
import { ChevronRight, X } from '@/components/ui/icons';
import type { ShownFeatures } from '@/lib/api/cost-studio-turns';
import { occurrenceOf, stepped } from '@/lib/workspace/features';

export function ShownFeature({
  shown,
  onShown,
}: {
  shown: ShownFeatures | null;
  onShown: (shown: ShownFeatures | null) => void;
}) {
  const count = shown?.faces.length ?? 0;
  if (!shown || count === 0) return null;
  const at = occurrenceOf(shown);
  return (
    <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border px-4 py-2">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        Shown in the model
      </h3>
      <div
        className="flex min-w-0 items-center gap-1 text-sm"
        role="group"
        aria-label={`Shown: ${shown.label}`}
      >
        <span
          className="min-w-0 break-words font-medium text-foreground"
          title={shown.label}
        >
          {shown.label}
        </span>
        {count > 1 && (
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7 shrink-0"
              aria-label="Previous one"
              onClick={() => {
                onShown(stepped(shown, -1));
              }}
            >
              <ChevronRight className="h-4 w-4 rotate-180" />
            </Button>
            <span
              className="shrink-0 tabular-nums text-muted-foreground"
              aria-live="polite"
            >
              {at === null ? `All ${count}` : `${at + 1} of ${count}`}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7 shrink-0"
              aria-label="Next one"
              onClick={() => {
                onShown(stepped(shown, 1));
              }}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0"
          aria-label="Clear the highlight"
          onClick={() => {
            onShown(null);
          }}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
