'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';

import { BOMItemsFlat, BOMTreeView } from '@/components/features/bom';
import type { BOMItem as TreeItem } from '@/components/features/bom/BOMTreeView';
import { ExternalLink, FileSpreadsheet, Layers3, Loader2 } from '@/components/ui/icons';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useBOM } from '@/lib/api/hooks/useBOM';
import { useBOMItems, type BOMItem } from '@/lib/api/hooks/useBOMItems';
import { bomTotalCurrency, moneyOf } from '@/lib/bom/item-cost';
import { nestItems } from '@/lib/bom/nest-items';
import { bomPath } from '@/lib/intake/run';

type PanelView = 'tree' | 'list';

/**
 * What a CAD file put in its BOM, beside the chat. It opens as the tree (the assembly, what is under it, each part's 3D picture and
 * its cost on its card), with the list of the BOM's own page one click away (rows, search, stars). The BOM's total stays in view
 * at the foot of the panel. Pressing a part shows its Manufacturing Intelligence in the panel (`onChoose`); a sub-assembly or the
 * assembly opens on its own page.
 */
export function BomPanel({ projectId, bomId, onChoose }: { projectId: string; bomId: string; onChoose: (itemId: string) => void }) {
  const { data: bom, isLoading } = useBOM(bomId, false);
  const { data: listed } = useBOMItems(bomId);
  const [view, setView] = useState<PanelView>('tree');
  const page = bomPath({ projectId, bomId });
  const intelligence = (item: Pick<BOMItem, 'id'>) => `${page}/items/${item.id}/manufacturing-intelligence`;
  const open = (item: Pick<BOMItem, 'id' | 'itemType'>) => {
    // A part opens beside the chat; an assembly, or a specification (a document listed in the assembly), on its own page.
    if (item.itemType === 'child_part') onChoose(item.id);
    else window.open(intelligence(item), '_blank', 'noopener,noreferrer');
  };
  const items = listed?.items;
  // The tree names an item's type by its enum; the API's rows carry the same words as plain text.
  const tree = useMemo(() => nestItems(items ?? []) as unknown as TreeItem[], [items]);
  const count = items?.length ?? 0;
  const total = moneyOf(bom?.totalCost, bomTotalCurrency(bom));
  return (
    <section aria-label="Bill of material" className="flex h-full flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-4 py-2.5">
        <div className="min-w-0">
          <p className="break-words text-sm font-semibold text-foreground">{bom?.name ?? 'Bill of material'}</p>
          <p className="break-words text-xs text-muted-foreground">Bill of material · the parts read from the CAD, costed as the plan says</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {isLoading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Loading" />}
          <Tabs value={view} onValueChange={value => { setView(value === 'list' ? 'list' : 'tree'); }}>
            <TabsList className="h-8">
              <TabsTrigger value="tree" className="h-6 gap-1.5 px-2.5 text-xs"><Layers3 className="h-3.5 w-3.5" /> Tree</TabsTrigger>
              <TabsTrigger value="list" className="h-6 gap-1.5 px-2.5 text-xs"><FileSpreadsheet className="h-3.5 w-3.5" /> List</TabsTrigger>
            </TabsList>
          </Tabs>
          <Link href={page} target="_blank" rel="noopener noreferrer" title="Open the BOM page in a new tab"
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-background px-3 text-sm font-medium text-foreground hover:bg-accent">
            <ExternalLink className="h-4 w-4 text-muted-foreground" /> BOM page
          </Link>
        </div>
      </header>
      {view === 'tree' ? (
        <>
          <div className="min-h-0 flex-1 p-3">
            <BOMTreeView items={tree} projectName={bom?.name ?? 'Bill of material'} inPanel onOpenItem={item => { open({ id: item.id, itemType: item.itemType }); }} />
          </div>
          {/* The total in view whatever part of the tree is on screen: the count at the left, the total beside its own name at the right. */}
          <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-border px-4 py-2.5 text-xs">
            <span className="font-medium text-foreground">{count} {count === 1 ? 'item' : 'items'}</span>
            <span className="whitespace-nowrap tabular-nums">
              <span className="text-muted-foreground">Total cost</span> <span className="ml-1 text-sm font-semibold text-foreground">{total ?? '—'}</span>
            </span>
          </footer>
        </>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          <BOMItemsFlat bomId={bomId} onEditItem={open} onViewItem={item => { open(item); }} {...(bom?.totalCost !== undefined ? { totalCost: bom.totalCost, totalCostCurrency: bomTotalCurrency(bom) } : {})} />
        </div>
      )}
    </section>
  );
}
