'use client';

import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import {
  PlaybackSpeedSelect,
  PlaybackTransport,
  useToolpathPlayback,
} from '@/components/features/manufacturing-intelligence/ToolpathPlayback';
import { Button } from '@/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  ChevronDown,
  ChevronRight,
  Download,
  EyeOff,
  Loader2,
  Play,
  Trash2,
  Upload,
  Wand2,
} from '@/components/ui/icons';
import { ApiError } from '@/lib/api/client';
import {
  fetchSetupProgram,
  useAddNcProgram,
  useGenerateNcPrograms,
  useNcPrograms,
  useNcSetups,
  useNcSetupToolpaths,
  useNcToolpath,
  useNcToolpaths,
  useRemoveNcProgram,
} from '@/lib/api/hooks/useNcPrograms';
import {
  allSetups,
  assumedValues,
  type CamSetupPlan,
  cuttingBasisName,
  machineValueRows,
  formatSeconds,
  generatedTotal,
  hasModelMillPlan,
  isCurrentGenerated,
  joinToolpaths,
  machineOverCam,
  type NcProgram,
  operationColour,
  operationName,
  operationStart,
  pointReadout,
  programOnRoute,
  type SetupEntry,
  type SetupGroup,
  setupJobs,
  setupsFollow,
  type Toolpath,
  type ToolpathOverlay,
  operationDepth,
  operationStepover,
  toolSheet,
  spindleHeldFrom,
  toolSpeedText,
  workPlaneName,
} from '@/lib/cam/nc-programs';

export type { ToolpathOverlay } from '@/lib/cam/nc-programs';

interface Props {
  itemId: string;
  onToolpath?: ((overlay: ToolpathOverlay | null) => void) | undefined;
  autoGenerate?: boolean;
  fromDrawing?: boolean;
  routeSetups?: string | null;
  routeMachines?: readonly { label: string }[] | null;
  partSetupS?: number | null;
  setupPlan?: CamSetupPlan | null;
}

const ACCEPT = '.nc,.tap,.txt,.mpf,.min,.eia,.ngc,.gcode,.cnc,.ptp,.iso,.h,.spf';
const ALL = 'all-setups';
const message = (error: unknown, fallback: string) =>
  error instanceof ApiError ? error.message : fallback;

