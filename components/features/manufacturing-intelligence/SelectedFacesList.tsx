'use client';

import type { LooseFaceRow } from '@/lib/features/selected-feature-card';

const fmt = (v: number, digits: number) =>
  v.toLocaleString('en-US', {
    maximumFractionDigits: digits,
    minimumFractionDigits: digits,
  });

export function SelectedFacesList({ rows }: { rows: readonly LooseFaceRow[] }) {
  if (rows.length === 0) return null;
  const hasRound = rows.some(
    (r) => r.diameterMm !== undefined || r.radiusMm !== undefined,
  );
  const hasDirection = rows.some((r) => r.direction);
  return (
    <div data-testid="selected-faces" className="divide-y divide-border/50">
      <div className="px-3 py-3 flex items-start gap-4">
        <div className="flex-1 min-w-0">
          <div className="text-[9px] uppercase tracking-wider text-muted-foreground mb-1">
            Faces in no feature
          </div>
          <div className="text-base font-semibold text-foreground leading-tight">
            {[...new Set(rows.map((r) => r.surface))].join(', ')}{' '}
            {rows.length === 1 ? 'face' : 'faces'}
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">
            The CAD analysis assigned {rows.length === 1 ? 'this face' : 'these faces'} to
            no feature.
          </div>
        </div>
        <div className="text-right shrink-0">
          <div className="text-[9px] uppercase tracking-wider text-muted-foreground mb-1">
            Count
          </div>
          <div className="text-3xl font-bold text-foreground tabular-nums leading-none">
            {rows.length}
          </div>
        </div>
      </div>
      <div className="px-3 py-2.5 flex items-baseline gap-2">
        <span className="text-[10px] text-muted-foreground w-28 shrink-0">
          Surface area
        </span>
        <span className="text-[11px] font-medium tabular-nums">
          {fmt(
            rows.reduce((s, r) => s + r.areaMm2, 0),
            1,
          )}{' '}
          mm²
        </span>
      </div>
      <div className="px-3 py-3 overflow-x-auto">
        <table className="w-full text-[11px] border-collapse">
          <thead>
            <tr className="text-[9px] uppercase tracking-wider text-muted-foreground">
              <th className="text-left font-medium pb-1 pr-2">Face</th>
              <th className="text-left font-medium pb-1 pr-2">Surface</th>
              {hasDirection && <th className="text-left font-medium pb-1 pr-2">Faces</th>}
              {hasRound && (
                <th className="text-right font-medium pb-1 pl-2 whitespace-nowrap">
                  Ø / R mm
                </th>
              )}
              <th className="text-right font-medium pb-1 pl-2 whitespace-nowrap">
                Area mm²
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.faceId} className="border-t border-border/40">
                <td className="py-0.5 pr-2 tabular-nums text-muted-foreground">
                  {r.faceId}
                </td>
                <td className="py-0.5 pr-2 whitespace-nowrap">{r.surface}</td>
                {hasDirection && (
                  <td className="py-0.5 pr-2 whitespace-nowrap tabular-nums">
                    {r.direction ?? 'Not set'}
                  </td>
                )}
                {hasRound && (
                  <td className="py-0.5 pl-2 text-right tabular-nums">
                    {r.diameterMm !== undefined
                      ? `Ø${fmt(r.diameterMm, 2)}`
                      : r.radiusMm !== undefined
                        ? `R${fmt(r.radiusMm, 2)}`
                        : 'Not set'}
                  </td>
                )}
                <td className="py-0.5 pl-2 text-right tabular-nums">
                  {fmt(r.areaMm2, 1)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
