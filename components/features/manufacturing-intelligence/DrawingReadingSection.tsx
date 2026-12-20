'use client';

import { AlertTriangle } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import type { DrawingReadingView } from '@/lib/api/hooks/useDrawingReading';
import { toleranceAsWritten } from '@/lib/intake/plan';

const mm = (v: number): string => String(Math.round(v * 1000) / 1000);

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-2 py-0.5">
      <span className="text-xs text-muted-foreground flex-1 min-w-0 truncate">
        {label}
      </span>
      <span className="text-xs font-medium text-right shrink-0 max-w-[60%] break-words">
        {value}
      </span>
    </div>
  );
}

export function DrawingReadingSection({ reading }: { reading: DrawingReadingView }) {
  const clear = reading.tolerances.filter((t) => !t.unsure);
  const unclear = reading.tolerances.filter((t) => t.unsure);
  const nothing =
    reading.tolerances.length === 0 &&
    reading.holes.length === 0 &&
    reading.unsure.length === 0 &&
    !reading.generalTolerance &&
    !reading.material;
  return (
    <div className="space-y-1.5">
      {nothing && (
        <p className="text-[10px] text-muted-foreground py-0.5">
          The drawing was read and states no tolerances or holes.
        </p>
      )}
      {reading.material && (
        <Line label="Material (as written)" value={reading.material} />
      )}
      {reading.finish && <Line label="Finish (as written)" value={reading.finish} />}
      {reading.generalTolerance && (
        <Line label="General tolerance" value={reading.generalTolerance} />
      )}

      {reading.tolerances.length > 0 && (
        <div className="py-0.5">
          <span className="text-[10px] text-muted-foreground block mb-1">
            Tolerances ({reading.tolerances.length})
          </span>
          <div className="flex flex-wrap gap-1">
            {clear.map((t, i) => (
              <Badge
                key={`c${i}`}
                variant="secondary"
                className="text-[10px] font-medium tabular-nums px-1.5 py-0"
                title={
                  t.kind === 'geometric' ? (t.characteristic ?? 'geometric') : 'size'
                }
              >
                {toleranceAsWritten(t)}
              </Badge>
            ))}
            {unclear.map((t, i) => (
              <Badge
                key={`u${i}`}
                variant="outline"
                className="text-[10px] font-medium tabular-nums px-1.5 py-0 border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                title="Not read clearly: check it against the drawing"
              >
                {toleranceAsWritten(t)}
              </Badge>
            ))}
          </div>
        </div>
      )}

      {reading.holes.length > 0 && (
        <div className="py-0.5">
          <span className="text-[10px] text-muted-foreground block mb-0.5">
            Holes ({reading.holes.reduce((n, h) => n + h.count, 0)})
          </span>
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="text-[10px] text-muted-foreground">
                <th className="text-left font-medium pb-0.5">Ø (mm)</th>
                <th className="text-right font-medium pb-0.5">Depth</th>
                <th className="text-right font-medium pb-0.5">Qty</th>
                <th className="text-right font-medium pb-0.5">Thread</th>
              </tr>
            </thead>
            <tbody>
              {reading.holes.map((h, i) => (
                <tr key={i} className="border-t border-border/40">
                  <td className="py-0.5 font-medium tabular-nums">Ø{mm(h.diameterMm)}</td>
                  <td className="py-0.5 text-right tabular-nums text-muted-foreground">
                    {h.depthMm != null ? mm(h.depthMm) : 'thru / Not set'}
                  </td>
                  <td className="py-0.5 text-right tabular-nums font-medium">
                    {h.count}
                  </td>
                  <td className="py-0.5 text-right text-[10px] text-muted-foreground">
                    {h.thread ?? 'Not set'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {reading.unsure.length > 0 && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/5 px-2 py-1.5">
          <span className="flex items-center gap-1 text-[10px] font-semibold text-amber-800 dark:text-amber-300 mb-0.5">
            <AlertTriangle className="h-3 w-3" /> To check on the drawing (
            {reading.unsure.length})
          </span>
          <ul className="list-disc pl-4 space-y-0.5">
            {reading.unsure.map((u, i) => (
              <li key={i} className="text-[10px] leading-snug text-foreground/80">
                {u}
              </li>
            ))}
          </ul>
        </div>
      )}

      {reading.notes.length > 0 && (
        <div className="py-0.5">
          <span className="text-[10px] text-muted-foreground block mb-0.5">Notes</span>
          <ul className="list-disc pl-4 space-y-0.5">
            {reading.notes.map((n, i) => (
              <li key={i} className="text-[10px] leading-snug text-foreground/80">
                {n}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
