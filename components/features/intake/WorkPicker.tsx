'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { Box, FileText, Layers, Loader2, Search } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { bomApi } from '@/lib/api/bom';
import { apiClient } from '@/lib/api/client';
import type { BOMItem } from '@/lib/api/hooks/useBOMItems';
import type { PickedWork } from '@/lib/api/intake-plans';
import { formatProjectMoney } from '@/lib/costing/project-costs';
import { useDebounce } from '@/lib/hooks/useDebounce';

export const MOST_PICKS = 5;
const SHOWN = 10;

interface Row {
  id: string;
  name: string;
  kind: 'bom' | 'part';
  facts: string;
  drawing: boolean;
}

const bomRow = (bom: {
  id: string;
  name: string;
  projectName?: string | null;
  totalCost?: number | null;
  itemCount?: number | null;
}): Row => ({
  id: `bom:${bom.id}`,
  name: bom.name,
  kind: 'bom',
  drawing: false,
  facts: [
    'BOM',
    bom.projectName,
    typeof bom.itemCount === 'number'
      ? `${bom.itemCount} ${bom.itemCount === 1 ? 'item' : 'items'}`
      : null,
    typeof bom.totalCost === 'number' && bom.totalCost > 0
      ? formatProjectMoney(bom.totalCost)
      : null,
  ]
    .filter(Boolean)
    .join(' · '),
});
const partRow = (item: BOMItem): Row => ({
  id: `part:${item.id}`,
  name: item.name,
  kind: 'part',
  drawing: Boolean(item.file2dPath),
  facts: [
    item.partNumber,
    item.materialGrade ?? item.material,
    typeof item.computedCost === 'number' && item.computedCost > 0
      ? formatProjectMoney(item.computedCost, item.computedCostCurrency ?? 'USD')
      : 'not costed',
  ]
    .filter(Boolean)
    .join(' · '),
});

export function WorkPicker({
  open,
  onClose,
  onAdd,
  already,
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (picked: PickedWork[]) => void;
  already: readonly PickedWork[];
}) {
  const [words, setWords] = useState('');
  const [chosen, setChosen] = useState<Map<string, string>>(new Map());
  const { debouncedValue: search } = useDebounce(words.trim(), 250);
  const searching = search.length >= 2;
  const boms = useQuery({
    queryKey: ['work-picker', 'boms', search],
    queryFn: () => bomApi.getAll(searching ? { search, limit: SHOWN } : { limit: SHOWN }),
    enabled: open,
    staleTime: 30_000,
  });
  const parts = useQuery({
    queryKey: ['work-picker', 'parts', search],
    queryFn: () =>
      apiClient.get<{ items: BOMItem[] }>(
        `/bom-items?search=${encodeURIComponent(search)}&limit=${SHOWN}`,
      ),
    enabled: open && searching,
    staleTime: 30_000,
  });
  const rows: Row[] = [
    ...((boms.data?.boms ?? []) as Parameters<typeof bomRow>[0][]).map(bomRow),
    ...(searching
      ? (parts.data?.items ?? [])
          .filter(
            (item) => item.itemType !== 'assembly' && item.itemType !== 'specification',
          )
          .map(partRow)
      : []),
  ];
  const taken = new Set(already.map((pick) => pick.id));
  const room = MOST_PICKS - already.length;
  const toggle = (row: Row) => {
    setChosen((was) => {
      const next = new Map(was);
      if (next.has(row.id)) next.delete(row.id);
      else if (next.size < room) next.set(row.id, row.name);
      return next;
    });
  };
  const close = () => {
    setWords('');
    setChosen(new Map());
    onClose();
  };
  const busy = boms.isFetching || parts.isFetching;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent className="flex max-h-[80dvh] w-[min(40rem,calc(100vw-2rem))] max-w-none flex-col gap-3 p-4 sm:max-w-none">
        <div>
          <DialogTitle className="text-base">Add from your work</DialogTitle>
          <DialogDescription className="text-xs">
            Pick BOMs or parts to compare with. The AI reads their real costs, processes
            and materials, and suggests making a similar new part the same way.
          </DialogDescription>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            value={words}
            onChange={(event) => {
              setWords(event.target.value);
            }}
            placeholder="Search BOMs and parts by name or number"
            className="pl-9"
            aria-label="Search your work"
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {searching
            ? 'BOMs and parts that match'
            : 'Recent BOMs (type to search parts too)'}{' '}
          · up to {MOST_PICKS} picks
        </p>
        <ul
          className="min-h-0 flex-1 divide-y divide-border overflow-y-auto rounded-lg border border-border"
          aria-label="Your work"
        >
          {rows.map((row) => {
            const on = chosen.has(row.id) || taken.has(row.id);
            const full = !on && chosen.size >= room;
            return (
              <li key={row.id}>
                <label
                  className={`flex cursor-pointer items-start gap-3 px-3 py-2.5 text-sm ${full || taken.has(row.id) ? 'opacity-60' : 'hover:bg-muted/50'}`}
                >
                  <Checkbox
                    checked={on}
                    disabled={full || taken.has(row.id)}
                    onCheckedChange={() => {
                      toggle(row);
                    }}
                    className="mt-0.5"
                    aria-label={`Pick ${row.name}`}
                  />
                  <span className="mt-0.5 text-muted-foreground">
                    {row.kind === 'bom' ? (
                      <Layers className="h-4 w-4" />
                    ) : (
                      <Box className="h-4 w-4" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words font-medium text-foreground">
                      {row.name}
                    </span>
                    <span className="block break-words text-xs text-muted-foreground">
                      {row.facts}
                    </span>
                  </span>
                  {row.drawing && (
                    <span
                      className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-border px-1 py-0.5 text-[10px] text-muted-foreground"
                      title="A drawing is attached"
                    >
                      <FileText className="h-3 w-3" />
                      2D
                    </span>
                  )}
                </label>
              </li>
            );
          })}
          {rows.length === 0 && (
            <li className="flex items-center justify-center gap-2 px-3 py-8 text-sm text-muted-foreground">
              {busy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> Searching
                </>
              ) : searching ? (
                'Nothing matches.'
              ) : (
                'No BOM yet.'
              )}
            </li>
          )}
        </ul>
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={chosen.size === 0}
            onClick={() => {
              onAdd([...chosen].map(([id, name]) => ({ id, name })));
              close();
            }}
          >
            {chosen.size > 0 ? `Add ${chosen.size}` : 'Add'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
