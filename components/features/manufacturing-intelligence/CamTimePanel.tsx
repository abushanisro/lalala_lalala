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
 * The CAM program's operations that time a milled line (in place of its cycle-time calculator, feature breakdown and cutting tools):
 * each operation's machine time, their total, and the calculators' time for the same line beside it.
 */
export function CamTimePanel({ cam, lineMin }: { cam: CamLineTime; lineMin: number }) {
  const what = cam.source === 'uploaded' ? 'the shop\'s NC program' : 'the NC program generated from the 3D model';
  const multi = cam.programs.length > 1;
  return (
    <div>
      <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1">CAM program</div>
      <p className="text-[11px] text-muted-foreground mb-1">
        Timed by {what}{cam.machineName ? ` on ${cam.machineName}` : ''}: {cam.programs.join(', ')}.
      </p>
      {cam.operations.map((o, i) => (
        <div key={`${o.program}-${o.name}-${String(i)}`} className="flex justify-between gap-2 text-xs py-0.5 border-b border-border/10 last:border-0">
          <span className="truncate min-w-0" title={o.name}>
            {o.name}
            {o.holes > 0 && <span className="text-muted-foreground"> · {o.holes} hole{o.holes === 1 ? '' : 's'}</span>}
            {multi && <span className="text-muted-foreground"> · {o.program}</span>}
          </span>
          <span className="text-muted-foreground tabular-nums shrink-0">{formatSeconds(o.timeSec)}</span>
        </div>
      ))}
      <div className="flex justify-between gap-2 text-xs pt-1 font-medium">
        <span>Line time</span>
        <span className="tabular-nums">{formatSeconds(lineMin * 60)}</span>
      </div>
      {cam.calculatorMin != null && (
        <div className="flex justify-between gap-2 text-[11px] text-muted-foreground">
          <span>Cycle-time calculators (not used)</span>
          <span className="tabular-nums">{formatSeconds(cam.calculatorMin * 60)}</span>
        </div>
      )}
      {cam.unreachedPct > 0 && (
        <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">
          The generated programs do not reach {cam.unreachedPct.toFixed(1)}% of the material to remove; that share is not in this time.
        </p>
      )}
    </div>
  );
}