function saveText(fileName: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

export function NcProgramsSection({
  itemId,
  onToolpath,
  autoGenerate = false,
  fromDrawing = false,
  routeSetups = null,
  routeMachines = null,
  partSetupS = null,
  setupPlan = null,
}: Props) {
  const source = fromDrawing ? '2D drawing' : '3D model';
  const programs = useNcPrograms(itemId);
  const add = useAddNcProgram(itemId);
  const generate = useGenerateNcPrograms(itemId);
  const remove = useRemoveNcProgram(itemId);
  const kept = useMemo(
    () => programs.data?.filter((p) => p.kind !== 'wire'),
    [programs.data],
  );
  const wirePrograms = useMemo(
    () => (programs.data ?? []).filter((p) => p.kind === 'wire'),
    [programs.data],
  );
  const follows = setupsFollow(kept, routeMachines, setupPlan);
  const machineSetups = useNcSetups(itemId, follows, hasModelMillPlan(kept));
  const setups = machineSetups.data?.setups;
  const bySetup = !!setups && setups.length > 0;
  const listed: readonly NcProgram[] = useMemo(
    () => (bySetup ? setups : (kept ?? [])),
    [bySetup, setups, kept],
  );
  const fromModel = generatedTotal(listed);
  const all = useMemo(() => allSetups(listed, routeMachines), [listed, routeMachines]);
  const playAll =
    !!all &&
    all.setups.length >= 2 &&
    all.setups.every(
      (e) =>
        e.program.kind === 'mill' && e.program.result.generated?.source !== 'drawing',
    );
  const groups = useMemo(
    () => (bySetup ? setupJobs(setups, setupPlan) : null),
    [bySetup, setups, setupPlan],
  );
  const unit: 'work plane' | 'setup' =
    !groups && !!all && all.setups.every((e) => e.program.kind === 'mill')
      ? 'work plane'
      : 'setup';
  const picker = useRef<HTMLInputElement>(null);
  const [shown, setShown] = useState<string | null>(null);
  const shownGroup = groups?.find((g) => g.id === shown) ?? null;
  const together = shown === ALL || !!shownGroup;
  const one = useNcToolpath(itemId, together ? null : shown);
  const setupPaths = useNcSetupToolpaths(
    itemId,
    together && bySetup ? setups.map((x) => x.id) : [],
    follows,
  );
  const programPaths = useNcToolpaths(
    itemId,
    together && !bySetup && all ? all.setups.map((e) => e.program.id) : [],
  );
  const paths = bySetup ? setupPaths : programPaths;
  const joined = useMemo(() => {
    if (!all || !paths.data) return null;
    const read = new Map(all.setups.map((e, i) => [e.program.id, paths.data?.[i]]));
    const job = shownGroup?.job ?? all;
    return joinToolpaths(
      job.setups.flatMap((e) => {
        const tp = read.get(e.program.id);
        return tp ? [{ toolpath: tp, ops: e.ops }] : [];
      }),
      job.result.operations,
    );
  }, [all, paths.data, shownGroup]);
  const toolpath: {
    data: Toolpath | null | undefined;
    isLoading: boolean;
    error: unknown;
  } = together
    ? {
        data: joined,
        isLoading: paths.isLoading || (paths.isFetching && !joined),
        error: paths.isFetching ? null : paths.error,
      }
    : one;

  const [shift, setShift] = useState<[number, number, number]>([0, 0, 0]);
  const [focus, setFocus] = useState<number | null>(null);
  const total = toolpath.data?.totalS ?? 0;
  const playback_ = useToolpathPlayback(total);
  const { t, setT, setPlaying, clock } = playback_;

  useEffect(() => {
    onToolpath?.(
      toolpath.data && shown ? { toolpath: toolpath.data, clock, shift, focus } : null,
    );
  }, [onToolpath, toolpath.data, shown, shift, clock, focus]);

  useEffect(() => {
    if (focus == null || !toolpath.data) return;
    const start = operationStart(toolpath.data, focus);
    if (start != null) setT(start);
  }, [focus, toolpath.data, setT]);
  useEffect(() => () => onToolpath?.(null), [onToolpath]);

  const upload = (file: File | undefined) => {
    if (!file) return;
    add.mutate(file, {
      onSuccess: (p) => {
        toast.success(
          `${p.fileName}: ${formatSeconds(p.result.totalS)} on ${p.machine.name}`,
        );
      },
      onError: (e) => {
        toast.error(message(e, 'The NC program could not be timed.'));
      },
    });
  };

  const generateFromModel = () => {
    generate.mutate(undefined, {
      onSuccess: (list) => {
        const sides = list[0]?.kind === 'mill' && !fromDrawing;
        if (sides) {
          show(null);
          showFirst.current = true;
        } else if (list[0]) show(list[0].id);
        const total = list.reduce((sum, p) => sum + p.result.totalS, 0);
        toast.success(
          sides
            ? `Toolpaths generated from the 3D model for ${list[0]?.machine.name ?? 'the machine'}`
            : `${list.length.toString()} setup${list.length === 1 ? '' : 's'} ${fromDrawing ? 'planned from the 2D drawing' : 'generated from the 3D model'}: ${formatSeconds(total)} on ${list[0]?.machine.name ?? 'the machine'}`,
        );
      },
      onError: (e) => {
        toast.error(message(e, `Toolpaths could not be generated from the ${source}.`));
      },
    });
  };

  const shownProgram = (programs.data ?? []).find((p) => p.id === shown);

  const show = (id: string | null, play = false) => {
    setShown(id);
    setT(0);
    setPlaying(play && id != null);
    setFocus(null);
  };

  const pick = (id: string, op: number) => {
    setPlaying(false);
    if (shown !== id) {
      setShown(id);
      setFocus(op);
      return;
    }
    setFocus(focus === op ? null : op);
  };

  const autoGenerated = useRef(false);
  const autoShown = useRef(false);
  const showFirst = useRef(false);
  const list = kept;
  useEffect(() => {
    if (!autoGenerate || !list || autoGenerated.current || generate.isPending) return;
    if (list.some(isCurrentGenerated)) return;
    autoGenerated.current = true;
    generateFromModel();
  });
  useEffect(() => {
    if (!list || shown || machineSetups.isLoading) return;
    if (!showFirst.current && (!autoGenerate || autoShown.current)) return;
    const first =
      listed.find((p) => p.result.generated?.setupIndex === 1) ??
      listed.find((p) => p.result.generated);
    if (!first) return;
    autoShown.current = true;
    showFirst.current = false;
    show(playAll ? ALL : first.id);
  });

  const [writing, setWriting] = useState<number | null>(null);
  const downloadSetup = (number: number) => {
    setWriting(number);
    fetchSetupProgram(itemId, number)
      .then(({ fileName, gcode }) => {
        saveText(fileName, gcode);
      })
      .catch((e: unknown) => {
        toast.error(message(e, "The setup's program could not be written."));
      })
      .finally(() => {
        setWriting(null);
      });
  };

  const allCard = !!fromModel && !!all && all.setups.length >= 2;
  const playbackInAll = allCard && shown === ALL;
  const playbackInSetup = !!shownGroup;
  const playbackInCard =
    !!shown && shown !== ALL && (programs.data ?? []).some((p) => p.id === shown);
  const playing_ =
    shown === ALL && all
      ? `all ${all.setups.length.toString()} ${unit}s, one after another`
      : shownGroup
        ? `setup ${shownGroup.index.toString()}`
        : shownProgram
          ? shownProgram.result.generated
            ? programOnRoute(shownProgram.result.generated.setup, routeMachines).title
            : shownProgram.fileName
          : 'the program';
  const playback: ReactNode = shown && (
    <section
      aria-label="Toolpath playback"
      className={
        playbackInAll || playbackInSetup || playbackInCard
          ? 'mt-2 space-y-1.5 rounded-md border border-primary/30 bg-background/70 px-2.5 py-2'
          : 'space-y-1.5 rounded-md border border-border bg-muted/20 px-2.5 py-2'
      }
    >
      <p className="font-medium">
        {fromDrawing ? 'Playback' : 'On the model'}: {playing_}
      </p>
      {toolpath.isLoading && (
        <p className="flex items-center gap-1.5 text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" />{' '}
          {together ? 'Reading the toolpaths…' : 'Reading the toolpath…'}
        </p>
      )}
      {toolpath.error != null && (
        <p className="flex flex-wrap items-center gap-2 text-destructive">
          {message(
            toolpath.error,
            together
              ? 'The toolpaths could not be read.'
              : 'The toolpath could not be read.',
          )}
          {together && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 px-2 text-[11px]"
              onClick={() => {
                void paths.refetch();
              }}
            >
              Read again
            </Button>
          )}
        </p>
      )}
      {together && paths.data && !joined && (
        <p className="text-muted-foreground">
          These toolpaths are not drawn on the model, so they cannot be played together:
          pick one to play it alone.
        </p>
      )}
      {toolpath.data && (
        <>
          <PlaybackTransport playback={playback_} total={total} />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <PlaybackSpeedSelect playback={playback_} />
            <span className="text-muted-foreground">Program origin shift (mm)</span>
            {(['X', 'Y', 'Z'] as const).map((axis, i) => (
              <label key={axis} className="flex items-center gap-1">
                {axis}
                <input
                  type="number"
                  step="any"
                  className="w-16 rounded border border-border bg-background px-1 py-0.5 tabular-nums"
                  value={shift[i]}
                  onChange={(e) => {
                    const next: [number, number, number] = [...shift];
                    next[i] = Number(e.target.value) || 0;
                    setShift(next);
                  }}
                />
              </label>
            ))}
          </div>
          <PointReadoutRow
            toolpath={toolpath.data}
            t={t}
            tools={
              (shown === ALL
                ? all?.result.generated?.tools
                : shownGroup
                  ? shownGroup.job.result.generated?.tools
                  : shownProgram?.result.generated?.tools) ?? []
            }
          />
          {!(groups && together) && (
            <p className="leading-snug text-muted-foreground">
              {shownProgram?.result.generated?.source === 'drawing'
                ? "Planned from the drawing: the part has no 3D model to draw it on, and its features' positions are assumed, so only the time and the moves are shown."
                : toolpath.data.frame === 'model'
                  ? 'Generated from the model: drawn where it cuts the part, its setup already applied.'
                  : "Drawn in the program's own coordinates, placed on the model's origin; set the shift when the program's origin (G54) is elsewhere."}{' '}
              The cuts still to come are grey and take their operation's colour as the
              tool cuts them; rapids are dashed grey.
              {toolpath.data.thinned
                ? ` Thinned to ${toolpath.data.points.toLocaleString()} points for the viewer.`
                : ''}
              {toolpath.data.frame === 'lathe_xz_radius'
                ? ' A lathe program: X is a radius, drawn in the XZ plane.'
                : ''}
              {!together
                ? ''
                : unit === 'work plane'
                  ? " The work planes play one after another, each from its own side: the machine's time only. The table's turn between work planes and the part setup between setups are not in it."
                  : " The setups play one after another, each from its own side: the machine's time only, the part setup between them is not played."}
            </p>
          )}
        </>
      )}
    </section>
  );

  const card = (p: NcProgram, plane: { n: number; of: number } | null) => (
    <ProgramCard
      key={p.id}
      program={p}
      plane={plane}
      shown={shown === p.id}
      routeMachines={routeMachines}
      focus={shown === p.id ? focus : null}
      onPick={(op) => {
        pick(p.id, op);
      }}
      onShow={() => {
        show(shown === p.id ? null : p.id, true);
      }}
      playback={shown === p.id ? playback : null}
      onRemove={() => {
        if (shown === p.id) show(null);
        remove.mutate(p.id, {
          onError: (e) => {
            toast.error(message(e, 'The NC program could not be removed.'));
          },
        });
      }}
      removing={remove.isPending && remove.variables === p.id}
    />
  );

  return (
    <div className="space-y-2 text-xs">
      <input
        ref={picker}
        type="file"
        accept={ACCEPT}
        className="hidden"
        onChange={(e) => {
          upload(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {(fromDrawing || !fromModel) && (
        <p className="leading-snug text-muted-foreground">
          {fromDrawing
            ? 'This part has no 3D model: its toolpaths are planned from what its 2D drawing states (its size, holes and machined features), an estimate whose feature positions are assumed.'
            : "The part's toolpaths are generated from its 3D model and timed as the machine runs them. That time sets its machining cost."}
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {!(fromDrawing && fromModel) && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 px-2 text-xs"
            disabled={generate.isPending}
            onClick={generateFromModel}
          >
            {generate.isPending ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Wand2 className="h-3 w-3" />
            )}
            {generate.isPending
              ? 'Planning the setups…'
              : fromModel
                ? 'Generate again from 3D model'
                : `Generate from ${source}`}
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 px-2 text-xs"
          disabled={add.isPending}
          onClick={() => picker.current?.click()}
        >
          {add.isPending ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Upload className="h-3 w-3" />
          )}
          {add.isPending ? 'Timing the program…' : 'Upload NC program'}
        </Button>
      </div>
      {allCard ? (
        <AllSetupsCard
          all={all}
          groups={groups}
          unit={unit}
          plan={groups ? setupPlan : null}
          fromDrawing={fromModel.fromDrawing}
          routeSetups={routeSetups}
          unreachedPct={fromModel.unreachedPct}
          canPlay={playAll}
          shown={shown === ALL}
          focus={shown === ALL ? focus : null}
          partSetupS={partSetupS}
          onShow={() => {
            show(shown === ALL ? null : ALL, true);
          }}
          onPick={(op) => {
            if (playAll) pick(ALL, op);
          }}
          onShowSetup={(id) => {
            show(shown === id ? null : id);
          }}
          shownSetup={shown}
          machine={machineSetups.data?.machine?.name ?? null}
          playback={playbackInAll ? playback : null}
        />
      ) : (
        fromModel &&
        !groups && (
          <p className="leading-snug">
            <span className="font-medium">
              {fromModel.fromDrawing
                ? 'Estimated from the 2D drawing'
                : 'Generated from the 3D model'}
              :{' '}
            </span>
            {fromModel.setups.toString()} program{fromModel.setups === 1 ? '' : 's'},{' '}
            <span className="font-semibold tabular-nums">
              {formatSeconds(fromModel.totalS)}
            </span>{' '}
            on the machine
            {routeSetups ? (
              <span data-testid="cam-route-setups"> · {routeSetups}</span>
            ) : null}
            {fromModel.unreachedPct >= 2 ? (
              <span className="text-amber-600 dark:text-amber-400">
                ; about {fromModel.unreachedPct.toString()}% of the material to remove is
                not reached by these 3-axis setups
              </span>
            ) : null}
            .
          </p>
        )
      )}

      {generate.error && (
        <p className="text-destructive">
          {message(
            generate.error,
            `Toolpaths could not be generated from the ${source}.`,
          )}
        </p>
      )}
      {(programs.isLoading || machineSetups.isLoading) && (
        <p className="flex items-center gap-1.5 text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" />{' '}
          {programs.isLoading
            ? "Reading the part's programs…"
            : "Reading the part's setups…"}
        </p>
      )}
      {programs.error && (
        <p className="text-destructive">
          {message(programs.error, "The part's NC programs could not be read.")}
        </p>
      )}

      {!playbackInAll && !playbackInSetup && !playbackInCard && playback}

      {groups ? (
        <>
          {groups.map((g) => (
            <SetupCard
              key={g.id}
              group={g}
              of={groups.length}
              shown={shown === g.id}
              focus={shown === g.id ? focus : null}
              onPick={(op) => {
                pick(g.id, op);
              }}
              onShow={() => {
                show(shown === g.id ? null : g.id, true);
              }}
              playback={shown === g.id ? playback : null}
              onDownload={() => {
                downloadSetup(g.index);
              }}
              writing={writing === g.index}
              alone={groups.length === 1}
            />
          ))}
          {(kept ?? []).filter((p) => !p.result.generated).map((p) => card(p, null))}
        </>
      ) : machineSetups.isLoading ? null : (
        (kept ?? []).map((p) =>
          card(
            p,
            p.result.generated && unit === 'work plane'
              ? { n: p.result.generated.setupIndex, of: p.result.generated.setups }
              : null,
          ),
        )
      )}
      {wirePrograms.length > 0 && (
        <section aria-label="Wire EDM programs" className="space-y-2">
          <h4 className="pt-1 text-[11px] font-medium text-muted-foreground">Wire EDM</h4>
          {wirePrograms.map((p) => card(p, null))}
        </section>
      )}
    </div>
  );
}

function AllSetupsCard({
  all,
  groups,
  unit,
  plan,
  machine,
  fromDrawing,
  routeSetups,
  unreachedPct,
  canPlay,
  shown,
  focus,
  onShow,
  onPick,
  onShowSetup,
  shownSetup,
  partSetupS,
  playback,
}: {
  all: { result: NcProgram['result']; setups: SetupEntry[] };
  fromDrawing: boolean;
  routeSetups: string | null;
  unreachedPct: number;
  partSetupS: number | null;
  groups: SetupGroup[] | null;
  plan: CamSetupPlan | null;
  machine: string | null;
  unit: 'work plane' | 'setup';
  canPlay: boolean;
  shown: boolean;
  focus: number | null;
  onShow: () => void;
  onPick: (op: number) => void;
  onShowSetup: (id: string) => void;
  shownSetup: string | null;
  playback: ReactNode;
}) {
  const r = all.result;
  const over = machineOverCam(r);
  const [open, setOpen] = useState(false);
  const machines = [...new Set(all.setups.map((e) => e.program.machine.name))];
  const longest = Math.max(...all.setups.map((e) => e.program.result.totalS), 1);
  const longestSetup = Math.max(...(groups ?? []).map((g) => g.job.result.totalS), 1);
  const plural = (n: number, word: string) =>
    `${n.toString()} ${word}${n === 1 ? '' : 's'}`;
  const rows: ({ setup: SetupGroup } | { entry: SetupEntry; n: number })[] = groups
    ? groups.map((g) => ({ setup: g }))
    : all.setups.map((entry, at) => ({ entry, n: at + 1 }));
  const turns = r.indexS !== undefined;
  const travel = r.retractS !== undefined;
  const why = plan
    ? `${plan.basis}${plan.assumed ? `. Assumed: ${plan.assumed}` : ''}`
    : undefined;
  return (
    <section
      aria-label="All setups"
      className="rounded-md border border-primary/40 bg-primary/5 px-2.5 py-2"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p
            className="font-medium"
            data-testid="cam-all-setups-title"
            title={groups ? why : undefined}
          >
            {groups ? (
              <>
                All{' '}
                <span data-testid="cam-route-setups">
                  {plural(groups.length, 'setup')}
                </span>{' '}
                together
              </>
            ) : (
              `All ${plural(all.setups.length, unit)} together`
            )}
          </p>
          {groups ? (
            <p className="leading-snug text-muted-foreground">
              {machine ?? machines.join(', ')}
              {unreachedPct >= 2 ? (
                <span className="text-amber-800 dark:text-amber-300">
                  {' '}
                  · about {unreachedPct.toString()}% of the material to remove is not
                  reached
                </span>
              ) : null}
            </p>
          ) : (
            <p className="leading-snug text-muted-foreground">
              {fromDrawing
                ? 'Estimated from the 2D drawing'
                : 'Generated from the 3D model'}
              : {all.setups.length.toString()} programs
              {unit === 'work plane'
                ? ', one for each side the part is cut from (a work plane),'
                : ''}{' '}
              on {machines.join(', ')}
              {routeSetups ? (
                <span data-testid="cam-route-setups"> · {routeSetups}</span>
              ) : null}
              {unreachedPct >= 2 ? (
                <span className="text-amber-600 dark:text-amber-400">
                  ; about {unreachedPct.toString()}% of the material to remove is not
                  reached by these 3-axis setups
                </span>
              ) : null}
              .
            </p>
          )}
        </div>
        {canPlay && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 shrink-0 gap-1 px-2 text-[11px]"
            onClick={onShow}
          >
            {shown ? <EyeOff className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            {shown ? 'Hide' : 'Play all on model'}
          </Button>
        )}
      </div>
      {playback}
      <dl className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-0.5 tabular-nums">
        <dt className="text-muted-foreground">Machine time (CAM), all setups</dt>
        <dd className="text-right font-semibold" data-testid="cam-all-setups-total">
          {formatSeconds(r.totalS)}
        </dd>
        {partSetupS != null && partSetupS > 0 && (
          <>
            <dt
              className="text-muted-foreground"
              title="The route's Part Setup line as the cost holds it: loading the part, clamping and unclamping it in each setup, turning it over between setups and unloading it, from the reference's own times"
            >
              Part setup: load, clamp each setup, turn over, unload
            </dt>
            <dd className="text-right" data-testid="cam-part-setup">
              {formatSeconds(partSetupS)}
            </dd>
            <dt className="font-medium">On the machine for one part</dt>
            <dd className="text-right font-semibold" data-testid="cam-part-total">
              {formatSeconds(r.totalS + partSetupS)}
            </dd>
          </>
        )}
        <dt className="text-muted-foreground">Length / feed (CAM screen)</dt>
        <dd className="text-right">
          {formatSeconds(r.nominalS)}
          {over != null
            ? ` (${over >= 0 ? '+' : ''}${over.toString()}% on the machine)`
            : ''}
        </dd>
        <TimeSplit result={r} />
        <dt className="text-muted-foreground">
          {unit === 'work plane'
            ? 'Work planes · operations · tools'
            : 'Setups · operations · tools'}
        </dt>
        <dd className="text-right" data-testid="cam-counts">
          {all.setups.length.toString()} · {r.operations.length.toString()} ·{' '}
          {(r.generated?.tools.length ?? 0).toString()}
        </dd>
      </dl>
      {!r.complete && (
        <p className="mt-1 leading-snug text-amber-600 dark:text-amber-400">
          Incomplete: a program has motion that is not timed (its card says which).
        </p>
      )}
      {groups && <PlanWarnings result={r} />}
      {!groups && (
        <p className="mt-1 leading-snug text-muted-foreground">
          {partSetupS != null && partSetupS > 0
            ? "Part setup is the route's Part Setup line as costed, from the reference's load, clamping and turn-over times; the machine's set-up for the batch is costed apart, once a batch."
            : 'The time to clamp the part between setups is not in these times: the part has no costed Part Setup line yet (it is costed when a route is applied).'}
        </p>
      )}
      <div className="mt-1.5 overflow-x-auto">
        <table
          className={`w-full border-collapse text-[11px] tabular-nums ${groups ? '' : 'min-w-[34rem]'}`}
        >
          <caption className="pb-1 text-left font-medium">
            {unit === 'work plane' ? 'Work planes' : 'Setups'}{' '}
            <span className="font-normal text-muted-foreground">
              · pick one to play it alone
            </span>
          </caption>
          <thead>
            <tr className="border-b border-border text-left text-muted-foreground">
              <th className="py-0.5 pr-2 font-normal">#</th>
              <th className="pr-2 font-normal">
                {unit === 'work plane' ? 'Work plane' : 'Setup'}
              </th>
              <th className="pr-2 text-right font-normal">Ops</th>
              <th className="pr-2 text-right font-normal">Cut length</th>
              <th className="pr-2 text-right font-normal">Cutting</th>
              <th className="pr-2 text-right font-normal">Rapid</th>
              {travel && <th className="pr-2 text-right font-normal">To tool change</th>}
              <th className="pr-2 text-right font-normal">Tool change</th>
              {turns && <th className="pr-2 text-right font-normal">Table turn</th>}
              <th className="pr-2 text-right font-normal">Total</th>
              {!groups && <th className="w-20 font-normal">Share</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const ofSetup = 'setup' in row ? row.setup : null;
              const id = ofSetup
                ? ofSetup.id
                : 'entry' in row
                  ? row.entry.program.id
                  : '';
              const x = ofSetup
                ? ofSetup.job.result
                : 'entry' in row
                  ? row.entry.program.result
                  : r;
              const name = ofSetup
                ? `Setup ${ofSetup.index.toString()} · ${plural(ofSetup.sides, 'side')}${ofSetup.oblique ? ' · on an angle fixture' : ''}`
                : 'entry' in row
                  ? unit === 'work plane'
                    ? workPlaneName(row.entry.title)
                    : row.entry.title
                  : '';
              const share = ofSetup ? x.totalS / longestSetup : x.totalS / longest;
              return (
                <tr
                  key={id}
                  aria-selected={shownSetup === id}
                  tabIndex={0}
                  title={
                    ofSetup
                      ? 'Play this setup alone on the model'
                      : `Play this ${unit} alone on the model`
                  }
                  data-testid={ofSetup ? 'cam-setup-row' : 'cam-plane-row'}
                  className={`cursor-pointer border-b border-border/50 hover:bg-muted/50 ${shownSetup === id ? 'bg-primary/10 font-medium' : ''}`}
                  onClick={() => {
                    onShowSetup(id);
                  }}
                  onKeyDown={(k) => {
                    if (k.key === 'Enter' || k.key === ' ') {
                      k.preventDefault();
                      onShowSetup(id);
                    }
                  }}
                >
                  <td className="py-0.5 pr-2 text-muted-foreground">
                    {ofSetup ? ofSetup.index : 'n' in row ? row.n : ''}
                  </td>
                  <td className="max-w-[14rem] truncate pr-2" title={name}>
                    {name}
                  </td>
                  <td className="pr-2 text-right">{x.operations.length}</td>
                  <td className="pr-2 text-right">{mm(x.cuttingMm)}</td>
                  <td className="pr-2 text-right">{formatSeconds(x.cuttingS)}</td>
                  <td className="pr-2 text-right">{formatSeconds(x.rapidS)}</td>
                  {travel && (
                    <td className="pr-2 text-right">{formatSeconds(x.retractS ?? 0)}</td>
                  )}
                  <td className="pr-2 text-right">{formatSeconds(x.toolChangeS)}</td>
                  {turns && (
                    <td className="pr-2 text-right">{formatSeconds(x.indexS ?? 0)}</td>
                  )}
                  <td className="pr-2 text-right font-medium">
                    {formatSeconds(x.totalS)}
                  </td>
                  {!groups && (
                    <td>
                      <span className="block h-1.5 rounded bg-muted">
                        <span
                          className="block h-1.5 rounded bg-primary"
                          style={{ width: `${Math.max(2, share * 100).toString()}%` }}
                        />
                      </span>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="font-medium">
              <td colSpan={2} className="pt-1">
                {unit === 'setup' ? 'All setups' : 'All work planes'}
              </td>
              <td className="pt-1 pr-2 text-right">{r.operations.length}</td>
              <td className="pt-1 pr-2 text-right">{mm(r.cuttingMm)}</td>
              <td className="pt-1 pr-2 text-right">{formatSeconds(r.cuttingS)}</td>
              <td className="pt-1 pr-2 text-right">{formatSeconds(r.rapidS)}</td>
              {travel && (
                <td className="pt-1 pr-2 text-right">{formatSeconds(r.retractS ?? 0)}</td>
              )}
              <td className="pt-1 pr-2 text-right">{formatSeconds(r.toolChangeS)}</td>
              {turns && (
                <td className="pt-1 pr-2 text-right">{formatSeconds(r.indexS ?? 0)}</td>
              )}
              <td className="pt-1 pr-2 text-right">{formatSeconds(r.totalS)}</td>
              {!groups && <td />}
            </tr>
          </tfoot>
        </table>
      </div>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="mt-1 flex items-center gap-1 text-muted-foreground hover:text-foreground">
          {open ? (
            <ChevronDown className="h-3 w-3" />
          ) : (
            <ChevronRight className="h-3 w-3" />
          )}
          {r.operations.length.toString()} operations and{' '}
          {(r.generated?.tools.length ?? 0).toString()} tools over all{' '}
          {unit === 'setup' ? 'setups' : 'work planes'}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <OperationTable
            result={r}
            focus={focus}
            onPick={onPick}
            totalLabel={unit === 'setup' ? 'All setups total' : 'All work planes total'}
          />
          <ToolSheet
            result={r}
            caption={unit === 'setup' ? 'Tools (all setups)' : 'Tools (all work planes)'}
          />
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}

function TimeSplit({ result: r }: { result: NcProgram['result'] }) {
  const turns = r.indexS !== undefined;
  const travel = r.retractS !== undefined;
  return (
    <>
      <dt className="text-muted-foreground">
        Cutting · rapid{travel ? ' · to tool change' : ''} · tool change
        {turns ? ' · table turn' : ''}
      </dt>
      <dd className="text-right">
        {formatSeconds(r.cuttingS)} · {formatSeconds(r.rapidS)}
        {travel ? ` · ${formatSeconds(r.retractS ?? 0)}` : ''} ·{' '}
        {formatSeconds(r.toolChangeS)}
        {turns ? ` · ${formatSeconds(r.indexS ?? 0)}` : ''}
      </dd>
      <dt className="text-muted-foreground">
        Cut length · tool changes{turns ? ' · table turns' : ''}
      </dt>
      <dd className="text-right" data-testid="cam-changes">
        {mm(r.cuttingMm)} · {r.counts.toolChanges.toString()}
        {turns ? ` · ${(r.counts.tableTurns ?? 0).toString()}` : ''}
      </dd>
    </>
  );
}

function PlanWarnings({ result: r }: { result: NcProgram['result'] }) {
  const warnings = r.generated?.warnings ?? [];
  if (warnings.length === 0) return null;
  return (
    <ul
      className="mt-1 list-disc space-y-0.5 pl-4 leading-snug text-amber-800 dark:text-amber-300"
      data-testid="cam-plan-warnings"
    >
      {warnings.map((w) => (
        <li key={w}>{w}</li>
      ))}
    </ul>
  );
}

function SetupCard({
  group,
  of,
  shown,
  focus,
  onPick,
  onShow,
  playback,
  onDownload,
  writing,
  alone,
}: {
  group: SetupGroup;
  of: number;
  shown: boolean;
  focus: number | null;
  onPick: (op: number) => void;
  onShow: () => void;
  alone: boolean;
  playback: ReactNode;
  onDownload: () => void;
  writing: boolean;
}) {
  const r = group.job.result;
  const [ops, setOps] = useState(false);
  const tools = toolSheet(r).length;
  return (
    <section
      aria-label={`Setup ${group.index.toString()}`}
      data-testid="cam-setup-card"
      className="rounded-md border border-border px-2.5 py-2"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 font-medium" data-testid="cam-setup-title">
          Setup {group.index.toString()} of {of.toString()} · {group.sides.toString()}{' '}
          side{group.sides === 1 ? '' : 's'}
          {group.oblique ? ' · on an angle fixture' : ''}
        </p>
        <div className="flex shrink-0 gap-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 gap-1 px-2 text-[11px]"
            onClick={onShow}
          >
            {shown ? <EyeOff className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            {shown ? 'Hide' : 'Play setup on model'}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 px-2"
            aria-label={`Download the NC program of setup ${group.index.toString()}`}
            title="Download NC program"
            disabled={writing}
            onClick={onDownload}
          >
            {writing ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Download className="h-3 w-3" />
            )}
          </Button>
        </div>
      </div>
      {playback}
      <dl className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-0.5 tabular-nums">
        <dt className="text-muted-foreground">Machine time (CAM), this setup</dt>
        <dd className="text-right font-semibold" data-testid="cam-setup-total">
          {formatSeconds(r.totalS)}
        </dd>
        <TimeSplit result={r} />
        <dt className="text-muted-foreground">Sides · operations · tools</dt>
        <dd className="text-right">
          {group.sides.toString()} · {r.operations.length.toString()} · {tools.toString()}
        </dd>
      </dl>
      {!r.complete && (
        <p className="mt-1 leading-snug text-amber-600 dark:text-amber-400">
          Incomplete:{' '}
          {r.warnings
            .map(
              (w) =>
                `${w.text} (${w.count.toString()}×, from line ${w.firstLine?.toString() ?? '?'})`,
            )
            .join('; ')}
          .
        </p>
      )}
      {alone && <PlanWarnings result={r} />}
      <Collapsible open={ops} onOpenChange={setOps}>
        <CollapsibleTrigger className="mt-1 flex min-h-6 items-center gap-1 text-muted-foreground hover:text-foreground">
          {ops ? (
            <ChevronDown className="h-3 w-3" />
          ) : (
            <ChevronRight className="h-3 w-3" />
          )}
          {r.operations.length.toString()} operations and {tools.toString()} tools in this
          setup
        </CollapsibleTrigger>
        <CollapsibleContent>
          <OperationTable
            result={r}
            focus={focus}
            onPick={onPick}
            totalLabel={`Setup ${group.index.toString()} total`}
          />
          <ToolSheet result={r} caption={`Tools (setup ${group.index.toString()})`} />
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}

function ProgramCard({
  program: p,
  plane,
  shown,
  focus,
  onPick,
  onShow,
  onRemove,
  removing,
  routeMachines,
  playback,
}: {
  program: NcProgram;
  shown: boolean;
  focus: number | null;
  onPick: (op: number) => void;
  routeMachines: readonly { label: string }[] | null;
  plane: { n: number; of: number } | null;
  onShow: () => void;
  onRemove: () => void;
  removing: boolean;
  playback: ReactNode;
}) {
  const r = p.result;
  const over = machineOverCam(r);
  const assumed = assumedValues(p);
  const [open, setOpen] = useState(false);
  const onRoute = r.generated ? programOnRoute(r.generated.setup, routeMachines) : null;
  return (
    <div className="rounded-md border border-border px-2.5 py-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-all font-medium" data-testid="nc-program-title">
            {plane && onRoute
              ? `Work plane ${plane.n.toString()} of ${plane.of.toString()} · ${workPlaneName(onRoute.title)}`
              : onRoute
                ? onRoute.title
                : p.fileName}
          </p>
          <p className="text-muted-foreground">
            {r.generated
              ? `${r.generated.source === 'drawing' ? 'Estimated from the 2D drawing' : 'From the 3D model'}, program ${r.generated.setupIndex.toString()} of ${r.generated.setups.toString()} · `
              : ''}
            {onRoute?.madeOn
              ? `made on the route's ${onRoute.madeOn}; timed here on ${p.machine.name}`
              : `${p.machine.name}${p.kind === 'lathe' ? ' (read as a lathe program)' : ''}`}
          </p>
        </div>
        <div className="flex shrink-0 gap-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 gap-1 px-2 text-[11px]"
            onClick={onShow}
          >
            {shown ? <EyeOff className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            {shown ? 'Hide' : 'Play on model'}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 px-2"
            aria-label="Remove"
            disabled={removing}
            onClick={onRemove}
          >
            {removing ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Trash2 className="h-3 w-3" />
            )}
          </Button>
        </div>
      </div>
      {playback}
      <dl className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-0.5 tabular-nums">
        <dt className="text-muted-foreground">Machine time (CAM)</dt>
        <dd className="text-right font-semibold">{formatSeconds(r.totalS)}</dd>
        <dt className="text-muted-foreground">Length / feed (CAM screen)</dt>
        <dd className="text-right">
          {formatSeconds(r.nominalS)}
          {over != null
            ? ` (${over >= 0 ? '+' : ''}${over.toString()}% on the machine)`
            : ''}
        </dd>
        {p.kind === 'wire' ? (
          <>
            <dt className="text-muted-foreground">
              Cutting · positioning · wire threading
            </dt>
            <dd className="text-right">
              {formatSeconds(r.cuttingS)} · {formatSeconds(r.rapidS)} ·{' '}
              {formatSeconds(r.threadS ?? 0)}
            </dd>
          </>
        ) : (
          <>
            <dt className="text-muted-foreground">
              Cutting · rapid{r.retractS !== undefined ? ' · to tool change' : ''} · tool
              change
            </dt>
            <dd className="text-right">
              {formatSeconds(r.cuttingS)} · {formatSeconds(r.rapidS)}
              {r.retractS !== undefined ? ` · ${formatSeconds(r.retractS)}` : ''} ·{' '}
              {formatSeconds(r.toolChangeS)}
            </dd>
          </>
        )}
      </dl>
      {!r.complete && (
        <p className="mt-1 leading-snug text-amber-600 dark:text-amber-400">
          Incomplete:{' '}
          {r.warnings
            .map(
              (w) =>
                `${w.text} (${w.count.toString()}×, from line ${w.firstLine?.toString() ?? '?'})`,
            )
            .join('; ')}
          .
        </p>
      )}
      {assumed.length > 0 && (
        <details className="mt-1 text-muted-foreground" data-testid="nc-machine-values">
          <summary className="cursor-pointer leading-snug">
            {assumed.length.toString()} machine values are assumptions, not this
            machine&apos;s own
          </summary>
          <table className="mt-1 w-full tabular-nums">
            <thead>
              <tr className="border-b border-border text-left">
                <th className="py-0.5 pr-2 font-normal">Value</th>
                <th className="pr-2 text-right font-normal">Figure</th>
                <th className="pr-2 font-normal">Rests on</th>
              </tr>
            </thead>
            <tbody>
              {machineValueRows(p).map((v) => (
                <tr key={v.key} className="border-b border-border/50 align-top">
                  <td className="py-0.5 pr-2 text-foreground">
                    {v.name}
                    <span className="block leading-snug text-muted-foreground">
                      {v.source}
                    </span>
                  </td>
                  <td className="pr-2 text-right text-foreground">{v.value}</td>
                  <td
                    className={`pr-2 ${v.assumed ? 'text-amber-600 dark:text-amber-400' : 'text-foreground'}`}
                  >
                    {v.basis}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {r.generated && r.generated.warnings.length > 0 && (
        <ul className="mt-1 list-disc space-y-0.5 pl-4 leading-snug text-amber-600 dark:text-amber-400">
          {r.generated.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      {p.kind === 'wire' && r.generated && (
        <>
          <p
            className="mt-1 leading-snug text-muted-foreground"
            title={r.generated.assumptions.join('\n')}
          >
            The wire follows each slot&apos;s own outline, at the feeds the Wire EDM cost
            line works out from this machine&apos;s technology table: hover to read what
            was assumed.
          </p>
          {(r.generated.wire?.notGenerated.length ?? 0) > 0 && (
            <div
              className="mt-1 leading-snug text-amber-600 dark:text-amber-400"
              data-testid="wire-not-written"
            >
              <p>No path is written for:</p>
              <ul className="list-disc pl-4">
                {r.generated.wire?.notGenerated.map((n) => (
                  <li key={n.slot}>
                    {n.label}: {n.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {p.kind !== 'wire' && r.generated && (
        <details className="mt-1 text-muted-foreground" data-testid="nc-cutting-data">
          <summary className="cursor-pointer leading-snug">
            Cut as {r.generated.materialGroup.replace('_', ' ')} with{' '}
            {r.generated.tools.length.toString()} tools, at{' '}
            {r.generated.cuttingSources?.length
              ? "the tool makers' published values, held to this machine and to each feature's depth"
              : r.generated.version === 'cam-gen-1'
                ? 'starting values'
                : "tool makers' published values"}
            , not this shop&apos;s own
          </summary>
          {r.generated.cuttingSources && r.generated.cuttingSources.length > 0 && (
            <table className="mt-1 w-full tabular-nums">
              <thead>
                <tr className="border-b border-border text-left">
                  <th className="py-0.5 pr-2 font-normal">Cutting figure</th>
                  <th className="pr-2 text-right font-normal">Figure</th>
                  <th className="pr-2 font-normal">Rests on</th>
                </tr>
              </thead>
              <tbody>
                {r.generated.cuttingSources.map((c) => (
                  <tr key={c.value} className="border-b border-border/50 align-top">
                    <td className="py-0.5 pr-2 text-foreground">
                      {c.value}
                      <span className="block leading-snug text-muted-foreground">
                        {c.source}
                      </span>
                    </td>
                    <td className="pr-2 text-right text-foreground">{c.figure}</td>
                    <td
                      className={`pr-2 ${c.basis === 'assumption' || c.check ? 'text-amber-600 dark:text-amber-400' : 'text-foreground'}`}
                    >
                      {cuttingBasisName(c.basis)}
                      {c.check ? ', above the reference range' : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {r.generated.assumptions.length > 0 && (
            <ul className="mt-1 list-disc space-y-0.5 pl-4 leading-snug">
              {r.generated.assumptions.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
          )}
        </details>
      )}
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="mt-1 flex items-center gap-1 text-muted-foreground hover:text-foreground">
          {open ? (
            <ChevronDown className="h-3 w-3" />
          ) : (
            <ChevronRight className="h-3 w-3" />
          )}
          {r.operations.length.toString()} operations
        </CollapsibleTrigger>
        <CollapsibleContent>
          <OperationTable result={r} focus={focus} onPick={onPick} />
          <ToolSheet result={r} />
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

const mm = (v: number) =>
  v >= 1000
    ? `${(Math.round(v / 10) / 100).toString()} m`
    : `${Math.round(v).toString()} mm`;

function OperationTable({
  result: r,
  focus,
  onPick,
  totalLabel = 'Setup total',
}: {
  result: NcProgram['result'];
  focus: number | null;
  onPick: (op: number) => void;
  totalLabel?: string;
}) {
  const longest = Math.max(...r.operations.map((o) => o.totalS), 1);
  const opensSetup = (n: number) => {
    const o = r.operations[n];
    return !!o?.setup && o.setup !== r.operations[n - 1]?.setup;
  };
  const turns = r.indexS !== undefined;
  const travel = r.retractS !== undefined;
  const tools = new Map(toolSheet(r).map((t) => [t.tool, t]));
  return (
    <div className="mt-1.5 overflow-x-auto">
      <table className="w-full min-w-[42rem] border-collapse text-[11px] tabular-nums">
        <caption className="pb-1 text-left font-medium">
          Operations{' '}
          <span className="font-normal text-muted-foreground">
            · pick one to see it on the model
          </span>
        </caption>
        <thead>
          <tr className="border-b border-border text-left text-muted-foreground">
            <th className="py-0.5 pr-2 font-normal">#</th>
            <th className="pr-2 font-normal">Operation</th>
            <th className="pr-2 font-normal">Tool</th>
            <th
              className="pr-2 text-right font-normal"
              title="The feed the operation cuts most of its length at, as its program writes it: slower than the tool's base feed where the cutter reaches deep, faster on a semi-finish"
            >
              Feed mm/min
            </th>
            <th
              className="pr-2 text-right font-normal"
              title="The spindle speed the operation cuts most of its length at: slower than the tool's base speed where the cutter reaches deep"
            >
              rpm
            </th>
            <th
              className="pr-2 text-right font-normal"
              title="Depth of cut: the step down between levels, measured from the operation's own program. ≤ is the tool's planned limit, where there is no step to measure"
            >
              DOC mm
            </th>
            <th
              className="pr-2 text-right font-normal"
              title="Planned sideways cut: the stepover in roughing and facing, the wall stock taken in finishing"
            >
              Stepover mm
            </th>
            <th className="pr-2 text-right font-normal">Cut length</th>
            <th className="pr-2 text-right font-normal">Cutting</th>
            <th className="pr-2 text-right font-normal">Rapid</th>
            {travel && <th className="pr-2 text-right font-normal">To tool change</th>}
            <th className="pr-2 text-right font-normal">Tool change</th>
            {turns && <th className="pr-2 text-right font-normal">Table turn</th>}
            <th className="pr-2 text-right font-normal">Total</th>
            <th className="w-20 font-normal">Share</th>
          </tr>
        </thead>
        <tbody>
          {r.operations.map((o, n) => {
            const tool = tools.get(o.tool ?? 'Not set');
            const depth = operationDepth(o, tool);
            const stepover = operationStepover(o, tool);
            return [
              opensSetup(n) ? (
                <tr
                  key={`setup-${o.index.toString()}`}
                  className="border-b border-border bg-muted/40"
                >
                  <td
                    colSpan={13 + (travel ? 1 : 0) + (turns ? 1 : 0)}
                    className="py-0.5 font-medium"
                  >
                    {o.setup}
                  </td>
                </tr>
              ) : null,
              <tr
                key={o.index}
                aria-selected={focus === o.index}
                tabIndex={0}
                title={`${o.side ? `Cut on ${o.side}. ` : ''}Show this operation on the 3D model`}
                className={`cursor-pointer border-b border-border/50 hover:bg-muted/50 ${focus === o.index ? 'bg-primary/10 font-medium' : ''}`}
                onClick={() => {
                  onPick(o.index);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onPick(o.index);
                  }
                }}
              >
                <td className="py-0.5 pr-2 text-muted-foreground">{n + 1}</td>
                <td className="max-w-[16rem] pr-2">
                  <span className="flex items-center gap-1.5">
                    <span
                      className="inline-block h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: operationColour(o.index) }}
                    />
                    <span className="truncate" title={operationName(o)}>
                      {operationName(o)}
                    </span>
                  </span>
                </td>
                <td className="pr-2">{o.tool ? `T${o.tool}` : 'Not set'}</td>
                <td className="pr-2 text-right">
                  {o.feedMmMin != null
                    ? Math.round(o.feedMmMin).toLocaleString()
                    : 'Not set'}
                </td>
                <td className="pr-2 text-right">
                  {o.rpm != null ? Math.round(o.rpm).toLocaleString() : 'Not set'}
                </td>
                <td className="pr-2 text-right" title={depth.title}>
                  {depth.text}
                </td>
                <td className="pr-2 text-right" title={stepover.title}>
                  {stepover.text}
                </td>
                <td className="pr-2 text-right">{mm(o.cuttingMm)}</td>
                <td className="pr-2 text-right">{formatSeconds(o.cuttingS)}</td>
                <td className="pr-2 text-right">{formatSeconds(o.rapidS)}</td>
                {travel && (
                  <td className="pr-2 text-right">{formatSeconds(o.retractS ?? 0)}</td>
                )}
                <td className="pr-2 text-right">{formatSeconds(o.toolChangeS)}</td>
                {turns && (
                  <td className="pr-2 text-right">{formatSeconds(o.indexS ?? 0)}</td>
                )}
                <td className="pr-2 text-right font-medium">{formatSeconds(o.totalS)}</td>
                <td>
                  <span className="block h-1.5 rounded bg-muted">
                    <span
                      className="block h-1.5 rounded"
                      style={{
                        width: `${Math.max(2, (o.totalS / longest) * 100).toString()}%`,
                        backgroundColor: operationColour(o.index),
                      }}
                    />
                  </span>
                </td>
              </tr>,
            ];
          })}
        </tbody>
        <tfoot>
          <tr className="font-medium">
            <td colSpan={7} className="pt-1">
              {totalLabel}
            </td>
            <td className="pt-1 pr-2 text-right">{mm(r.cuttingMm)}</td>
            <td className="pt-1 pr-2 text-right">{formatSeconds(r.cuttingS)}</td>
            <td className="pt-1 pr-2 text-right">{formatSeconds(r.rapidS)}</td>
            {travel && (
              <td className="pt-1 pr-2 text-right">{formatSeconds(r.retractS ?? 0)}</td>
            )}
            <td className="pt-1 pr-2 text-right">{formatSeconds(r.toolChangeS)}</td>
            {turns && (
              <td className="pt-1 pr-2 text-right">{formatSeconds(r.indexS ?? 0)}</td>
            )}
            <td className="pt-1 pr-2 text-right">{formatSeconds(r.totalS)}</td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function ToolSheet({
  result: r,
  caption = 'Tools (setup sheet)',
}: {
  result: NcProgram['result'];
  caption?: string;
}) {
  const rows = toolSheet(r);
  if (rows.length === 0) return null;
  return (
    <div className="mt-2.5 overflow-x-auto">
      <table className="w-full min-w-[44rem] border-collapse text-[11px] tabular-nums">
        <caption className="pb-1 text-left font-medium">{caption}</caption>
        <thead>
          <tr className="border-b border-border text-left text-muted-foreground">
            <th className="py-0.5 pr-2 font-normal">Tool</th>
            <th className="pr-2 font-normal">Cutter</th>
            <th className="pr-2 text-right font-normal">Ø mm</th>
            <th className="pr-2 text-right font-normal">Teeth</th>
            <th
              className="pr-2 text-right font-normal"
              title="n = 1000 × vc ÷ (π × D), from the tool's cutting speed and diameter, held to the machine's top spindle speed (and a rigid tap's limit) where the formula asks for more. An operation where the cutter reaches deep turns slower: its own speed is in the operations table. A lathe tool at constant surface speed: from where its cut starts to where it ends"
            >
              Base rpm
            </th>
            <th
              className="pr-2 text-right font-normal"
              title="The tool's own feed. An operation runs slower where the cutter reaches deep and faster on a semi-finish: its own feed is in the operations table"
            >
              Base feed mm/min
            </th>
            <th
              className="pr-2 text-right font-normal"
              title="Cutting speed at the spindle speed used"
            >
              vc m/min
            </th>
            <th
              className="pr-2 text-right font-normal"
              title="Feed a tooth (end and face mills), a revolution (drills), or the pitch (taps)"
            >
              fz / f mm
            </th>
            <th
              className="pr-2 text-right font-normal"
              title="Roughing depth of cut × stepover; a lathe tool's depth of cut a side"
            >
              ap × ae mm
            </th>
            <th className="pr-2 text-right font-normal">Ops</th>
            <th className="pr-2 text-right font-normal">Cutting</th>
            <th className="text-right font-normal">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const formula = spindleHeldFrom(t);
            return (
              <tr key={t.tool} className="border-b border-border/50">
                <td className="py-0.5 pr-2 font-medium">
                  {t.tool === 'Not set' ? 'Not set' : `T${t.tool}`}
                </td>
                <td className="max-w-[12rem] truncate pr-2" title={t.label ?? ''}>
                  {t.label ?? 'Not set'}
                </td>
                <td className="pr-2 text-right">{t.diameterMm ?? 'Not set'}</td>
                <td className="pr-2 text-right">{t.teeth ?? 'Not set'}</td>
                <td className="pr-2 text-right">
                  {toolSpeedText(t).rpm}
                  {formula != null && (
                    <span className="block text-[10px] text-muted-foreground">
                      formula {Math.round(formula).toLocaleString()}
                    </span>
                  )}
                </td>
                <td className="pr-2 text-right">{toolSpeedText(t).feed}</td>
                <td className="pr-2 text-right">
                  {t.vc != null ? Math.round(t.vc).toLocaleString() : 'Not set'}
                </td>
                <td className="pr-2 text-right">
                  {t.fz != null ? t.fz.toFixed(3) : 'Not set'}
                </td>
                <td className="pr-2 text-right">
                  {t.ap != null && t.ae != null
                    ? `${t.ap.toFixed(1)} × ${t.ae.toFixed(1)}`
                    : t.ap != null
                      ? t.ap.toFixed(1)
                      : t.ae != null
                        ? `ae ${t.ae.toFixed(1)}`
                        : 'Not set'}
                </td>
                <td className="pr-2 text-right">{t.operations}</td>
                <td className="pr-2 text-right">{formatSeconds(t.cuttingS)}</td>
                <td className="text-right font-medium">{formatSeconds(t.totalS)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function PointReadoutRow({
  toolpath,
  t,
  tools,
}: {
  toolpath: Toolpath;
  t: number;
  tools: readonly { number: number; rpm: number; label: string }[];
}) {
  const r = pointReadout(toolpath, t);
  if (!r) return null;
  const tool =
    r.operation?.tool != null
      ? tools.find((x) => String(x.number) === r.operation?.tool)
      : undefined;
  const [x, y, z] = r.position;
  return (
    <dl
      aria-label="Point on the toolpath"
      className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 rounded border border-border/60 bg-background/60 px-2 py-1.5 tabular-nums"
    >
      <dt className="text-muted-foreground">Point</dt>
      <dd>
        X {x.toFixed(2)} · Y {y.toFixed(2)} · Z {z.toFixed(2)} mm
      </dd>
      <dt className="text-muted-foreground">Move</dt>
      <dd>
        {r.kind === 'cut'
          ? 'Cutting'
          : r.kind === 'thread'
            ? 'Threading the wire'
            : 'Rapid'}{' '}
        · {r.speedMmMin.toLocaleString()} mm/min
        {tool && r.kind === 'cut'
          ? ` · ${Math.round(tool.rpm).toLocaleString()} rpm`
          : ''}
      </dd>
      <dt className="text-muted-foreground">Operation</dt>
      <dd className="truncate">
        {r.operation
          ? `${r.operation.setup ? `${r.operation.setup} · ` : ''}${r.operation.tool ? `T${r.operation.tool} ` : ''}${r.operation.label}`
          : 'Not set'}
        {tool ? ` · ${tool.label}` : ''}
      </dd>
    </dl>
  );
}
