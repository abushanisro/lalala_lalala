'use client';

import Link from 'next/link';

import { BOMItemsFlat } from '@/components/features/bom';
import { ExternalLink, Loader2 } from '@/components/ui/icons';
import { useBOM } from '@/lib/api/hooks/useBOM';
import type { BOMItem } from '@/lib/api/hooks/useBOMItems';
import { bomPath } from '@/lib/intake/run';

/**
 * What a CAD file put in its BOM, beside the chat: the BOM as its own page shows it (the tree, each part's 3D thumbnail, quantities,
 * materials and costs, search and expand; drawn a screen at a time for a large file), with the BOM's total. Pressing a part shows
 * its Manufacturing Intelligence in the panel (`onChoose`); a sub-assembly or the assembly opens on its own page.
 */
export function BomPanel({ projectId, bomId, onChoose }: { projectId: string; bomId: string; onChoose: (itemId: string) => void }) {
  const { data: bom, isLoading } = useBOM(bomId, false);
  const page = bomPath({ projectId, bomId });
  const intelligence = (item: BOMItem) => `${page}/items/${item.id}/manufacturing-intelligence`;
  const open = (item: BOMItem) => {
    if (item.itemType === 'child_part') onChoose(item.id);
    else window.open(intelligence(item), '_blank', 'noopener,noreferrer');
  };
  return (
    <section aria-label="Bill of material" className="flex h-full flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-2.5">
        <div className="min-w-0">
          <p className="break-words text-sm font-semibold text-foreground">{bom?.name ?? 'Bill of material'}</p>
          <p className="break-words text-xs text-muted-foreground">Bill of material · the parts read from the CAD, costed as the plan says</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {isLoading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Loading" />}
          <Link href={page} target="_blank" rel="noopener noreferrer" title="Open the BOM page in a new tab"
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-background px-3 text-sm font-medium text-foreground hover:bg-accent">
            <ExternalLink className="h-4 w-4 text-muted-foreground" /> BOM page
          </Link>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <BOMItemsFlat bomId={bomId} onEditItem={open} onViewItem={item => { open(item); }} {...(bom?.totalCost !== undefined ? { totalCost: bom.totalCost } : {})} />
      </div>
    </section>
  );
}
