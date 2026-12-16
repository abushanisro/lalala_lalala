"use client";

import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChevronDown, ChevronRight, EyeOff, Loader2, Pause, Play, Trash2, Upload, Wand2 } from "@/components/ui/icons";
import { ApiError } from "@/lib/api/client";
import { useAddNcProgram, useGenerateNcPrograms, useNcPrograms, useNcToolpath, useNcToolpaths, useRemoveNcProgram } from "@/lib/api/hooks/useNcPrograms";
import {
  allSetups, assumedValues, type CamSetupPlan, formatSeconds, generatedTotal, isCurrentGenerated, joinToolpaths, machineOverCam, type NcProgram, operationColour, operationName, operationStart, pointReadout, programOnRoute, type SetupEntry, type SetupGroup, setupGroups, type Toolpath, type ToolpathOverlay, toolSheet, toolSpeedText, workPlaneName,
} from "@/lib/cam/nc-programs";

export type { ToolpathOverlay } from "@/lib/cam/nc-programs";

interface Props {
  itemId: string;
  /** The quote's lines (the applied route's), to set the calculators' time on the same machine beside the program's. */
  /** Shows a program's toolpath on the 3D model, or nothing. */
  onToolpath?: ((overlay: ToolpathOverlay | null) => void) | undefined;
  /**
   * Generates the toolpaths from the part's own 3D model as soon as the section opens on a part that has none generated yet (once), and
   * plays the first generated setup on the model: nothing to press, nothing to upload.
   */
  autoGenerate?: boolean;
  /**
   * The part has no 3D model, only its 2D drawing: its toolpaths are planned from what the drawing states (an estimate, feature positions
   * assumed), and there is no model to show them on.
   */
  fromDrawing?: boolean;
  /** The times the part is clamped on its route's machines ("2 setups", "5 setups: 3 Axis Lathe 2 + 3 Axis Mill 3"), from its cost. */
  routeSetups?: string | null;
  /** The machines of the part's route, in the order it uses them: a lathe + mill route's off-axis programs are named as the mill's setups. */
  routeMachines?: readonly { label: string }[] | null;
  /**
   * The part's setup time a part as its cost holds it: the route's Part Setup line(s), loading the part, clamping and unclamping it in
   * each setup, turning it over and unloading it, from the reference's own times (cost-machining-engine.ts computePartSetupLine).
   * Null when the cost has no such line yet: the programs' time is then the only one shown.
   */
  partSetupS?: number | null;
  /**
   * The setups of the part's mill as its cost plans them from the machine's own axes, each with the generated programs run in it (the
   * cost summary's setupsByMachine[].plan). A generated program cuts the part from one side, a work plane; with the plan the programs
   * are listed by setup, a setup's work planes and their operations together. Null: no costed plan, the programs are listed as they are.
   */
  setupPlan?: CamSetupPlan | null;
}

const ACCEPT = ".nc,.tap,.txt,.mpf,.min,.eia,.ngc,.gcode,.cnc,.ptp,.iso,.h,.spf";
const SPEEDS = [1, 10, 60, 600] as const;
/** What `shown` holds while all the generated setups play together on the model, one after another. */
const ALL = "all-setups";
/** What `shown` holds while one setup of the machine's plan plays alone: its work planes, one after another. */
const setupKey = (index: number) => `setup:${index.toString()}`;
const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

/**
 * The part's NC programs (a Mastercam post, or any Fanuc-style G-code), each timed as the machine that cuts it runs it: the CAM way of
 * finding its cycle time, beside the calculators' time on the same machine. A program's toolpath can be shown on the 3D model and played
 * back in machine time. Nothing here changes a cost.
 */
