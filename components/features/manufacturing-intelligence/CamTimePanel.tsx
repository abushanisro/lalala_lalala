'use client';

import { useEffect, useRef, useState } from 'react';

import {
  PlaybackSpeedSelect,
  PlaybackTransport,
  useToolpathPlayback,
} from '@/components/features/manufacturing-intelligence/ToolpathPlayback';
import { Loader2 } from '@/components/ui/icons';
import { ApiError } from '@/lib/api/client';
import { useLineCam } from '@/lib/api/hooks/useLineCam';
import {
  formatSeconds,
  operationStart,
  type CamSetupPlan,
  type ToolpathOverlay,
} from '@/lib/cam/nc-programs';
import { rowSplit, type LineCamOperation } from '@/lib/cam/operation-playback';

export interface CamLineTime {
  source: 'uploaded' | 'generated';
  programs: string[];
  machineName: string | null;
  operations: LineCamOperation[];
  calculatorMin: number | null;
  unreachedPct: number;
}

export interface LineCamView {
  itemId: string;
  route: {
    machines: readonly { label: string }[] | null | undefined;
    plan: CamSetupPlan | null | undefined;
  };
  shown: boolean;
  onToolpath?: ((overlay: ToolpathOverlay | null) => void) | undefined;
  onFaces?: ((faceIds: readonly number[] | null, label: string) => void) | undefined;
}

const NO_SHIFT: [number, number, number] = [0, 0, 0];
const COLUMNS = [
  ['Cutting', 'cuttingS'],
  ['Rapid', 'rapidS'],
  ['To tool change', 'retractS'],
  ['Tool change', 'toolChangeS'],
  ['Table turn', 'turnS'],
  ['Other', 'otherS'],
] as const;
const WIRE_COLUMNS = [
  ['Cutting', 'cuttingS'],
  ['Positioning', 'rapidS'],
  ['Wire threading', 'threadS'],
] as const;
const part = (seconds: number): string =>
  seconds > 0 ? formatSeconds(seconds) : 'Not set';

export function CamTimePanel({
  cam,
  lineMin,
  view,
}: {
  cam: CamLineTime;
  lineMin: number;
  view?: LineCamView;
}) {
  return view ? (
    <PlayedPanel cam={cam} lineMin={lineMin} view={view} />
  ) : (
    <Rows cam={cam} lineMin={lineMin} />
  );
}

function PlayedPanel({
  cam,
  lineMin,
  view,
}: {
  cam: CamLineTime;
  lineMin: number;
  view: LineCamView;
}) {
  const { itemId, route, shown, onToolpath, onFaces } = view;
  const line = useLineCam(itemId, cam.operations, route, shown);
  const total = line.toolpath?.totalS ?? 0;
  const playback = useToolpathPlayback(total);
  const { setT, setPlaying, clock } = playback;
  const [picked, setPicked] = useState<number | null>(null);

  const drawn = useRef(false);
  useEffect(() => {
    if (shown && line.toolpath) {
      onToolpath?.({ toolpath: line.toolpath, clock, shift: NO_SHIFT, focus: picked });
      drawn.current = true;
    } else if (drawn.current) {
      onToolpath?.(null);
      drawn.current = false;
    }
  }, [shown, line.toolpath, clock, picked, onToolpath]);
  useEffect(
    () => () => {
      if (drawn.current) onToolpath?.(null);
    },
    [onToolpath],
  );
  useEffect(() => {
    setPlaying(shown && total > 0);
    if (!shown) setT(0);
  }, [shown, total, setPlaying, setT]);

  const pick = (row: number) => {
    const next = picked === row ? null : row;
    setPicked(next);
    const o = next === null ? null : cam.operations[next];
    onFaces?.(o?.faceIds?.length ? o.faceIds : null, o?.name ?? '');
    if (next !== null && line.toolpath) {
      const start = operationStart(line.toolpath, next);
      if (start !== null) {
        setPlaying(false);
        setT(start);
      }
    }
  };

  return (
    <div className="space-y-2">
      <Rows
        cam={cam}
        lineMin={lineMin}
        located={line.located}
        locating={line.locating}
        picked={picked}
        onPick={pick}
      />
      {shown && (
        <section
          aria-label="This operation on the model"
          className="space-y-1.5 rounded-md border border-primary/30 bg-background/70 px-2.5 py-2 text-xs"
        >
          {line.reading && (
            <p className="flex items-center gap-1.5 text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" /> Reading the toolpaths…
            </p>
          )}
          {!line.reading && line.error != null && (
            <p className="text-destructive">
              {line.error instanceof ApiError
                ? line.error.message
                : 'The toolpaths could not be read.'}
            </p>
          )}
          {!line.reading && line.error == null && !line.toolpath && (
            <p className="text-muted-foreground">
              {line.cannotPlay
                ? 'These operations are in programs drawn in their own coordinates: play each program on the CAM tab.'
                : 'No toolpath is kept for these operations: open the CAM tab to generate them.'}
            </p>
          )}
          {line.toolpath && (
            <>
              <PlaybackTransport playback={playback} total={total} />
              <PlaybackSpeedSelect playback={playback} />
            </>
          )}
        </section>
      )}
    </div>
  );
}

