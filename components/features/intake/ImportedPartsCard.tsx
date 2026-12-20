'use client';

import { useQueryClient } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import { useState } from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  ExternalLink,
  FileDown,
  FileText,
  Loader2,
  RefreshCw,
  Trash2,
} from '@/components/ui/icons';
import { drawingPacksApi } from '@/lib/api/drawing-packs';
import { deleteBOMItem, useBOMItems, type BOMItem } from '@/lib/api/hooks/useBOMItems';
import { formatProjectMoney } from '@/lib/costing/project-costs';
import { partsReportZip } from '@/lib/intake/pack-report';
import { bomPath } from '@/lib/intake/run';

const BOMItemThumbnail = dynamic(
  () =>
    import('@/components/features/bom/BOMItemThumbnail').then((m) => m.BOMItemThumbnail),
  { ssr: false },
);

const TILES_AT_ONCE = 8;

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

const drawingOf = async (
  item: Pick<BOMItem, 'id' | 'file2dPath'>,
): Promise<Blob | null> => {
  if (!item.file2dPath) return null;
  const res = await fetch(
    `/api/file-proxy?itemId=${encodeURIComponent(item.id)}&fileType=2d`,
  );
  return res.ok ? res.blob() : null;
};

const isCosted = (item: Pick<BOMItem, 'computedCost'>): boolean =>
  typeof item.computedCost === 'number' && item.computedCost > 0;

export function filesOf(
  item: Pick<BOMItem, 'file2dPath' | 'file3dPath' | 'fileStepPath'>,
): string {
  const held = [
    item.file2dPath ? '2D' : null,
    (item.file3dPath ?? item.fileStepPath) ? '3D' : null,
  ].filter(Boolean);
  return held.length > 0 ? held.join(' + ') : 'No file';
}

export function standing(
  item: Pick<
    BOMItem,
    'computedCost' | 'computedCostCurrency' | 'file3dPath' | 'file2dPath'
  >,
  working: boolean,
): { text: string; busy: boolean } {
  if (typeof item.computedCost === 'number' && item.computedCost > 0)
    return {
      text: formatProjectMoney(item.computedCost, item.computedCostCurrency ?? 'USD'),
      busy: false,
    };
  if (!item.file3dPath && !item.file2dPath)
    return { text: working ? 'Importing' : 'No 3D model', busy: working };
  return { text: working ? 'Costing' : 'Not costed', busy: working };
}

