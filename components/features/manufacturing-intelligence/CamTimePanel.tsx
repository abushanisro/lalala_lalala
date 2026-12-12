'use client';

import { formatSeconds } from '@/lib/cam/nc-programs';

/** A process line's CAM time, as the cost summary sends it (ProcessLineCost.camTime). */
export interface CamLineTime {
  source: 'uploaded' | 'generated';
  programs: string[];
  machineName: string | null;
  operations: { name: string; program: string; timeSec: number; holes: number }[];
  calculatorMin: number | null;
  unreachedPct: number;
}

/**
 * A milled line timed by its CAM program: each operation's machine time and the line's total. The programs' files, the machine and the
 * calculators' comparison are on the CAM tab, so they are not repeated here.
 */
export function CamTimePanel({ cam, lineMin }: { cam: CamLineTime; lineMin: number }) {
  return (
    <div>
      {cam.operations.map((o, i) => (
        <div key={`${o.program}-${o.name}-${String(i)}`} className="flex justify-between gap-2 text-xs py-0.5 border-b border-border/10 last:border-0">
          <span className="truncate min-w-0" title={o.name}>
            {o.name}
            {o.holes > 0 && <span className="text-muted-foreground"> · {o.holes} hole{o.holes === 1 ? '' : 's'}</span>}
          </span>
          <span className="text-muted-foreground tabular-nums shrink-0">{formatSeconds(o.timeSec)}</span>
        </div>
      ))}
      <div className="flex justify-between gap-2 text-xs pt-1 font-medium">
        <span>Line time</span>
        <span className="tabular-nums">{formatSeconds(lineMin * 60)}</span>
      </div>
    </div>
  );
}
