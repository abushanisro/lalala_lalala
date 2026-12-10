'use client';

import { noPmiReason, type SelectionPmi } from '@/lib/features/selection-pmi';

/**
 * The PMI stated on the faces of what is selected (dimensions with their limits, geometric tolerances, datums), in the Geometric Cost
 * Drivers panel's Selected tab, under the measurements. Read-only: approving a decoded value stays in the viewer's PMI review. When no
 * record names the faces it says so, and whether the part has any PMI at all, rather than showing nothing.
 */
export function SelectionPmiList({ pmi }: { pmi: SelectionPmi }) {
  return (
    <div data-testid="selection-pmi" className="px-3 py-3">
      <div className="mb-2 text-[9px] uppercase tracking-wider text-muted-foreground">
        PMI on these faces{pmi.lines.length > 0 ? ` (${String(pmi.lines.length)})` : ''}
      </div>
      {pmi.lines.length === 0
        ? <p className="text-[11px] leading-snug text-muted-foreground">{noPmiReason(pmi)}</p>
        : (
          <ul className="flex flex-col gap-1">
            {pmi.lines.map((l) => (
              <li key={l.id} className="flex items-baseline justify-between gap-3 text-[11px]">
                <span className="font-medium text-foreground [overflow-wrap:anywhere]">{l.text}</span>
                <span className={`shrink-0 text-[10px] ${l.needsReview ? 'text-amber-600' : 'text-muted-foreground'}`}>{l.state}</span>
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}
