'use client';

/** What the analysis keeps of a model file that was the part with its hardware fitted (backend bom-item-reanalysis.service.ts). */
export interface FittedItems { model: string; part: string; items: { name: string; quantity: number }[] }

/** The fitted items of a part's analysis, when its model file was an assembly; null otherwise. */
export function fittedItemsOf(featureGraph: unknown): FittedItems | null {
  const kept = (featureGraph as { summary?: { fittedItems?: { model?: unknown; part?: unknown; items?: unknown } | null } } | null | undefined)?.summary?.fittedItems;
  if (!kept || !Array.isArray(kept.items)) return null;
  const items = (kept.items as { name?: unknown; quantity?: unknown }[]).flatMap((item) => (
    typeof item.name === 'string' && typeof item.quantity === 'number' && item.quantity > 0 ? [{ name: item.name, quantity: item.quantity }] : []
  ));
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');
  return items.length > 0 ? { model: text(kept.model), part: text(kept.part), items } : null;
}

/**
 * Said over the viewer of a part whose model file was an assembly: the part is shown and costed as its own body, and the items
 * fitted to it in the file (inserts, pins) are not in its cost. The list is folded until asked for.
 */
export function FittedItemsNote({ featureGraph }: { featureGraph: unknown }) {
  const fitted = fittedItemsOf(featureGraph);
  if (!fitted) return null;
  const count = fitted.items.reduce((sum, item) => sum + item.quantity, 0);
  return (
    <details className="border-b border-border/40 px-3 py-1.5 text-xs">
      <summary className="cursor-pointer py-1 text-muted-foreground">
        <span className="font-medium text-foreground">Assembly file: costed as its own part.</span> {count} fitted {count === 1 ? 'item is' : 'items are'} not in this cost
      </summary>
      <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto pb-1">
        {fitted.items.map((item) => (
          <li key={item.name} className="flex justify-between gap-3">
            <span className="min-w-0 break-words">{item.name}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">× {item.quantity}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
