'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { ExternalLink, FileText, Loader2 } from '@/components/ui/icons';
import { useBOMItems, type BOMItem } from '@/lib/api/hooks/useBOMItems';
import { formatProjectMoney } from '@/lib/costing/project-costs';
import { bomPath } from '@/lib/intake/run';

const BOMItemThumbnail = dynamic(() => import('@/components/features/bom/BOMItemThumbnail').then(m => m.BOMItemThumbnail), { ssr: false });

/** The tiles shown at once; the others are behind "Show all" and in the list under them. */
const TILES_AT_ONCE = 8;

/** Where a part stands, in a few words: its cost once it has one, else what is being done with it. */
export function standing(item: Pick<BOMItem, 'computedCost' | 'computedCostCurrency' | 'file3dPath' | 'file2dPath'>, working: boolean): { text: string; busy: boolean } {
  if (typeof item.computedCost === 'number' && item.computedCost > 0) return { text: formatProjectMoney(item.computedCost, item.computedCostCurrency ?? 'USD'), busy: false };
  // A part with only its 2D drawing is costed from the drawing: it has something to be costed from.
  if (!item.file3dPath && !item.file2dPath) return { text: working ? 'Importing' : 'No 3D model', busy: working };
  return { text: working ? 'Costing' : 'Not costed', busy: working };
}

/**
 * A build's parts in the chat, as they arrive (a CAD file's, or the parts costed from their 2D drawings): a small box per part with its 3D model's picture (the BOM page's own thumbnail),
 * a drawing badge when a 2D drawing is attached, its whole name, and its cost once the cost engines have one, then the list of every
 * part with its quantity and cost. Read from the BOM's rows, which the page reads again while the work goes on. A part opens beside the
 * chat (`onOpen`); its own page opens in a new tab.
 */
export function ImportedPartsCard({ projectId, bomId, working, onOpen }: { projectId: string; bomId: string; working: boolean; onOpen: (itemId: string) => void }) {
  const { data, isLoading } = useBOMItems(bomId);
  const [all, setAll] = useState(false);
  const parts = (data?.items ?? []).filter(item => item.itemType === 'child_part').sort((a, b) => a.sortOrder - b.sortOrder);
  if (parts.length === 0) {
    return (isLoading || working) ? (
      <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> The parts appear here as they are created.</p>
    ) : null;
  }
  const costed = parts.filter(item => typeof item.computedCost === 'number' && item.computedCost > 0).length;
  const shown = all ? parts : parts.slice(0, TILES_AT_ONCE);
  const page = (item: BOMItem) => `${bomPath({ projectId, bomId })}/items/${item.id}/manufacturing-intelligence`;
  return (
    <section aria-label="Parts of the file" className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {parts.length} {parts.length === 1 ? 'part' : 'parts'} · {costed} costed{working && costed < parts.length ? ' so far' : ''}
      </p>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2" aria-label="Parts">
        {shown.map(item => {
          const now = standing(item, working);
          return (
            <li key={item.id} className="min-w-0">
              <div className="relative overflow-hidden rounded-xl border border-border bg-muted/40">
                <BOMItemThumbnail item={item} onClick={() => { onOpen(item.id); }} />
                {item.file2dPath && (
                  <span className="absolute right-1 top-1 inline-flex items-center gap-0.5 rounded-md bg-background/90 px-1 py-0.5 text-[10px] font-medium text-foreground" title="A 2D drawing is attached">
                    <FileText className="h-3 w-3" /> 2D
                  </span>
                )}
              </div>
              <button type="button" onClick={() => { onOpen(item.id); }} className="mt-1 block w-full break-words text-left text-xs font-medium text-foreground hover:underline">{item.name}</button>
              <p className="flex items-center gap-1 text-xs tabular-nums text-muted-foreground">
                {now.busy && <Loader2 className="h-3 w-3 animate-spin" />}{now.text}
              </p>
            </li>
          );
        })}
      </ul>
      {parts.length > TILES_AT_ONCE && (
        <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => { setAll(was => !was); }}>
          {all ? 'Show fewer' : `Show all ${parts.length}`}
        </Button>
      )}
      <div className="rounded-xl border border-border bg-card">
        <p className="border-b border-border px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Assets</p>
        <ul className="divide-y divide-border" aria-label="Every part">
          {parts.map(item => {
            const now = standing(item, working);
            return (
              <li key={item.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <button type="button" onClick={() => { onOpen(item.id); }} className="min-w-0 flex-1 break-words text-left font-medium text-foreground hover:underline">{item.name}</button>
                <span className="shrink-0 text-xs text-muted-foreground">×{item.quantity}</span>
                <span className="w-24 shrink-0 text-right text-xs tabular-nums text-foreground">{now.text}</span>
                <a href={page(item)} target="_blank" rel="noopener noreferrer" title="Open its Manufacturing Intelligence page in a new tab" aria-label={`Open ${item.name} in a new tab`}
                  className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground">
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