export function NcProgramsSection({ itemId, onToolpath, autoGenerate = false, fromDrawing = false, routeSetups = null, routeMachines = null, partSetupS = null, setupPlan = null }: Props) {
  const source = fromDrawing ? "2D drawing" : "3D model";
  const programs = useNcPrograms(itemId);
  const add = useAddNcProgram(itemId);
  const generate = useGenerateNcPrograms(itemId);
  const remove = useRemoveNcProgram(itemId);
  const fromModel = generatedTotal(programs.data ?? []);
  // All the generated setups as one job: their values summed, their operations and tools one list, and (cut from the model, on a mill)
  // their toolpaths played one after another on the part.
  const all = useMemo(() => allSetups(programs.data ?? [], routeMachines), [programs.data, routeMachines]);
  const playAll = !!all && all.setups.length >= 2 && all.setups.every((e) => e.program.kind === "mill" && e.program.result.generated?.source !== "drawing");
  // The programs by the setups of the machine's plan: a setup holds the work planes its machine reaches in one clamping.
  const groups = useMemo(() => setupGroups(programs.data ?? [], setupPlan, routeMachines), [programs.data, setupPlan, routeMachines]);
  // What one generated program is: a work plane on a mill (a setup holds one or more of them), a setup on a lathe (each is a chucking).
  const unit: "work plane" | "setup" = groups || (!!all && all.setups.every((e) => e.program.kind === "mill")) ? "work plane" : "setup";
  const picker = useRef<HTMLInputElement>(null);
  const [shown, setShown] = useState<string | null>(null);
  // One setup played alone: its work planes one after another, read and joined as all of them are.
  const shownGroup = groups?.find((g) => setupKey(g.index) === shown) ?? null;
  const together = shown === ALL || !!shownGroup;
  const one = useNcToolpath(itemId, together ? null : shown);
  const paths = useNcToolpaths(itemId, together && all ? all.setups.map((e) => e.program.id) : []);
  const joined = useMemo(() => {
    if (!all || !paths.data) return null;
    const read = new Map(all.setups.map((e, i) => [e.program.id, paths.data?.[i]]));
    const job = shownGroup?.job ?? all;
    return joinToolpaths(job.setups.flatMap((e) => { const tp = read.get(e.program.id); return tp ? [{ toolpath: tp, ops: e.ops }] : []; }), job.result.operations);
  }, [all, paths.data, shownGroup]);
  const toolpath: { data: Toolpath | null | undefined; isLoading: boolean; error: unknown } = together
    ? { data: joined, isLoading: paths.isLoading || (paths.isFetching && !joined), error: paths.isFetching ? null : paths.error }
    : one;

  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(60);
  const [shift, setShift] = useState<[number, number, number]>([0, 0, 0]);
  // The operation picked in a table: lit on the model, the tool put where it starts.
  const [focus, setFocus] = useState<number | null>(null);
  const total = toolpath.data?.totalS ?? 0;

  // Playback: machine time runs at `speed` times real time, and stops at the end. The time is kept in a ref too, so a frame reads the
  // time the last frame set, not the one this effect started with.
  const tRef = useRef(t);
  // The clock the 3D view reads every frame: playing moves it directly, so only this section re-renders, and only a few times a second.
  const clock = useRef({ t: 0 }).current;
  useEffect(() => { tRef.current = t; clock.t = t; }, [t, clock]);
  useEffect(() => {
    if (!playing || total <= 0) return;
    let frame = 0;
    let last = performance.now();
    let shownAt = 0;
    const tick = (now: number) => {
      const next = Math.min(tRef.current + ((now - last) / 1000) * speed, total);
      last = now;
      tRef.current = next;
      clock.t = next;
      // The slider and the time label follow ten times a second; the 3D view follows every frame through the clock.
      if (now - shownAt >= 100 || next >= total) { shownAt = now; setT(next); }
      if (next >= total) { setPlaying(false); return; }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); };
  }, [playing, speed, total, clock]);

  // The viewer draws what is shown here, and nothing once it is hidden or this section goes.
  useEffect(() => {
    onToolpath?.(toolpath.data && shown ? { toolpath: toolpath.data, clock, shift, focus } : null);
  }, [onToolpath, toolpath.data, shown, shift, clock, focus]);

  // A picked operation: once its program's path is read, the tool goes to where the operation starts.
  useEffect(() => {
    if (focus == null || !toolpath.data) return;
    const start = operationStart(toolpath.data, focus);
    if (start != null) setT(start);
  }, [focus, toolpath.data]);
  useEffect(() => () => onToolpath?.(null), [onToolpath]);

  const upload = (file: File | undefined) => {
    if (!file) return;
    add.mutate(file, {
      onSuccess: (p) => { toast.success(`${p.fileName}: ${formatSeconds(p.result.totalS)} on ${p.machine.name}`); },
      onError: (e) => { toast.error(message(e, "The NC program could not be timed.")); },
    });
  };

  const generateFromModel = () => {
    generate.mutate(undefined, {
      onSuccess: (list) => {
        // The first setup is shown on the model straight away: the simulation is what a person generates to see.
        if (list[0]) show(list[0].id);
        const total = list.reduce((sum, p) => sum + p.result.totalS, 0);
        const what = list[0]?.kind === "mill" ? "work plane" : "setup";
        toast.success(`${list.length.toString()} ${what}${list.length === 1 ? "" : "s"} ${fromDrawing ? "planned from the 2D drawing" : "generated from the 3D model"}: ${formatSeconds(total)} on ${list[0]?.machine.name ?? "the machine"}`);
      },
      onError: (e) => { toast.error(message(e, `Toolpaths could not be generated from the ${source}.`)); },
    });
  };

  const shownProgram = (programs.data ?? []).find((p) => p.id === shown);

  // `play`: it starts playing as soon as its toolpath is read (the playback runs only once there is a path to run on).
  const show = (id: string | null, play = false) => {
    setShown(id);
    setT(0);
    setPlaying(play && id != null);
    setFocus(null);
  };

  // A row of a program's operations table: that program is shown on the model with the operation lit; picked again, it is let go.
  const pick = (id: string, op: number) => {
    setPlaying(false);
    if (shown !== id) { setShown(id); setFocus(op); return; }
    setFocus(focus === op ? null : op);
  };

  // Opened on a part with nothing generated: generate from its own model, once. Opened with generated setups: play the first on the
  // model, once (a person who hides it keeps it hidden).
  const autoGenerated = useRef(false);
  const autoShown = useRef(false);
  const list = programs.data;
  useEffect(() => {
    if (!autoGenerate || !list || autoGenerated.current || generate.isPending) return;
    // A part whose generated programs are all of a superseded planner (isCurrentGenerated) is generated again, once.
    if (list.some(isCurrentGenerated)) return;
    autoGenerated.current = true;
    generateFromModel();
  });
  useEffect(() => {
    if (!autoGenerate || !list || autoShown.current || shown) return;
    const first = list.find((p) => p.result.generated?.setupIndex === 1) ?? list.find((p) => p.result.generated);
    if (!first) return;
    autoShown.current = true;
    // Several setups cut from the model play together, the whole part's CAM; one alone plays by itself.
    show(playAll ? ALL : first.id);
  });

  // What is shown on the model is played where it was asked for, under the button that plays it: all the setups inside the "All setups
  // together" card, one setup inside its card, one program inside its own card; anything else above the programs' cards.
  const allCard = !!fromModel && !!all && all.setups.length >= 2;
  const playbackInAll = allCard && shown === ALL;
  const playbackInSetup = !!shownGroup;
  const playbackInCard = !!shown && shown !== ALL && (programs.data ?? []).some((p) => p.id === shown);
  // What is played, in words: every setup of the part, one setup's work planes, or one program.
  const playing_ = shown === ALL && all
    ? (groups
      ? `all ${groups.length.toString()} setup${groups.length === 1 ? "" : "s"} (${all.setups.length.toString()} work planes), one after another`
      : `all ${all.setups.length.toString()} ${unit}s, one after another`)
    : shownGroup
      ? `setup ${shownGroup.index.toString()}: its ${shownGroup.job.setups.length.toString()} work plane${shownGroup.job.setups.length === 1 ? "" : "s"}, one after another`
      : shownProgram ? (shownProgram.result.generated ? programOnRoute(shownProgram.result.generated.setup, routeMachines).title : shownProgram.fileName) : "the program";
  const playback: ReactNode = shown && (
    <section aria-label="Toolpath playback" className={playbackInAll || playbackInSetup || playbackInCard ? "mt-2 space-y-1.5 rounded-md border border-primary/30 bg-background/70 px-2.5 py-2" : "space-y-1.5 rounded-md border border-border bg-muted/20 px-2.5 py-2"}>
      <p className="font-medium">{fromDrawing ? "Playback" : "On the model"}: {playing_}</p>
      {toolpath.isLoading && <p className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> {together ? "Reading the toolpaths…" : "Reading the toolpath…"}</p>}
      {toolpath.error != null && (
        <p className="flex flex-wrap items-center gap-2 text-destructive">
          {message(toolpath.error, together ? "The toolpaths could not be read." : "The toolpath could not be read.")}
          {together && (
            <Button type="button" variant="outline" size="sm" className="h-6 px-2 text-[11px]" onClick={() => { void paths.refetch(); }}>Read again</Button>
          )}
        </p>
      )}
      {together && paths.data && !joined && <p className="text-muted-foreground">These toolpaths are not drawn on the model, so they cannot be played together: pick one to play it alone.</p>}
      {toolpath.data && (
        <>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" className="h-6 w-6 p-0" aria-label={playing ? "Pause" : "Play"}
              onClick={() => { if (t >= total) setT(0); setPlaying(!playing); }}>
              {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            </Button>
            <input type="range" min={0} max={total} step={Math.max(total / 1000, 0.01)} value={t} aria-label="Machine time shown"
              className="min-w-0 flex-1" onChange={(e) => { setPlaying(false); setT(Number(e.target.value)); }} />
            <span className="shrink-0 tabular-nums">{formatSeconds(t)} / {formatSeconds(total)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <label className="flex items-center gap-1">Speed
              <select className="rounded border border-border bg-background px-1 py-0.5" value={speed} onChange={(e) => { setSpeed(Number(e.target.value) as (typeof SPEEDS)[number]); }}>
                {SPEEDS.map((s) => <option key={s} value={s}>×{s}</option>)}
              </select>
            </label>
            <span className="text-muted-foreground">Program origin shift (mm)</span>
            {(["X", "Y", "Z"] as const).map((axis, i) => (
              <label key={axis} className="flex items-center gap-1">{axis}
                <input type="number" step="any" className="w-16 rounded border border-border bg-background px-1 py-0.5 tabular-nums" value={shift[i]}
                  onChange={(e) => { const next: [number, number, number] = [...shift]; next[i] = Number(e.target.value) || 0; setShift(next); }} />
              </label>
            ))}
          </div>
          <PointReadoutRow toolpath={toolpath.data} t={t} tools={(shown === ALL ? all?.result.generated?.tools : shownGroup ? shownGroup.job.result.generated?.tools : shownProgram?.result.generated?.tools) ?? []} />
          <p className="leading-snug text-muted-foreground">
            {shownProgram?.result.generated?.source === "drawing"
              ? "Planned from the drawing: the part has no 3D model to draw it on, and its features' positions are assumed, so only the time and the moves are shown."
              : toolpath.data.frame === "model"
              ? "Generated from the model: drawn where it cuts the part, its setup already applied."
              : "Drawn in the program's own coordinates, placed on the model's origin; set the shift when the program's origin (G54) is elsewhere."} The cuts still to come are grey and take their operation's colour as the tool cuts them; rapids are dashed grey.{toolpath.data.thinned ? ` Thinned to ${toolpath.data.points.toLocaleString()} points for the viewer.` : ""}
            {toolpath.data.frame === "lathe_xz_radius" ? " A lathe program: X is a radius, drawn in the XZ plane." : ""}
            {!together ? "" : unit === "work plane"
              ? " The work planes play one after another, each from its own side: the machine's time only. The table's turn between work planes and the part setup between setups are not in it."
              : " The setups play one after another, each from its own side: the machine's time only, the part setup between them is not played."}
          </p>
        </>
      )}
    </section>
  );

  // One program's card; `plane`: its place among the work planes of its setup, when the programs are listed by setup.
  const card = (p: NcProgram, plane: { n: number; of: number } | null) => (
    <ProgramCard
      key={p.id} program={p} plane={plane} shown={shown === p.id} routeMachines={routeMachines}
      focus={shown === p.id ? focus : null} onPick={(op) => { pick(p.id, op); }}
      onShow={() => { show(shown === p.id ? null : p.id, true); }}
      playback={shown === p.id ? playback : null}
      onRemove={() => {
        if (shown === p.id) show(null);
        remove.mutate(p.id, { onError: (e) => { toast.error(message(e, "The NC program could not be removed.")); } });
      }}
      removing={remove.isPending && remove.variables === p.id}
    />
  );

  return (
    <div className="space-y-2 text-xs">
      <input ref={picker} type="file" accept={ACCEPT} className="hidden" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ""; }} />
      {/* Said only while there is something to say: a drawing's plan is an estimate, and a part with no programs yet has none to show. */}
      {(fromDrawing || !fromModel) && (
        <p className="leading-snug text-muted-foreground">
          {fromDrawing
            ? "This part has no 3D model: its toolpaths are planned from what its 2D drawing states (its size, holes and machined features), an estimate whose feature positions are assumed."
            : "The part's toolpaths are generated from its 3D model and timed as the machine runs them. That time sets its machining cost."}
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {/* A drawing-only part's toolpaths are planned by themselves when this opens, and are not asked for again: there is no "Generate
            again from 2D drawing". While none is kept (the planning runs, or it failed) the button is here, which is also the way to retry. */}
        {!(fromDrawing && fromModel) && (
          <Button type="button" variant="outline" size="sm" className="h-7 gap-1.5 px-2 text-xs" disabled={generate.isPending} onClick={generateFromModel}>
            {generate.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Wand2 className="h-3 w-3" />}
            {generate.isPending ? "Planning the setups…" : fromModel ? "Generate again from 3D model" : `Generate from ${source}`}
          </Button>
        )}
        <Button type="button" variant="outline" size="sm" className="h-7 gap-1.5 px-2 text-xs" disabled={add.isPending} onClick={() => picker.current?.click()}>
          {add.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Upload className="h-3 w-3" />}
          {add.isPending ? "Timing the program…" : "Upload NC program"}
        </Button>
      </div>
      {allCard ? (
        <AllSetupsCard
          all={all} groups={groups} unit={unit} plan={groups ? setupPlan : null}
          fromDrawing={fromModel.fromDrawing} routeSetups={routeSetups} unreachedPct={fromModel.unreachedPct}
          canPlay={playAll} shown={shown === ALL} focus={shown === ALL ? focus : null} partSetupS={partSetupS}
          onShow={() => { show(shown === ALL ? null : ALL, true); }} onPick={(op) => { if (playAll) pick(ALL, op); }}
          onShowSetup={(id) => { show(shown === id ? null : id); }} shownSetup={shown}
          playback={playbackInAll ? playback : null}
        />
      ) : fromModel && (
        <p className="leading-snug">
          <span className="font-medium">{fromModel.fromDrawing ? "Estimated from the 2D drawing" : "Generated from the 3D model"}: </span>
          {fromModel.setups.toString()} program{fromModel.setups === 1 ? "" : "s"}, <span className="font-semibold tabular-nums">{formatSeconds(fromModel.totalS)}</span> on the machine
          {routeSetups ? <span data-testid="cam-route-setups"> · {routeSetups}</span> : null}
          {fromModel.unreachedPct >= 2 ? (
            <span className="text-amber-600 dark:text-amber-400">; about {fromModel.unreachedPct.toString()}% of the material to remove is not reached by these 3-axis setups</span>
          ) : null}.
        </p>
      )}

      {generate.error && <p className="text-destructive">{message(generate.error, `Toolpaths could not be generated from the ${source}.`)}</p>}
      {programs.isLoading && <p className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> Reading the part&apos;s programs…</p>}
      {programs.error && <p className="text-destructive">{message(programs.error, "The part's NC programs could not be read.")}</p>}

      {!playbackInAll && !playbackInSetup && !playbackInCard && playback}

      {/* With the machine's plan: a card for each setup, its work planes' programs inside it. Without: the programs as they are. */}
      {groups ? (
        <>
          {groups.map((g) => {
            const key = setupKey(g.index);
            return (
              <SetupCard
                key={key} group={g} of={groups.length} shown={shown === key} canPlay={playAll}
                focus={shown === key ? focus : null} onPick={(op) => { if (playAll) pick(key, op); }}
                onShow={() => { show(shown === key ? null : key, true); }} playback={shown === key ? playback : null}
                holdsShown={g.job.setups.some((e) => e.program.id === shown)}
              >
                {g.job.setups.map((e, at) => card(e.program, { n: at + 1, of: g.job.setups.length }))}
              </SetupCard>
            );
          })}
          {(programs.data ?? []).filter((p) => !p.result.generated).map((p) => card(p, null))}
        </>
      ) : (programs.data ?? []).map((p) => card(p, p.result.generated && unit === "work plane" ? { n: p.result.generated.setupIndex, of: p.result.generated.setups } : null))}

    </div>
  );
}

/**
 * All the part's generated setups as one job, on top of the setups' own cards: the whole part's machine time, CAM-screen time and where
 * it goes, summed over every setup; the setups side by side; every operation in setup order; and every tool with what it cuts over the
 * whole part. "Play all on model" runs the setups one after another on the part.
 */
function AllSetupsCard({ all, groups, unit, plan, fromDrawing, routeSetups, unreachedPct, canPlay, shown, focus, onShow, onPick, onShowSetup, shownSetup, partSetupS, playback }: {
  all: { result: NcProgram["result"]; setups: SetupEntry[] }; fromDrawing: boolean; routeSetups: string | null; unreachedPct: number; partSetupS: number | null;
  /** The programs by the setups of the machine's plan, with the plan; null: no plan, the programs are listed as they are. */
  groups: SetupGroup[] | null; plan: CamSetupPlan | null;
  /** What one generated program is: a work plane on a mill, a setup on a lathe. */
  unit: "work plane" | "setup";
  canPlay: boolean; shown: boolean; focus: number | null; onShow: () => void; onPick: (op: number) => void;
  onShowSetup: (id: string) => void; shownSetup: string | null;
  /** The playback of what is shown on the model (all the setups, or one of them): its play button, time slider and point readout. */
  playback: ReactNode;
}) {
  const r = all.result;
  const over = machineOverCam(r);
  const [open, setOpen] = useState(false);
  const machines = [...new Set(all.setups.map((e) => e.program.machine.name))];
  const longest = Math.max(...all.setups.map((e) => e.program.result.totalS), 1);
  const longestSetup = Math.max(...(groups ?? []).map((g) => g.job.result.totalS), 1);
  const plural = (n: number, word: string) => `${n.toString()} ${word}${n === 1 ? "" : "s"}`;
  // The table's rows: each setup with its work planes under it, or the programs as they are.
  const rows: ({ setup: SetupGroup } | { entry: SetupEntry; n: number })[] = groups
    ? groups.flatMap((g) => [{ setup: g }, ...g.job.setups.map((entry, at) => ({ entry, n: at + 1 }))])
    : all.setups.map((entry, at) => ({ entry, n: at + 1 }));
  return (
    <section aria-label="All setups" className="rounded-md border border-primary/40 bg-primary/5 px-2.5 py-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium" data-testid="cam-all-setups-title">
            {groups ? `All ${plural(groups.length, "setup")} together` : `All ${plural(all.setups.length, unit)} together`}
          </p>
          <p className="leading-snug text-muted-foreground">
            {fromDrawing ? "Estimated from the 2D drawing" : "Generated from the 3D model"}: {all.setups.length.toString()} programs{unit === "work plane" ? ", one for each side the part is cut from (a work plane)," : ""} on {machines.join(", ")}
            {routeSetups && !groups ? <span data-testid="cam-route-setups"> · {routeSetups}</span> : null}
            {unreachedPct >= 2 ? (
              <span className="text-amber-600 dark:text-amber-400">; about {unreachedPct.toString()}% of the material to remove is not reached by these 3-axis setups</span>
            ) : null}.
          </p>
          {groups && plan && (
            <p className="mt-0.5 leading-snug" data-testid="cam-setup-plan">
              <span className="font-medium" data-testid="cam-route-setups">{plural(groups.length, "setup")}: </span>{plan.basis}.
              {plan.assumed ? <span className="text-amber-800 dark:text-amber-300"> Assumed: {plan.assumed}.</span> : null}
            </p>
          )}
        </div>
        {canPlay && (
          <Button type="button" variant="outline" size="sm" className="h-6 shrink-0 gap-1 px-2 text-[11px]" onClick={onShow}>
            {shown ? <EyeOff className="h-3 w-3" /> : <Play className="h-3 w-3" />}{shown ? "Hide" : "Play all on model"}
          </Button>
        )}
      </div>
      {/* Played here, under the button that plays it: not in a block of its own further down. */}
      {playback}
      <dl className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-0.5 tabular-nums">
        <dt className="text-muted-foreground">Machine time (CAM), all setups</dt>
        <dd className="text-right font-semibold" data-testid="cam-all-setups-total">{formatSeconds(r.totalS)}</dd>
        {partSetupS != null && partSetupS > 0 && (
          <>
            <dt className="text-muted-foreground" title="The route's Part Setup line as the cost holds it: loading the part, clamping and unclamping it in each setup, turning it over between setups and unloading it, from the reference's own times">
              Part setup: load, clamp each setup, turn over, unload
            </dt>
            <dd className="text-right" data-testid="cam-part-setup">{formatSeconds(partSetupS)}</dd>
            <dt className="font-medium">On the machine for one part</dt>
            <dd className="text-right font-semibold" data-testid="cam-part-total">{formatSeconds(r.totalS + partSetupS)}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Length / feed (CAM screen)</dt>
        <dd className="text-right">{formatSeconds(r.nominalS)}{over != null ? ` (${over >= 0 ? "+" : ""}${over.toString()}% on the machine)` : ""}</dd>
        <dt className="text-muted-foreground">Cutting · rapid · tool change</dt>
        <dd className="text-right">{formatSeconds(r.cuttingS)} · {formatSeconds(r.rapidS)} · {formatSeconds(r.toolChangeS)}</dd>
        <dt className="text-muted-foreground">Cut length · tool changes</dt>
        <dd className="text-right">{mm(r.cuttingMm)} · {r.counts.toolChanges.toString()}</dd>
        <dt className="text-muted-foreground">{groups ? "Setups · work planes · operations · tools" : unit === "work plane" ? "Work planes · operations · tools" : "Setups · operations · tools"}</dt>
        <dd className="text-right" data-testid="cam-counts">{groups ? `${groups.length.toString()} · ` : ""}{all.setups.length.toString()} · {r.operations.length.toString()} · {(r.generated?.tools.length ?? 0).toString()}</dd>
      </dl>
      {!r.complete && <p className="mt-1 leading-snug text-amber-600 dark:text-amber-400">Incomplete: a program has motion that is not timed (its card says which).</p>}
      <p className="mt-1 leading-snug text-muted-foreground">
        {partSetupS != null && partSetupS > 0
          ? "Part setup is the route's Part Setup line as costed, from the reference's load, clamping and turn-over times; the machine's set-up for the batch is costed apart, once a batch."
          : "The time to clamp the part between setups is not in these times: the part has no costed Part Setup line yet (it is costed when a route is applied)."}
      </p>
      <div className="mt-1.5 overflow-x-auto">
        <table className="w-full min-w-[34rem] border-collapse text-[11px] tabular-nums">
          <caption className="pb-1 text-left font-medium">{groups ? "Setups and their work planes" : unit === "work plane" ? "Work planes" : "Setups"} <span className="font-normal text-muted-foreground">· pick one to play it alone</span></caption>
          <thead>
            <tr className="border-b border-border text-left text-muted-foreground">
              <th className="py-0.5 pr-2 font-normal">#</th><th className="pr-2 font-normal">{groups ? "Setup · work plane" : unit === "work plane" ? "Work plane" : "Setup"}</th><th className="pr-2 text-right font-normal">Ops</th>
              <th className="pr-2 text-right font-normal">Cut length</th><th className="pr-2 text-right font-normal">Cutting</th>
              <th className="pr-2 text-right font-normal">Rapid</th><th className="pr-2 text-right font-normal">Tool change</th>
              <th className="pr-2 text-right font-normal">Total</th><th className="w-20 font-normal">Share</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              // A setup's row: its work planes' values together; picked, the whole setup plays. A work plane's row plays that plane.
              const ofSetup = "setup" in row ? row.setup : null;
              const id = ofSetup ? setupKey(ofSetup.index) : "entry" in row ? row.entry.program.id : "";
              const x = ofSetup ? ofSetup.job.result : "entry" in row ? row.entry.program.result : r;
              const name = ofSetup
                ? `Setup ${ofSetup.index.toString()} · ${plural(ofSetup.job.setups.length, "work plane")}${ofSetup.oblique ? " · on an angle fixture" : ""}`
                : "entry" in row ? (groups || unit === "work plane" ? workPlaneName(row.entry.title) : row.entry.title) : "";
              const share = ofSetup ? x.totalS / longestSetup : x.totalS / longest;
              return (
                <tr
                  key={id} aria-selected={shownSetup === id} tabIndex={0} title={ofSetup ? "Play this setup alone on the model" : `Play this ${unit} alone on the model`}
                  data-testid={ofSetup ? "cam-setup-row" : "cam-plane-row"}
                  className={`cursor-pointer border-b border-border/50 hover:bg-muted/50 ${shownSetup === id ? "bg-primary/10 font-medium" : ""} ${ofSetup ? "bg-muted/40 font-medium" : ""}`}
                  onClick={() => { onShowSetup(id); }}
                  onKeyDown={(k) => { if (k.key === "Enter" || k.key === " ") { k.preventDefault(); onShowSetup(id); } }}
                >
                  <td className="py-0.5 pr-2 text-muted-foreground">{ofSetup ? "" : "n" in row ? row.n : ""}</td>
                  <td className={`max-w-[14rem] truncate pr-2 ${groups && !ofSetup ? "pl-3" : ""}`} title={name}>{name}</td>
                  <td className="pr-2 text-right">{x.operations.length}</td>
                  <td className="pr-2 text-right">{mm(x.cuttingMm)}</td>
                  <td className="pr-2 text-right">{formatSeconds(x.cuttingS)}</td>
                  <td className="pr-2 text-right">{formatSeconds(x.rapidS)}</td>
                  <td className="pr-2 text-right">{formatSeconds(x.toolChangeS)}</td>
                  <td className="pr-2 text-right font-medium">{formatSeconds(x.totalS)}</td>
                  <td><span className="block h-1.5 rounded bg-muted"><span className={`block h-1.5 rounded ${ofSetup ? "bg-primary" : groups ? "bg-primary/50" : "bg-primary"}`} style={{ width: `${Math.max(2, share * 100).toString()}%` }} /></span></td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="font-medium">
              <td colSpan={2} className="pt-1">{groups || unit === "setup" ? "All setups" : "All work planes"}</td><td className="pt-1 pr-2 text-right">{r.operations.length}</td>
              <td className="pt-1 pr-2 text-right">{mm(r.cuttingMm)}</td><td className="pt-1 pr-2 text-right">{formatSeconds(r.cuttingS)}</td>
              <td className="pt-1 pr-2 text-right">{formatSeconds(r.rapidS)}</td><td className="pt-1 pr-2 text-right">{formatSeconds(r.toolChangeS)}</td>
              <td className="pt-1 pr-2 text-right">{formatSeconds(r.totalS)}</td><td />
            </tr>
          </tfoot>
        </table>
      </div>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="mt-1 flex items-center gap-1 text-muted-foreground hover:text-foreground">
          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          {r.operations.length.toString()} operations and {(r.generated?.tools.length ?? 0).toString()} tools over all {groups || unit === "setup" ? "setups" : "work planes"}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <OperationTable result={r} focus={focus} onPick={onPick} totalLabel={groups || unit === "setup" ? "All setups total" : "All work planes total"} />
          <ToolSheet result={r} caption={groups || unit === "setup" ? "Tools (all setups)" : "Tools (all work planes)"} />
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}

/**
 * One setup of the machine's plan: the work planes its machine reaches in one clamping, as one job. Their machine time and where it goes
 * together, every operation of the setup in the order it runs, every tool it uses, and the work planes' own programs folded inside.
 * "Play setup on model" runs its work planes one after another on the part.
 */
function SetupCard({ group, of, shown, canPlay, focus, onPick, onShow, playback, holdsShown, children }: {
  group: SetupGroup; of: number; shown: boolean; canPlay: boolean; focus: number | null; onPick: (op: number) => void; onShow: () => void;
  /** This setup's playback while it is shown on the model: played here, under its own button. */
  playback: ReactNode;
  /** One of its work planes is the program shown on the model: its programs are then open, so what plays is in sight. */
  holdsShown: boolean;
  /** Its work planes' own program cards. */
  children: ReactNode;
}) {
  const r = group.job.result;
  const planes = group.job.setups;
  const [ops, setOps] = useState(false);
  const [open, setOpen] = useState(false);
  const names = planes.map((e) => workPlaneName(e.title));
  return (
    <section aria-label={`Setup ${group.index.toString()}`} data-testid="cam-setup-card" className="rounded-md border border-border px-2.5 py-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium" data-testid="cam-setup-title">
            Setup {group.index.toString()} of {of.toString()} · {planes.length.toString()} work plane{planes.length === 1 ? "" : "s"}{group.oblique ? " · on an angle fixture" : ""}
          </p>
          <p className="line-clamp-2 leading-snug text-muted-foreground" title={names.join(" · ")}>One clamping of the part: {names.join(" · ")}</p>
        </div>
        {canPlay && (
          <Button type="button" variant="outline" size="sm" className="h-6 shrink-0 gap-1 px-2 text-[11px]" onClick={onShow}>
            {shown ? <EyeOff className="h-3 w-3" /> : <Play className="h-3 w-3" />}{shown ? "Hide" : "Play setup on model"}
          </Button>
        )}
      </div>
      {playback}
      <dl className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-0.5 tabular-nums">
        <dt className="text-muted-foreground">Machine time (CAM), this setup</dt><dd className="text-right font-semibold" data-testid="cam-setup-total">{formatSeconds(r.totalS)}</dd>
        <dt className="text-muted-foreground">Cutting · rapid · tool change</dt>
        <dd className="text-right">{formatSeconds(r.cuttingS)} · {formatSeconds(r.rapidS)} · {formatSeconds(r.toolChangeS)}</dd>
        <dt className="text-muted-foreground">Cut length · tool changes</dt>
        <dd className="text-right">{mm(r.cuttingMm)} · {r.counts.toolChanges.toString()}</dd>
        <dt className="text-muted-foreground">Work planes · operations · tools</dt>
        <dd className="text-right">{planes.length.toString()} · {r.operations.length.toString()} · {(r.generated?.tools.length ?? 0).toString()}</dd>
      </dl>
      <Collapsible open={ops} onOpenChange={setOps}>
        <CollapsibleTrigger className="mt-1 flex min-h-6 items-center gap-1 text-muted-foreground hover:text-foreground">
          {ops ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          {r.operations.length.toString()} operations and {(r.generated?.tools.length ?? 0).toString()} tools in this setup
        </CollapsibleTrigger>
        <CollapsibleContent>
          <OperationTable result={r} focus={focus} onPick={onPick} totalLabel={`Setup ${group.index.toString()} total`} />
          <ToolSheet result={r} caption={`Tools (setup ${group.index.toString()})`} />
        </CollapsibleContent>
      </Collapsible>
      <Collapsible open={open || holdsShown} onOpenChange={setOpen}>
        <CollapsibleTrigger className="flex min-h-6 items-center gap-1 text-muted-foreground hover:text-foreground">
          {open || holdsShown ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          Its {planes.length.toString()} work plane{planes.length === 1 ? "" : "s"}, each with its own program
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-1.5 space-y-2">{children}</CollapsibleContent>
      </Collapsible>
    </section>
  );
}

function ProgramCard({ program: p, plane, shown, focus, onPick, onShow, onRemove, removing, routeMachines, playback }: {
  program: NcProgram; shown: boolean; focus: number | null; onPick: (op: number) => void; routeMachines: readonly { label: string }[] | null;
  /** Its place among the work planes of its setup, when the programs are listed by setup: it is then named as that work plane. */
  plane: { n: number; of: number } | null;
  onShow: () => void; onRemove: () => void; removing: boolean;
  /** This program's playback (play button, time slider, point readout) while it is shown on the model: played here, under its own button. */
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
            {plane && onRoute ? `Work plane ${plane.n.toString()} of ${plane.of.toString()} · ${workPlaneName(onRoute.title)}` : onRoute ? onRoute.title : p.fileName}
          </p>
          <p className="text-muted-foreground">
            {r.generated ? `${r.generated.source === "drawing" ? "Estimated from the 2D drawing" : "From the 3D model"}, program ${r.generated.setupIndex.toString()} of ${r.generated.setups.toString()} · ` : ""}
            {onRoute?.madeOn ? `made on the route's ${onRoute.madeOn}; timed here on ${p.machine.name}` : `${p.machine.name}${p.kind === "lathe" ? " (read as a lathe program)" : ""}`}
          </p>
        </div>
        <div className="flex shrink-0 gap-1">
          <Button type="button" variant="outline" size="sm" className="h-6 gap-1 px-2 text-[11px]" onClick={onShow}>
            {shown ? <EyeOff className="h-3 w-3" /> : <Play className="h-3 w-3" />}{shown ? "Hide" : "Play on model"}
          </Button>
          <Button type="button" variant="outline" size="sm" className="h-6 px-2" aria-label="Remove" disabled={removing} onClick={onRemove}>
            {removing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
          </Button>
        </div>
      </div>
      {/* Played here, under the button that plays it, as in the "All setups together" card. */}
      {playback}
      <dl className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-0.5 tabular-nums">
        <dt className="text-muted-foreground">Machine time (CAM)</dt><dd className="text-right font-semibold">{formatSeconds(r.totalS)}</dd>
        <dt className="text-muted-foreground">Length / feed (CAM screen)</dt>
        <dd className="text-right">{formatSeconds(r.nominalS)}{over != null ? ` (${over >= 0 ? "+" : ""}${over.toString()}% on the machine)` : ""}</dd>
        <dt className="text-muted-foreground">Cutting · rapid · tool change</dt>
        <dd className="text-right">{formatSeconds(r.cuttingS)} · {formatSeconds(r.rapidS)} · {formatSeconds(r.toolChangeS)}</dd>
      </dl>
      {!r.complete && (
        <p className="mt-1 leading-snug text-amber-600 dark:text-amber-400">
          Incomplete: {r.warnings.map((w) => `${w.text} (${w.count.toString()}×, from line ${w.firstLine?.toString() ?? "?"})`).join("; ")}.
        </p>
      )}
      {assumed.length > 0 && (
        <p className="mt-1 leading-snug text-muted-foreground" title={assumed.map((k) => p.machine.sources[k]?.source ?? k).join("\n")}>
          {assumed.length.toString()} machine values are defaults, not this machine&apos;s own (acceleration and cornering among them): hover to read them.
        </p>
      )}
      {r.generated && r.generated.warnings.length > 0 && (
        <ul className="mt-1 list-disc space-y-0.5 pl-4 leading-snug text-amber-600 dark:text-amber-400">
          {r.generated.warnings.map((w) => <li key={w}>{w}</li>)}
        </ul>
      )}
      {r.generated && (
        <p className="mt-1 leading-snug text-muted-foreground" title={r.generated.assumptions.join("\n")}>
          Cut as {r.generated.materialGroup.replace("_", " ")} with {r.generated.tools.length.toString()} tools; its cutting data are{" "}
          {r.generated.version === "cam-gen-1" ? "starting values" : "tool makers' published values"}, not this shop&apos;s: hover to read what
          was assumed.
        </p>
      )}
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="mt-1 flex items-center gap-1 text-muted-foreground hover:text-foreground">
          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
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

const mm = (v: number) => (v >= 1000 ? `${(Math.round(v / 10) / 100).toString()} m` : `${Math.round(v).toString()} mm`);

/**
 * The operations of a setup as a toolpath manager lists them: in program order, each with its tool, cutting length, the holes a drilling
 * operation makes, and where its time goes. A row picked lights that operation on the 3D model (picked again, it is let go).
 */
function OperationTable({ result: r, focus, onPick, totalLabel = "Setup total" }: { result: NcProgram["result"]; focus: number | null; onPick: (op: number) => void; totalLabel?: string }) {
  const longest = Math.max(...r.operations.map((o) => o.totalS), 1);
  // All the setups listed together: a row naming each setup before its operations.
  const opensSetup = (n: number) => { const o = r.operations[n]; return !!o?.setup && o.setup !== r.operations[n - 1]?.setup; };
  return (
    <div className="mt-1.5 overflow-x-auto">
      <table className="w-full min-w-[34rem] border-collapse text-[11px] tabular-nums">
        <caption className="pb-1 text-left font-medium">Operations <span className="font-normal text-muted-foreground">· pick one to see it on the model</span></caption>
        <thead>
          <tr className="border-b border-border text-left text-muted-foreground">
            <th className="py-0.5 pr-2 font-normal">#</th><th className="pr-2 font-normal">Operation</th><th className="pr-2 font-normal">Tool</th>
            <th className="pr-2 text-right font-normal" title="The feed the operation cuts most of its length at, as its program writes it: slower than the tool's base feed where the cutter reaches deep, faster on a semi-finish">Feed mm/min</th>
            <th className="pr-2 text-right font-normal" title="The spindle speed the operation cuts most of its length at: slower than the tool's base speed where the cutter reaches deep">rpm</th>
            <th className="pr-2 text-right font-normal">Cut length</th><th className="pr-2 text-right font-normal">Cutting</th>
            <th className="pr-2 text-right font-normal">Rapid</th><th className="pr-2 text-right font-normal">Tool change</th>
            <th className="pr-2 text-right font-normal">Total</th><th className="w-20 font-normal">Share</th>
          </tr>
        </thead>
        <tbody>
          {r.operations.map((o, n) => [
            opensSetup(n) ? (
              <tr key={`setup-${o.index.toString()}`} className="border-b border-border bg-muted/40">
                <td colSpan={11} className="py-0.5 font-medium">{o.setup}</td>
              </tr>
            ) : null,
            <tr
              key={o.index} aria-selected={focus === o.index} tabIndex={0} title="Show this operation on the 3D model"
              className={`cursor-pointer border-b border-border/50 hover:bg-muted/50 ${focus === o.index ? "bg-primary/10 font-medium" : ""}`}
              onClick={() => { onPick(o.index); }}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(o.index); } }}
            >
              <td className="py-0.5 pr-2 text-muted-foreground">{n + 1}</td>
              <td className="max-w-[16rem] pr-2">
                <span className="flex items-center gap-1.5">
                  <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: operationColour(o.index) }} />
                  <span className="truncate" title={operationName(o)}>{operationName(o)}</span>
                </span>
              </td>
              <td className="pr-2">{o.tool ? `T${o.tool}` : "—"}</td>
              <td className="pr-2 text-right">{o.feedMmMin != null ? Math.round(o.feedMmMin).toLocaleString() : "—"}</td>
              <td className="pr-2 text-right">{o.rpm != null ? Math.round(o.rpm).toLocaleString() : "—"}</td>
              <td className="pr-2 text-right">{mm(o.cuttingMm)}</td>
              <td className="pr-2 text-right">{formatSeconds(o.cuttingS)}</td>
              <td className="pr-2 text-right">{formatSeconds(o.rapidS)}</td>
              <td className="pr-2 text-right">{formatSeconds(o.toolChangeS)}</td>
              <td className="pr-2 text-right font-medium">{formatSeconds(o.totalS)}</td>
              <td>
                <span className="block h-1.5 rounded bg-muted"><span className="block h-1.5 rounded" style={{ width: `${Math.max(2, (o.totalS / longest) * 100).toString()}%`, backgroundColor: operationColour(o.index) }} /></span>
              </td>
            </tr>,
          ])}
        </tbody>
        <tfoot>
          <tr className="font-medium">
            <td colSpan={5} className="pt-1">{totalLabel}</td>
            <td className="pt-1 pr-2 text-right">{mm(r.cuttingMm)}</td><td className="pt-1 pr-2 text-right">{formatSeconds(r.cuttingS)}</td>
            <td className="pt-1 pr-2 text-right">{formatSeconds(r.rapidS)}</td><td className="pt-1 pr-2 text-right">{formatSeconds(r.toolChangeS)}</td>
            <td className="pt-1 pr-2 text-right">{formatSeconds(r.totalS)}</td><td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** The setup sheet's tool list: each tool with its cutter, speed and feed (a generated program has them), and the time it cuts. */
function ToolSheet({ result: r, caption = "Tools (setup sheet)" }: { result: NcProgram["result"]; caption?: string }) {
  const rows = toolSheet(r);
  if (rows.length === 0) return null;
  return (
    <div className="mt-2.5 overflow-x-auto">
      <table className="w-full min-w-[44rem] border-collapse text-[11px] tabular-nums">
        <caption className="pb-1 text-left font-medium">{caption}</caption>
        <thead>
          <tr className="border-b border-border text-left text-muted-foreground">
            <th className="py-0.5 pr-2 font-normal">Tool</th><th className="pr-2 font-normal">Cutter</th><th className="pr-2 text-right font-normal">Ø mm</th>
            <th className="pr-2 text-right font-normal">Teeth</th>
            <th className="pr-2 text-right font-normal" title="The tool's own cutting data. An operation where the cutter reaches deep turns slower: its own speed is in the operations table. A lathe tool at constant surface speed: from where its cut starts to where it ends">Base rpm</th>
            <th className="pr-2 text-right font-normal" title="The tool's own feed. An operation runs slower where the cutter reaches deep and faster on a semi-finish: its own feed is in the operations table">Base feed mm/min</th>
            <th className="pr-2 text-right font-normal" title="Cutting speed at the spindle speed used">vc m/min</th>
            <th className="pr-2 text-right font-normal" title="Feed a tooth (end and face mills), a revolution (drills), or the pitch (taps)">fz / f mm</th>
            <th className="pr-2 text-right font-normal" title="Roughing depth of cut × stepover; a lathe tool's depth of cut a side">ap × ae mm</th>
            <th className="pr-2 text-right font-normal">Ops</th>
            <th className="pr-2 text-right font-normal">Cutting</th><th className="text-right font-normal">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => (
            <tr key={t.tool} className="border-b border-border/50">
              <td className="py-0.5 pr-2 font-medium">{t.tool === "—" ? "—" : `T${t.tool}`}</td>
              <td className="max-w-[12rem] truncate pr-2" title={t.label ?? ""}>{t.label ?? "—"}</td>
              <td className="pr-2 text-right">{t.diameterMm ?? "—"}</td>
              <td className="pr-2 text-right">{t.teeth ?? "—"}</td>
              <td className="pr-2 text-right">{toolSpeedText(t).rpm}</td>
              <td className="pr-2 text-right">{toolSpeedText(t).feed}</td>
              <td className="pr-2 text-right">{t.vc != null ? Math.round(t.vc).toLocaleString() : "—"}</td>
              <td className="pr-2 text-right">{t.fz != null ? t.fz.toFixed(3) : "—"}</td>
              <td className="pr-2 text-right">{t.ap != null && t.ae != null ? `${t.ap.toFixed(1)} × ${t.ae.toFixed(1)}` : t.ap != null ? t.ap.toFixed(1) : t.ae != null ? `— × ${t.ae.toFixed(1)}` : "—"}</td>
              <td className="pr-2 text-right">{t.operations}</td>
              <td className="pr-2 text-right">{formatSeconds(t.cuttingS)}</td>
              <td className="text-right font-medium">{formatSeconds(t.totalS)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What the tool is doing at the machine time shown: position, move, operation, tool and its speed, as a backplot's point inspector gives. */
function PointReadoutRow({ toolpath, t, tools }: { toolpath: Toolpath; t: number; tools: readonly { number: number; rpm: number; label: string }[] }) {
  const r = pointReadout(toolpath, t);
  if (!r) return null;
  const tool = r.operation?.tool != null ? tools.find((x) => String(x.number) === r.operation?.tool) : undefined;
  const [x, y, z] = r.position;
  return (
    <dl aria-label="Point on the toolpath" className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 rounded border border-border/60 bg-background/60 px-2 py-1.5 tabular-nums">
      <dt className="text-muted-foreground">Point</dt>
      <dd>X {x.toFixed(2)} · Y {y.toFixed(2)} · Z {z.toFixed(2)} mm</dd>
      <dt className="text-muted-foreground">Move</dt>
      <dd>{r.kind === "cut" ? "Cutting" : "Rapid"} · {r.speedMmMin.toLocaleString()} mm/min{tool && r.kind === "cut" ? ` · ${Math.round(tool.rpm).toLocaleString()} rpm` : ""}</dd>
      <dt className="text-muted-foreground">Operation</dt>
      <dd className="truncate">{r.operation ? `${r.operation.setup ? `${r.operation.setup} · ` : ""}${r.operation.tool ? `T${r.operation.tool} ` : ""}${r.operation.label}` : "—"}{tool ? ` · ${tool.label}` : ""}</dd>
    </dl>
  );
}