function Rows({
  cam,
  lineMin,
  located,
  locating = false,
  picked = null,
  onPick,
}: {
  cam: CamLineTime;
  lineMin: number;
  located?: ReturnType<typeof useLineCam>['located'];
  locating?: boolean;
  picked?: number | null;
  onPick?: (row: number) => void;
}) {
  const splits = cam.operations.map((o, i) => rowSplit(o, located?.[i]));
  const split = splits.some((s) => s !== null);
  const wire = splits.some((s) => s !== null && s.threadS > 0);
  const columns = (wire ? WIRE_COLUMNS : COLUMNS).filter(
    ([, key], at) => at < 2 || splits.some((s) => s !== null && s[key] >= 0.05),
  );
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <caption className="sr-only">
          The CAM operations of this line and what each one&apos;s machine time is made of
        </caption>
        <thead>
          <tr className="border-b border-border/40 text-[10px] text-muted-foreground">
            <th scope="col" className="py-0.5 pr-2 text-left font-normal">
              Operation
            </th>
            {split &&
              columns.map(([label]) => (
                <th
                  key={label}
                  scope="col"
                  className="px-1 py-0.5 text-right font-normal whitespace-nowrap"
                >
                  {label}
                </th>
              ))}
            <th scope="col" className="py-0.5 pl-1 text-right font-normal">
              Total
            </th>
          </tr>
        </thead>
        <tbody>
          {cam.operations.map((o, i) => {
            const s = splits[i] ?? null;
            const on = picked === i;
            return (
              <tr
                key={`${o.program}-${o.name}-${String(i)}`}
                {...(onPick
                  ? {
                      tabIndex: 0,
                      'aria-selected': on,
                      title: 'Show this operation on the 3D model',
                      onClick: () => {
                        onPick(i);
                      },
                      onKeyDown: (e: React.KeyboardEvent) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onPick(i);
                        }
                      },
                    }
                  : {})}
                className={`border-b border-border/10 last:border-0 ${onPick ? 'cursor-pointer hover:bg-muted/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary' : ''} ${on ? 'bg-primary/10 font-medium' : ''}`}
              >
                <td className="py-0.5 pr-2 leading-snug">
                  {o.name}
                  {o.holes > 0 && (
                    <span className="text-muted-foreground">
                      {' '}
                      · {o.holes} hole{o.holes === 1 ? '' : 's'}
                    </span>
                  )}
                </td>
                {split &&
                  columns.map(([label, key]) => (
                    <td
                      key={label}
                      className="px-1 py-0.5 text-right tabular-nums text-muted-foreground whitespace-nowrap"
                    >
                      {s ? part(s[key]) : 'Not set'}
                    </td>
                  ))}
                <td className="py-0.5 pl-1 text-right tabular-nums whitespace-nowrap">
                  {formatSeconds(o.timeSec)}
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="font-medium">
            <th scope="row" className="pt-1 pr-2 text-left font-medium">
              Line time
            </th>
            {split &&
              columns.map(([label, key]) => (
                <td
                  key={label}
                  className="px-1 pt-1 text-right tabular-nums whitespace-nowrap"
                >
                  {part(splits.reduce((n, s) => n + (s ? s[key] : 0), 0))}
                </td>
              ))}
            <td className="pt-1 pl-1 text-right tabular-nums whitespace-nowrap">
              {formatSeconds(lineMin * 60)}
            </td>
          </tr>
        </tfoot>
      </table>
      {locating && (
        <p className="flex items-center gap-1.5 pt-1 text-[10px] text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" /> Reading each operation&apos;s time…
        </p>
      )}
    </div>
  );
}
