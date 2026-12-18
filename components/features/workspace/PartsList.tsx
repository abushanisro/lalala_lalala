'use client';

import { Box, CheckCircle2, ExternalLink } from '@/components/ui/icons';
import { useBOMItems } from '@/lib/api/hooks/useBOMItems';
import { bomPath } from '@/lib/intake/run';
import { billOf } from '@/lib/workspace/bill';
import type { WorkspacePart } from '@/lib/workspace/workspace';

const HEAD = 'text-xs font-semibold uppercase tracking-wider text-muted-foreground';

export function PartsList({
  parts,
  shown,
  onChoose,
}: {
  parts: readonly WorkspacePart[];
  shown: WorkspacePart;
  onChoose?: ((itemId: string) => void) | undefined;
}) {
  const { data } = useBOMItems(shown.bomId);
  const bill = billOf(parts, shown.bomId, data?.items);
  if (bill.rows.length === 0) return null;
  return (
    <div className="border-b border-border px-4 py-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className={HEAD}>Bill of material</h3>
        <a
          href={bomPath(shown)}
          target="_blank"
          rel="noopener noreferrer"
          title="Open the BOM in a new tab"
          className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          {bill.rows.length === 1 ? '1 part' : `${bill.rows.length} parts`}{' '}
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </div>
      <ul className="mt-2 divide-y divide-border overflow-hidden rounded-lg border border-border">
        {bill.rows.map((row) => {
          const current = row.itemId === shown.itemId;
          return (
            <li key={row.itemId}>
              <button
                type="button"
                aria-current={current ? 'true' : undefined}
                title={current ? 'Shown above' : `Show ${row.name}`}
                onClick={() => {
                  onChoose?.(row.itemId);
                }}
                className={`flex w-full items-center gap-3 px-3 py-2 text-left text-sm transition-colors ${current ? 'bg-accent/60' : 'hover:bg-accent/40'}`}
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted text-muted-foreground">
                  {row.picture ? (
                    // eslint-disable-next-line @next/next/no-img-element -- a signed link to a stored picture, as the BOM's own page shows it
                    <img
                      src={row.picture}
                      alt=""
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <Box className="h-5 w-5" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block break-words font-medium text-foreground">
                    {row.name}
                  </span>
                  {row.about && (
                    <span className="block break-words text-xs text-muted-foreground">
                      {row.about}
                    </span>
                  )}
                </span>
                <span
                  className={`flex shrink-0 items-center gap-1 text-xs ${row.costed ? 'text-foreground' : 'text-muted-foreground'}`}
                >
                  {row.costed && <CheckCircle2 className="h-3.5 w-3.5 text-success" />}
                  {row.costed ? 'Costed' : 'Not costed yet'}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {bill.more > 0 && (
        <p className="mt-2 text-xs text-muted-foreground">
          {bill.more === 1 ? 'One more item is' : `${bill.more} more items are`} in this
          BOM, on its page.
        </p>
      )}
    </div>
  );
}
