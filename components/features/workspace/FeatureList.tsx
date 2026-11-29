'use client';

import { Button } from '@/components/ui/button';
import { ChevronRight, X } from '@/components/ui/icons';
import type { PartFeature, ShownFeatures } from '@/lib/api/cost-studio-turns';
import { isShown, occurrenceOf, shownFrom, stepped } from '@/lib/workspace/features';

/**
 * What the part's 3D model can show: its recognised features, then its faces by kind of surface. Pressing one lights it up in the
 * model above and zooms to it; pressing it again clears it. While something is shown (from here or from the chat), the bar on top
 * names it and steps through its occurrences one at a time, the model zooming in on each.
 */
export function FeatureList({ features, shown, onShown }: { features: PartFeature[]; shown: ShownFeatures | null; onShown: (shown: ShownFeatures | null) => void }) {
  if (features.length === 0 && !shown) return null;
  const at = occurrenceOf(shown), count = shown?.faces.length ?? 0;
  return (
    <div className="border-b border-border px-4 py-3">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Features</h3>
        {shown && count > 0 && (
          <div className="flex min-w-0 items-center gap-1 text-sm" role="group" aria-label={`Shown: ${shown.label}`}>
            <span className="min-w-0 break-words font-medium text-foreground" title={shown.label}>{shown.label}</span>
            {count > 1 && (
              <>
                <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0" aria-label="Previous one" onClick={() => { onShown(stepped(shown, -1)); }}>
                  <ChevronRight className="h-4 w-4 rotate-180" />
                </Button>
                <span className="shrink-0 tabular-nums text-muted-foreground" aria-live="polite">{at === null ? `All ${count}` : `${at + 1} of ${count}`}</span>
                <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0" aria-label="Next one" onClick={() => { onShown(stepped(shown, 1)); }}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </>
            )}
            <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0" aria-label="Clear the highlight" onClick={() => { onShown(null); }}>
              <X className="h-4 w-4" />
            </Button>
          </div>
        )}
      </div>
      {features.length > 0 && (
        <ul className="mt-2 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
          {features.map(feature => {
            const on = isShown(feature, shown);
            return (
              <li key={feature.id}>
                <button type="button" aria-pressed={on} onClick={() => { onShown(on ? null : shownFrom(feature)); }}
                  title={on ? 'Clear the highlight' : 'Show in the 3D model'}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-sm transition-colors ${on
                    ? 'border-primary bg-primary text-primary-foreground'
                    : feature.kind === 'surface' ? 'border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground' : 'border-border bg-background text-foreground hover:bg-accent'}`}>
                  {feature.label}
                  <span className={`tabular-nums ${on ? 'text-primary-foreground/80' : 'text-muted-foreground'}`}>{feature.occurrences.length}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