export function ImportedPartsCard({
  projectId,
  bomId,
  working,
  onOpen,
  onCostAgain,
  onRemoved,
}: {
  projectId: string;
  bomId: string;
  working: boolean;
  onOpen: (itemId: string) => void;
  onCostAgain?: (parts: readonly { id: string; name: string }[]) => void;
  onRemoved?: (itemIds: string[]) => void;
}) {
  const { data, isLoading } = useBOMItems(bomId);
  const queryClient = useQueryClient();
  const [all, setAll] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [notRemoved, setNotRemoved] = useState<string | null>(null);
  const [reporting, setReporting] = useState<{ done: number; of: number } | null>(null);
  const [notReported, setNotReported] = useState<string | null>(null);
  const parts = (data?.items ?? [])
    .filter((item) => item.itemType === 'child_part')
    .sort((a, b) => a.sortOrder - b.sortOrder);
  if (parts.length === 0) {
    return isLoading || working ? (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> The parts appear here as they are
        created.
      </p>
    ) : null;
  }
  const costed = parts.filter(isCosted).length;
  const notCosted = parts
    .filter((item) => !isCosted(item))
    .map((item) => ({ id: item.id, name: item.name }));
  const again = !working && onCostAgain ? onCostAgain : null;
  const shown = all ? parts : parts.slice(0, TILES_AT_ONCE);
  const page = (item: BOMItem) =>
    `${bomPath({ projectId, bomId })}/items/${item.id}/manufacturing-intelligence`;
  const chosen = parts.filter((item) => ticked.has(item.id));
  const chosenToCost = chosen
    .filter((item) => !isCosted(item))
    .map((item) => ({ id: item.id, name: item.name }));
  const tick = (ids: readonly string[], on: boolean) => {
    setTicked((was) => {
      const now = new Set(was);
      for (const id of ids) {
        if (on) now.add(id);
        else now.delete(id);
      }
      return now;
    });
  };
  const remove = async () => {
    setRemoving(true);
    setNotRemoved(null);
    const gone: string[] = [],
      left: { name: string; why: string }[] = [];
    for (const item of chosen) {
      await deleteBOMItem(item.id).then(
        () => {
          gone.push(item.id);
        },
        (error: unknown) => {
          left.push({
            name: item.name,
            why:
              error instanceof Error && error.message
                ? error.message
                : 'The server did not answer.',
          });
        },
      );
    }
    tick(gone, false);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['bom-items'] }),
      queryClient.invalidateQueries({ queryKey: ['bom'] }),
    ]);
    setRemoving(false);
    setAsking(false);
    const first = left[0];
    if (first)
      setNotRemoved(
        left.length === 1
          ? `${first.name} was not removed: ${first.why}`
          : `${left.length} parts were not removed. The first, ${first.name}: ${first.why}`,
      );
    if (gone.length > 0) onRemoved?.(gone);
  };
  const busy = working || removing || reporting !== null;
  const report = async () => {
    setNotReported(null);
    setReporting({ done: 0, of: parts.length * 2 });
    try {
      const blob = await partsReportZip(
        parts.map((item) => ({ itemId: item.id, name: item.name })),
        {
          row: (itemId) => drawingPacksApi.row(itemId),
          aiSpend: () => drawingPacksApi.aiSpend(bomId),
          drawing: (itemId) => {
            const item = parts.find((p) => p.id === itemId);
            return item ? drawingOf(item) : Promise.resolve(null);
          },
          costReport: (itemId, location) => drawingPacksApi.costReport(itemId, location),
          dxf: (itemId) => drawingPacksApi.dxf(itemId),
        },
        (done, of) => {
          setReporting({ done, of });
        },
      );
      save(
        blob,
        `costing report - ${parts.length} ${parts.length === 1 ? 'part' : 'parts'}.zip`,
      );
    } catch (error) {
      setNotReported(
        `The costing report could not be made: ${error instanceof Error ? error.message : 'the server did not answer'}.`,
      );
    } finally {
      setReporting(null);
    }
  };
  return (
    <section aria-label="Parts of the file" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {parts.length} {parts.length === 1 ? 'part' : 'parts'} · {costed} costed
          {working && costed < parts.length ? ' so far' : ''}
          {!working && notCosted.length > 0 ? ` · ${notCosted.length} not costed` : ''}
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          {reporting ? (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Making the costing report{' '}
              {Math.min(
                100,
                Math.round((reporting.done / Math.max(reporting.of, 1)) * 100),
              )}
              %
            </p>
          ) : (
            !working &&
            costed > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1.5 px-2.5 text-xs"
                disabled={busy}
                onClick={() => {
                  void report();
                }}
                title="Download a zip: a summary workbook of every part in the should-cost report's columns, and each part's drawing, cost report and flat pattern DXF"
              >
                <FileDown className="h-3.5 w-3.5" /> Costing report
              </Button>
            )
          )}
          {again && notCosted.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 px-2.5 text-xs"
              onClick={() => {
                again(notCosted);
              }}
              title="Cost every part that has no cost: the chat says why each has none, asks what is missing, then costs them"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Cost all {notCosted.length} not costed
            </Button>
          )}
        </div>
      </div>
      <ul
        className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2"
        aria-label="Parts"
      >
        {shown.map((item) => {
          const now = standing(item, working);
          return (
            <li key={item.id} className="min-w-0">
              <div className="relative overflow-hidden rounded-xl border border-border bg-muted/40">
                <BOMItemThumbnail
                  item={item}
                  onClick={() => {
                    onOpen(item.id);
                  }}
                />
                {item.file2dPath && (
                  <span
                    className="absolute right-1 top-1 inline-flex items-center gap-0.5 rounded-md bg-background/90 px-1 py-0.5 text-[10px] font-medium text-foreground"
                    title="A 2D drawing is attached"
                  >
                    <FileText className="h-3 w-3" /> 2D
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  onOpen(item.id);
                }}
                className="mt-1 block w-full break-words text-left text-xs font-medium text-foreground hover:underline"
              >
                {item.name}
              </button>
              <p className="flex items-center gap-1 text-xs tabular-nums text-muted-foreground">
                {now.busy && <Loader2 className="h-3 w-3 animate-spin" />}
                {now.text}
              </p>
            </li>
          );
        })}
      </ul>
      {parts.length > TILES_AT_ONCE && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={() => {
            setAll((was) => !was);
          }}
        >
          {all ? 'Show fewer' : `Show all ${parts.length}`}
        </Button>
      )}
      <div className="rounded-xl border border-border bg-card">
        <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-1.5">
          <Checkbox
            aria-label="Select every part"
            disabled={busy}
            checked={
              chosen.length === parts.length
                ? true
                : chosen.length > 0
                  ? 'indeterminate'
                  : false
            }
            onCheckedChange={(on) => {
              tick(
                parts.map((item) => item.id),
                on === true,
              );
            }}
          />
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Assets
          </p>
          {chosen.length > 0 ? (
            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">
                {chosen.length} selected
              </span>
              {again && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1.5 px-2.5 text-xs"
                  disabled={chosenToCost.length === 0}
                  onClick={() => {
                    again(chosenToCost);
                  }}
                  title={
                    chosenToCost.length === 0
                      ? 'Every selected part has a cost already'
                      : 'Cost the selected parts that have no cost: the chat asks what is missing, then costs each one by itself'
                  }
                >
                  <RefreshCw className="h-3.5 w-3.5" /> Cost selected
                  {chosenToCost.length > 0 && chosenToCost.length !== chosen.length
                    ? ` (${chosenToCost.length})`
                    : ''}
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1.5 px-2.5 text-xs text-destructive hover:text-destructive"
                disabled={busy}
                onClick={() => {
                  setAsking(true);
                }}
                title="Remove the selected parts from the BOM"
              >
                <Trash2 className="h-3.5 w-3.5" /> Remove
              </Button>
            </div>
          ) : notCosted.length > 0 && !busy ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="ml-auto h-7 px-2 text-xs"
              onClick={() => {
                tick(
                  notCosted.map((item) => item.id),
                  true,
                );
              }}
            >
              Select the {notCosted.length} not costed
            </Button>
          ) : null}
        </div>
        {notReported && (
          <p
            className="border-b border-border px-3 py-2 text-xs text-destructive"
            role="alert"
          >
            {notReported}
          </p>
        )}
        {notRemoved && (
          <p
            className="border-b border-border px-3 py-2 text-xs text-destructive"
            role="alert"
          >
            {notRemoved}
          </p>
        )}
        <ul className="divide-y divide-border" aria-label="Every part">
          {parts.map((item) => {
            const now = standing(item, working);
            return (
              <li key={item.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <Checkbox
                  aria-label={`Select ${item.name}`}
                  disabled={busy}
                  checked={ticked.has(item.id)}
                  onCheckedChange={(on) => {
                    tick([item.id], on === true);
                  }}
                />
                <button
                  type="button"
                  onClick={() => {
                    onOpen(item.id);
                  }}
                  className="min-w-0 flex-1 break-words text-left font-medium text-foreground hover:underline"
                >
                  {item.name}
                </button>
                <span
                  className="shrink-0 text-xs text-muted-foreground"
                  title="The files the part holds"
                >
                  {filesOf(item)}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  ×{item.quantity}
                </span>
                <span className="w-24 shrink-0 text-right text-xs tabular-nums text-foreground">
                  {now.text}
                </span>
                {again && !isCosted(item) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 shrink-0 gap-1 px-1.5 text-xs"
                    onClick={() => {
                      again([{ id: item.id, name: item.name }]);
                    }}
                    aria-label={`Cost ${item.name} again`}
                    title="Cost this part again: the chat says why it has no cost, asks what is missing, then costs it"
                  >
                    <RefreshCw className="h-3 w-3" /> Cost again
                  </Button>
                )}
                <a
                  href={page(item)}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Open its Manufacturing Intelligence page in a new tab"
                  aria-label={`Open ${item.name} in a new tab`}
                  className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </li>
            );
          })}
        </ul>
      </div>
      <AlertDialog
        open={asking}
        onOpenChange={(open) => {
          if (!removing) setAsking(open);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {chosen.length === 1
                ? `Remove ${chosen[0]?.name ?? 'this part'} from the BOM?`
                : `Remove ${chosen.length} parts from the BOM?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {chosen.length === 1 ? 'It is' : 'They are'} deleted from the BOM with{' '}
              {chosen.length === 1 ? 'its' : 'their'} files and cost. This cannot be
              undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removing}>Keep</AlertDialogCancel>
            <AlertDialogAction
              disabled={removing}
              onClick={(event) => {
                event.preventDefault();
                void remove();
              }}
            >
              {removing && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
