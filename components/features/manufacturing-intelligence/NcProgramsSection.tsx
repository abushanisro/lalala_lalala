"use client";

import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { PlaybackSpeedSelect, PlaybackTransport, useToolpathPlayback } from "@/components/features/manufacturing-intelligence/ToolpathPlayback";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChevronDown, ChevronRight, Download, EyeOff, Loader2, Play, Trash2, Upload, Wand2 } from "@/components/ui/icons";
import { ApiError } from "@/lib/api/client";
import { fetchSetupProgram, useAddNcProgram, useGenerateNcPrograms, useNcPrograms, useNcSetups, useNcSetupToolpaths, useNcToolpath, useNcToolpaths, useRemoveNcProgram } from "@/lib/api/hooks/useNcPrograms";
import {
  allSetups, assumedValues, type CamSetupPlan, cuttingBasisName, machineValueRows, formatSeconds, generatedTotal, hasModelMillPlan, isCurrentGenerated, joinToolpaths, machineOverCam, type NcProgram, operationColour, operationName, operationStart, pointReadout, programOnRoute, type SetupEntry, type SetupGroup, setupJobs, setupsFollow, type Toolpath, type ToolpathOverlay, toolSheet, toolSpeedText, workPlaneName,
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
   * The setups of the part's mill as its cost plans them from the machine's own axes (the cost summary's setupsByMachine[].plan): why
   * there are that many, and which stand on an angle fixture. The setups themselves, each the one program the machine runs in that
   * clamping, are read from the server (useNcSetups).
   */
  setupPlan?: CamSetupPlan | null;
}

const ACCEPT = ".nc,.tap,.txt,.mpf,.min,.eia,.ngc,.gcode,.cnc,.ptp,.iso,.h,.spf";
/** What `shown` holds while all the generated setups play together on the model, one after another. */
const ALL = "all-setups";
const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

/** Saves text as a file from the browser. */
function saveText(fileName: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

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
  // A wire EDM's programs are another machine's work, kept beside the part's milling or turning programs: listed apart, and never one
  // of the setups those are grouped and played in.
  const kept = useMemo(() => programs.data?.filter((p) => p.kind !== "wire"), [programs.data]);
  const wirePrograms = useMemo(() => (programs.data ?? []).filter((p) => p.kind === "wire"), [programs.data]);
  // The part's setups on its machine: each the one program the machine runs in that clamping, all the operations of its sides together.
  // They follow the kept programs and the route's machine: another plan or another machine is read anew.
  const follows = setupsFollow(kept, routeMachines, setupPlan);
  const machineSetups = useNcSetups(itemId, follows, hasModelMillPlan(kept));
  const setups = machineSetups.data?.setups;
  const bySetup = !!setups && setups.length > 0;
  // What is listed: the machine's setups; without them (a lathe's programs, the shop's own, a part with no mill yet) the programs as they are.
  const listed: readonly NcProgram[] = useMemo(() => (bySetup ? setups : kept ?? []), [bySetup, setups, kept]);
  const fromModel = generatedTotal(listed);
  // All the setups as one job: their values summed, their operations and tools one list, and (cut from the model, on a mill) their
  // toolpaths played one after another on the part.
  const all = useMemo(() => allSetups(listed, routeMachines), [listed, routeMachines]);
  const playAll = !!all && all.setups.length >= 2 && all.setups.every((e) => e.program.kind === "mill" && e.program.result.generated?.source !== "drawing");
  const groups = useMemo(() => (bySetup ? setupJobs(setups, setupPlan) : null), [bySetup, setups, setupPlan]);
  // What one kept program is where the machine's setups are not known: a work plane on a mill, a setup on a lathe (each is a chucking).
  const unit: "work plane" | "setup" = !groups && !!all && all.setups.every((e) => e.program.kind === "mill") ? "work plane" : "setup";
  const picker = useRef<HTMLInputElement>(null);
  const [shown, setShown] = useState<string | null>(null);
  // One setup played alone.
  const shownGroup = groups?.find((g) => g.id === shown) ?? null;
  const together = shown === ALL || !!shownGroup;
  const one = useNcToolpath(itemId, together ? null : shown);
  // Played together: the setups' own toolpaths (one engine call for the machine's setups), else the kept programs'.
  const setupPaths = useNcSetupToolpaths(itemId, together && bySetup ? setups.map((x) => x.id) : [], follows);
  const programPaths = useNcToolpaths(itemId, together && !bySetup && all ? all.setups.map((e) => e.program.id) : []);
  const paths = bySetup ? setupPaths : programPaths;
  const joined = useMemo(() => {
    if (!all || !paths.data) return null;
    const read = new Map(all.setups.map((e, i) => [e.program.id, paths.data?.[i]]));
    const job = shownGroup?.job ?? all;
    return joinToolpaths(job.setups.flatMap((e) => { const tp = read.get(e.program.id); return tp ? [{ toolpath: tp, ops: e.ops }] : []; }), job.result.operations);
  }, [all, paths.data, shownGroup]);
  const toolpath: { data: Toolpath | null | undefined; isLoading: boolean; error: unknown } = together
    ? { data: joined, isLoading: paths.isLoading || (paths.isFetching && !joined), error: paths.isFetching ? null : paths.error }
    : one;

  const [shift, setShift] = useState<[number, number, number]>([0, 0, 0]);
  // The operation picked in a table: lit on the model, the tool put where it starts.
  const [focus, setFocus] = useState<number | null>(null);
  const total = toolpath.data?.totalS ?? 0;
  // Playback: machine time runs at the chosen speed and stops at the end (ToolpathPlayback.tsx, shared with a cost line's own run).
  const playback_ = useToolpathPlayback(total);
  const { t, setT, setPlaying, clock } = playback_;

  // The viewer draws what is shown here, and nothing once it is hidden or this section goes.
  useEffect(() => {
    onToolpath?.(toolpath.data && shown ? { toolpath: toolpath.data, clock, shift, focus } : null);
  }, [onToolpath, toolpath.data, shown, shift, clock, focus]);

  // A picked operation: once its program's path is read, the tool goes to where the operation starts.
  useEffect(() => {
    if (focus == null || !toolpath.data) return;
    const start = operationStart(toolpath.data, focus);
    if (start != null) setT(start);
  }, [focus, toolpath.data, setT]);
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
        // What was generated is shown on the model: the simulation is what a person generates to see. A milled part's sides are run in
        // the machine's setups, which are read next: the first of them is shown once they are (the effect below).
        const sides = list[0]?.kind === "mill" && !fromDrawing;
        if (sides) { show(null); showFirst.current = true; } else if (list[0]) show(list[0].id);
        const total = list.reduce((sum, p) => sum + p.result.totalS, 0);
        toast.success(sides
          ? `Toolpaths generated from the 3D model for ${list[0]?.machine.name ?? "the machine"}`
          : `${list.length.toString()} setup${list.length === 1 ? "" : "s"} ${fromDrawing ? "planned from the 2D drawing" : "generated from the 3D model"}: ${formatSeconds(total)} on ${list[0]?.machine.name ?? "the machine"}`);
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
  // Set when a milled part has just been generated: its first setup is shown once the machine's setups are read.
  const showFirst = useRef(false);
  const list = kept;
  useEffect(() => {
    if (!autoGenerate || !list || autoGenerated.current || generate.isPending) return;
    // A part whose generated programs are all of a superseded planner (isCurrentGenerated) is generated again, once.
    if (list.some(isCurrentGenerated)) return;
    autoGenerated.current = true;
    generateFromModel();
  });
  useEffect(() => {
    // Not before the machine's setups are read: what is shown is then a setup, not one of the sides it is written from.
    if (!list || shown || machineSetups.isLoading) return;
    if (!showFirst.current && (!autoGenerate || autoShown.current)) return;
    const first = listed.find((p) => p.result.generated?.setupIndex === 1) ?? listed.find((p) => p.result.generated);
    if (!first) return;
    autoShown.current = true;
    showFirst.current = false;
    // Several setups cut from the model play together, the whole part's CAM; one alone plays by itself.
    show(playAll ? ALL : first.id);
  });

  const [writing, setWriting] = useState<number | null>(null);
  const downloadSetup = (number: number) => {
    setWriting(number);
    fetchSetupProgram(itemId, number)
      .then(({ fileName, gcode }) => { saveText(fileName, gcode); })
      .catch((e: unknown) => { toast.error(message(e, "The setup's program could not be written.")); })
      .finally(() => { setWriting(null); });
  };

  // What is shown on the model is played where it was asked for, under the button that plays it: all the setups inside the "All setups
  // together" card, one setup inside its card, one program inside its own card; anything else above the programs' cards.
  const allCard = !!fromModel && !!all && all.setups.length >= 2;
  const playbackInAll = allCard && shown === ALL;
  const playbackInSetup = !!shownGroup;
  const playbackInCard = !!shown && shown !== ALL && (programs.data ?? []).some((p) => p.id === shown);
  // What is played, in words: every setup of the part, one setup's work planes, or one program.
  const playing_ = shown === ALL && all
    ? `all ${all.setups.length.toString()} ${unit}s, one after another`
    : shownGroup
      ? `setup ${shownGroup.index.toString()}`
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
          <PlaybackTransport playback={playback_} total={total} />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <PlaybackSpeedSelect playback={playback_} />
            <span className="text-muted-foreground">Program origin shift (mm)</span>
            {(["X", "Y", "Z"] as const).map((axis, i) => (
              <label key={axis} className="flex items-center gap-1">{axis}
                <input type="number" step="any" className="w-16 rounded border border-border bg-background px-1 py-0.5 tabular-nums" value={shift[i]}
                  onChange={(e) => { const next: [number, number, number] = [...shift]; next[i] = Number(e.target.value) || 0; setShift(next); }} />
              </label>
            ))}
          </div>
          <PointReadoutRow toolpath={toolpath.data} t={t} tools={(shown === ALL ? all?.result.generated?.tools : shownGroup ? shownGroup.job.result.generated?.tools : shownProgram?.result.generated?.tools) ?? []} />
          {/* A machine's setups play on the part as they are run: nothing to explain or to set. A program in its own coordinates, a
              lathe's and a drawing's estimate say how they are drawn. */}
          {!(groups && together) && <p className="leading-snug text-muted-foreground">
            {shownProgram?.result.generated?.source === "drawing"
              ? "Planned from the drawing: the part has no 3D model to draw it on, and its features' positions are assumed, so only the time and the moves are shown."
              : toolpath.data.frame === "model"
              ? "Generated from the model: drawn where it cuts the part, its setup already applied."
              : "Drawn in the program's own coordinates, placed on the model's origin; set the shift when the program's origin (G54) is elsewhere."} The cuts still to come are grey and take their operation's colour as the tool cuts them; rapids are dashed grey.{toolpath.data.thinned ? ` Thinned to ${toolpath.data.points.toLocaleString()} points for the viewer.` : ""}
            {toolpath.data.frame === "lathe_xz_radius" ? " A lathe program: X is a radius, drawn in the XZ plane." : ""}
            {!together ? "" : unit === "work plane"
              ? " The work planes play one after another, each from its own side: the machine's time only. The table's turn between work planes and the part setup between setups are not in it."
              : " The setups play one after another, each from its own side: the machine's time only, the part setup between them is not played."}
          </p>}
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
          machine={machineSetups.data?.machine?.name ?? null}
          playback={playbackInAll ? playback : null}
        />
      ) : fromModel && !groups && (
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
      {(programs.isLoading || machineSetups.isLoading) && <p className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> {programs.isLoading ? "Reading the part's programs…" : "Reading the part's setups…"}</p>}
      {programs.error && <p className="text-destructive">{message(programs.error, "The part's NC programs could not be read.")}</p>}

      {!playbackInAll && !playbackInSetup && !playbackInCard && playback}

      {/* The machine's setups: a card for each, its operations inside. Without them: the programs as they are (not while the setups are read). */}
      {groups ? (
        <>
          {groups.map((g) => (
            <SetupCard
              key={g.id} group={g} of={groups.length} shown={shown === g.id}
              focus={shown === g.id ? focus : null} onPick={(op) => { pick(g.id, op); }}
              onShow={() => { show(shown === g.id ? null : g.id, true); }} playback={shown === g.id ? playback : null}
              onDownload={() => { downloadSetup(g.index); }} writing={writing === g.index} alone={groups.length === 1}
            />
          ))}
          {(kept ?? []).filter((p) => !p.result.generated).map((p) => card(p, null))}
        </>
      ) : machineSetups.isLoading ? null : (kept ?? []).map((p) => card(p, p.result.generated && unit === "work plane" ? { n: p.result.generated.setupIndex, of: p.result.generated.setups } : null))}
      {wirePrograms.length > 0 && (
        <section aria-label="Wire EDM programs" className="space-y-2">
          <h4 className="pt-1 text-[11px] font-medium text-muted-foreground">Wire EDM</h4>
          {wirePrograms.map((p) => card(p, null))}
        </section>
      )}

    </div>
  );
}

/**
 * All the part's generated setups as one job, on top of the setups' own cards: the whole part's machine time, CAM-screen time and where
 * it goes, summed over every setup; the setups side by side; every operation in setup order; and every tool with what it cuts over the
 * whole part. "Play all on model" runs the setups one after another on the part.
 */
function AllSetupsCard({ all, groups, unit, plan, machine, fromDrawing, routeSetups, unreachedPct, canPlay, shown, focus, onShow, onPick, onShowSetup, shownSetup, partSetupS, playback }: {
  all: { result: NcProgram["result"]; setups: SetupEntry[] }; fromDrawing: boolean; routeSetups: string | null; unreachedPct: number; partSetupS: number | null;
  /** The machine's setups, with the cost's plan of them (why there are that many); null: the programs are listed as they are. */
  groups: SetupGroup[] | null; plan: CamSetupPlan | null;
  /** The machine the setups are on. */
  machine: string | null;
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
  // The table's rows: the machine's setups, or the programs as they are.
  const rows: ({ setup: SetupGroup } | { entry: SetupEntry; n: number })[] = groups
    ? groups.map((g) => ({ setup: g }))
    : all.setups.map((entry, at) => ({ entry, n: at + 1 }));
  // The table's turns between a setup's sides: timed where the setups are the machine's own programs.
  const turns = r.indexS !== undefined;
  const travel = r.retractS !== undefined;
  const why = plan ? `${plan.basis}${plan.assumed ? `. Assumed: ${plan.assumed}` : ""}` : undefined;
  return (
    <section aria-label="All setups" className="rounded-md border border-primary/40 bg-primary/5 px-2.5 py-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium" data-testid="cam-all-setups-title" title={groups ? why : undefined}>
            {groups ? <>All <span data-testid="cam-route-setups">{plural(groups.length, "setup")}</span> together</> : `All ${plural(all.setups.length, unit)} together`}
          </p>
          {groups ? (
            <p className="leading-snug text-muted-foreground">
              {machine ?? machines.join(", ")}
              {unreachedPct >= 2 ? (
                <span className="text-amber-800 dark:text-amber-300"> · about {unreachedPct.toString()}% of the material to remove is not reached</span>
              ) : null}
            </p>
          ) : (
            <p className="leading-snug text-muted-foreground">
              {fromDrawing ? "Estimated from the 2D drawing" : "Generated from the 3D model"}: {all.setups.length.toString()} programs{unit === "work plane" ? ", one for each side the part is cut from (a work plane)," : ""} on {machines.join(", ")}
              {routeSetups ? <span data-testid="cam-route-setups"> · {routeSetups}</span> : null}
              {unreachedPct >= 2 ? (
                <span className="text-amber-600 dark:text-amber-400">; about {unreachedPct.toString()}% of the material to remove is not reached by these 3-axis setups</span>
              ) : null}.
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
        <TimeSplit result={r} />
        <dt className="text-muted-foreground">{unit === "work plane" ? "Work planes · operations · tools" : "Setups · operations · tools"}</dt>
        <dd className="text-right" data-testid="cam-counts">{all.setups.length.toString()} · {r.operations.length.toString()} · {(r.generated?.tools.length ?? 0).toString()}</dd>
      </dl>
      {!r.complete && <p className="mt-1 leading-snug text-amber-600 dark:text-amber-400">Incomplete: a program has motion that is not timed (its card says which).</p>}
      {groups && <PlanWarnings result={r} />}
      {!groups && (
        <p className="mt-1 leading-snug text-muted-foreground">
          {partSetupS != null && partSetupS > 0
            ? "Part setup is the route's Part Setup line as costed, from the reference's load, clamping and turn-over times; the machine's set-up for the batch is costed apart, once a batch."
            : "The time to clamp the part between setups is not in these times: the part has no costed Part Setup line yet (it is costed when a route is applied)."}
        </p>
      )}
      <div className="mt-1.5 overflow-x-auto">
        <table className={`w-full border-collapse text-[11px] tabular-nums ${groups ? "" : "min-w-[34rem]"}`}>
          <caption className="pb-1 text-left font-medium">{unit === "work plane" ? "Work planes" : "Setups"} <span className="font-normal text-muted-foreground">· pick one to play it alone</span></caption>
          <thead>
            <tr className="border-b border-border text-left text-muted-foreground">
              <th className="py-0.5 pr-2 font-normal">#</th><th className="pr-2 font-normal">{unit === "work plane" ? "Work plane" : "Setup"}</th><th className="pr-2 text-right font-normal">Ops</th>
              <th className="pr-2 text-right font-normal">Cut length</th><th className="pr-2 text-right font-normal">Cutting</th>
              <th className="pr-2 text-right font-normal">Rapid</th>{travel && <th className="pr-2 text-right font-normal">To tool change</th>}<th className="pr-2 text-right font-normal">Tool change</th>
              {turns && <th className="pr-2 text-right font-normal">Table turn</th>}
              <th className="pr-2 text-right font-normal">Total</th>{!groups && <th className="w-20 font-normal">Share</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              // A setup's row: picked, the setup plays alone. Without the machine's setups, a program's row plays that program.
              const ofSetup = "setup" in row ? row.setup : null;
              const id = ofSetup ? ofSetup.id : "entry" in row ? row.entry.program.id : "";
              const x = ofSetup ? ofSetup.job.result : "entry" in row ? row.entry.program.result : r;
              const name = ofSetup
                ? `Setup ${ofSetup.index.toString()} · ${plural(ofSetup.sides, "side")}${ofSetup.oblique ? " · on an angle fixture" : ""}`
                : "entry" in row ? (unit === "work plane" ? workPlaneName(row.entry.title) : row.entry.title) : "";
              const share = ofSetup ? x.totalS / longestSetup : x.totalS / longest;
              return (
                <tr
                  key={id} aria-selected={shownSetup === id} tabIndex={0} title={ofSetup ? "Play this setup alone on the model" : `Play this ${unit} alone on the model`}
                  data-testid={ofSetup ? "cam-setup-row" : "cam-plane-row"}
                  className={`cursor-pointer border-b border-border/50 hover:bg-muted/50 ${shownSetup === id ? "bg-primary/10 font-medium" : ""}`}
                  onClick={() => { onShowSetup(id); }}
                  onKeyDown={(k) => { if (k.key === "Enter" || k.key === " ") { k.preventDefault(); onShowSetup(id); } }}
                >
                  <td className="py-0.5 pr-2 text-muted-foreground">{ofSetup ? ofSetup.index : "n" in row ? row.n : ""}</td>
                  <td className="max-w-[14rem] truncate pr-2" title={name}>{name}</td>
                  <td className="pr-2 text-right">{x.operations.length}</td>
                  <td className="pr-2 text-right">{mm(x.cuttingMm)}</td>
                  <td className="pr-2 text-right">{formatSeconds(x.cuttingS)}</td>
                  <td className="pr-2 text-right">{formatSeconds(x.rapidS)}</td>
                  {travel && <td className="pr-2 text-right">{formatSeconds(x.retractS ?? 0)}</td>}
                  <td className="pr-2 text-right">{formatSeconds(x.toolChangeS)}</td>
                  {turns && <td className="pr-2 text-right">{formatSeconds(x.indexS ?? 0)}</td>}
                  <td className="pr-2 text-right font-medium">{formatSeconds(x.totalS)}</td>
                  {/* A machine's few setups are read from their totals; the bar is for a long list of programs. */}
                  {!groups && <td><span className="block h-1.5 rounded bg-muted"><span className="block h-1.5 rounded bg-primary" style={{ width: `${Math.max(2, share * 100).toString()}%` }} /></span></td>}
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="font-medium">
              <td colSpan={2} className="pt-1">{unit === "setup" ? "All setups" : "All work planes"}</td><td className="pt-1 pr-2 text-right">{r.operations.length}</td>
              <td className="pt-1 pr-2 text-right">{mm(r.cuttingMm)}</td><td className="pt-1 pr-2 text-right">{formatSeconds(r.cuttingS)}</td>
              <td className="pt-1 pr-2 text-right">{formatSeconds(r.rapidS)}</td>{travel && <td className="pt-1 pr-2 text-right">{formatSeconds(r.retractS ?? 0)}</td>}<td className="pt-1 pr-2 text-right">{formatSeconds(r.toolChangeS)}</td>
              {turns && <td className="pt-1 pr-2 text-right">{formatSeconds(r.indexS ?? 0)}</td>}
              <td className="pt-1 pr-2 text-right">{formatSeconds(r.totalS)}</td>{!groups && <td />}
            </tr>
          </tfoot>
        </table>
      </div>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="mt-1 flex items-center gap-1 text-muted-foreground hover:text-foreground">
          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          {r.operations.length.toString()} operations and {(r.generated?.tools.length ?? 0).toString()} tools over all {unit === "setup" ? "setups" : "work planes"}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <OperationTable result={r} focus={focus} onPick={onPick} totalLabel={unit === "setup" ? "All setups total" : "All work planes total"} />
          <ToolSheet result={r} caption={unit === "setup" ? "Tools (all setups)" : "Tools (all work planes)"} />
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}

/**
 * Where a program's machine time goes and what it counts: cutting, rapids, tool changes and, in a machine's setup, the table's turns
 * between the sides it cuts.
 */
function TimeSplit({ result: r }: { result: NcProgram["result"] }) {
  const turns = r.indexS !== undefined;
  const travel = r.retractS !== undefined;
  return (
    <>
      <dt className="text-muted-foreground">Cutting · rapid{travel ? " · to tool change" : ""} · tool change{turns ? " · table turn" : ""}</dt>
      <dd className="text-right">{formatSeconds(r.cuttingS)} · {formatSeconds(r.rapidS)}{travel ? ` · ${formatSeconds(r.retractS ?? 0)}` : ""} · {formatSeconds(r.toolChangeS)}{turns ? ` · ${formatSeconds(r.indexS ?? 0)}` : ""}</dd>
      <dt className="text-muted-foreground">Cut length · tool changes{turns ? " · table turns" : ""}</dt>
      <dd className="text-right" data-testid="cam-changes">{mm(r.cuttingMm)} · {r.counts.toolChanges.toString()}{turns ? ` · ${(r.counts.tableTurns ?? 0).toString()}` : ""}</dd>
    </>
  );
}

/** What the part's plan leaves uncut or could not do, said once for the part: each is work the programs' time does not hold. */
function PlanWarnings({ result: r }: { result: NcProgram["result"] }) {
  const warnings = r.generated?.warnings ?? [];
  if (warnings.length === 0) return null;
  return (
    <ul className="mt-1 list-disc space-y-0.5 pl-4 leading-snug text-amber-800 dark:text-amber-300" data-testid="cam-plan-warnings">
      {warnings.map((w) => <li key={w}>{w}</li>)}
    </ul>
  );
}

/**
 * One setup of the machine: the one program it runs in that clamping. Its machine time and where it goes, every operation of the setup
 * in the order it runs, and every tool it uses. "Play setup on model" runs it on the part; the program can be downloaded.
 */
function SetupCard({ group, of, shown, focus, onPick, onShow, playback, onDownload, writing, alone }: {
  group: SetupGroup; of: number; shown: boolean; focus: number | null; onPick: (op: number) => void; onShow: () => void;
  /** The part's only setup: there is no card of all setups above it, so what the plan leaves uncut is said here. */
  alone: boolean;
  /** This setup's playback while it is shown on the model: played here, under its own button. */
  playback: ReactNode;
  /** Its NC program, written when it is asked for. */
  onDownload: () => void; writing: boolean;
}) {
  const r = group.job.result;
  const [ops, setOps] = useState(false);
  const tools = toolSheet(r).length;
  return (
    <section aria-label={`Setup ${group.index.toString()}`} data-testid="cam-setup-card" className="rounded-md border border-border px-2.5 py-2">
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 font-medium" data-testid="cam-setup-title">
          Setup {group.index.toString()} of {of.toString()} · {group.sides.toString()} side{group.sides === 1 ? "" : "s"}{group.oblique ? " · on an angle fixture" : ""}
        </p>
        <div className="flex shrink-0 gap-1">
          <Button type="button" variant="outline" size="sm" className="h-6 gap-1 px-2 text-[11px]" onClick={onShow}>
            {shown ? <EyeOff className="h-3 w-3" /> : <Play className="h-3 w-3" />}{shown ? "Hide" : "Play setup on model"}
          </Button>
          <Button type="button" variant="outline" size="sm" className="h-6 px-2" aria-label={`Download the NC program of setup ${group.index.toString()}`} title="Download NC program" disabled={writing} onClick={onDownload}>
            {writing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
          </Button>
        </div>
      </div>
      {playback}
      <dl className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-0.5 tabular-nums">
        <dt className="text-muted-foreground">Machine time (CAM), this setup</dt><dd className="text-right font-semibold" data-testid="cam-setup-total">{formatSeconds(r.totalS)}</dd>
        <TimeSplit result={r} />
        <dt className="text-muted-foreground">Sides · operations · tools</dt>
        <dd className="text-right">{group.sides.toString()} · {r.operations.length.toString()} · {tools.toString()}</dd>
      </dl>
      {!r.complete && (
        <p className="mt-1 leading-snug text-amber-600 dark:text-amber-400">
          Incomplete: {r.warnings.map((w) => `${w.text} (${w.count.toString()}×, from line ${w.firstLine?.toString() ?? "?"})`).join("; ")}.
        </p>
      )}
      {alone && <PlanWarnings result={r} />}
      <Collapsible open={ops} onOpenChange={setOps}>
        <CollapsibleTrigger className="mt-1 flex min-h-6 items-center gap-1 text-muted-foreground hover:text-foreground">
          {ops ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          {r.operations.length.toString()} operations and {tools.toString()} tools in this setup
        </CollapsibleTrigger>
        <CollapsibleContent>
          <OperationTable result={r} focus={focus} onPick={onPick} totalLabel={`Setup ${group.index.toString()} total`} />
          <ToolSheet result={r} caption={`Tools (setup ${group.index.toString()})`} />
        </CollapsibleContent>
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
        {p.kind === "wire" ? (
          <>
            <dt className="text-muted-foreground">Cutting · positioning · wire threading</dt>
            <dd className="text-right">{formatSeconds(r.cuttingS)} · {formatSeconds(r.rapidS)} · {formatSeconds(r.threadS ?? 0)}</dd>
          </>
        ) : (
          <>
            <dt className="text-muted-foreground">Cutting · rapid{r.retractS !== undefined ? " · to tool change" : ""} · tool change</dt>
            <dd className="text-right">{formatSeconds(r.cuttingS)} · {formatSeconds(r.rapidS)}{r.retractS !== undefined ? ` · ${formatSeconds(r.retractS)}` : ""} · {formatSeconds(r.toolChangeS)}</dd>
          </>
        )}
      </dl>
      {!r.complete && (
        <p className="mt-1 leading-snug text-amber-600 dark:text-amber-400">
          Incomplete: {r.warnings.map((w) => `${w.text} (${w.count.toString()}×, from line ${w.firstLine?.toString() ?? "?"})`).join("; ")}.
        </p>
      )}
      {assumed.length > 0 && (
        <details className="mt-1 text-muted-foreground" data-testid="nc-machine-values">
          <summary className="cursor-pointer leading-snug">{assumed.length.toString()} machine values are assumptions, not this machine&apos;s own</summary>
          <table className="mt-1 w-full tabular-nums">
            <thead>
              <tr className="border-b border-border text-left">
                <th className="py-0.5 pr-2 font-normal">Value</th><th className="pr-2 text-right font-normal">Figure</th><th className="pr-2 font-normal">Rests on</th>
              </tr>
            </thead>
            <tbody>
              {machineValueRows(p).map((v) => (
                <tr key={v.key} className="border-b border-border/50 align-top">
                  <td className="py-0.5 pr-2 text-foreground">{v.name}<span className="block leading-snug text-muted-foreground">{v.source}</span></td>
                  <td className="pr-2 text-right text-foreground">{v.value}</td>
                  <td className={`pr-2 ${v.assumed ? "text-amber-600 dark:text-amber-400" : "text-foreground"}`}>{v.basis}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {r.generated && r.generated.warnings.length > 0 && (
        <ul className="mt-1 list-disc space-y-0.5 pl-4 leading-snug text-amber-600 dark:text-amber-400">
          {r.generated.warnings.map((w) => <li key={w}>{w}</li>)}
        </ul>
      )}
      {p.kind === "wire" && r.generated && (
        <>
          <p className="mt-1 leading-snug text-muted-foreground" title={r.generated.assumptions.join("\n")}>
            The wire follows each slot&apos;s own outline, at the feeds the Wire EDM cost line works out from this machine&apos;s technology
            table: hover to read what was assumed.
          </p>
          {(r.generated.wire?.notGenerated.length ?? 0) > 0 && (
            <div className="mt-1 leading-snug text-amber-600 dark:text-amber-400" data-testid="wire-not-written">
              <p>No path is written for:</p>
              <ul className="list-disc pl-4">
                {r.generated.wire?.notGenerated.map((n) => <li key={n.slot}>{n.label}: {n.reason}</li>)}
              </ul>
            </div>
          )}
        </>
      )}
      {p.kind !== "wire" && r.generated && (
        <details className="mt-1 text-muted-foreground" data-testid="nc-cutting-data">
          <summary className="cursor-pointer leading-snug">
            Cut as {r.generated.materialGroup.replace("_", " ")} with {r.generated.tools.length.toString()} tools, at{" "}
            {r.generated.cuttingSources?.length
              ? "the tool makers' published values, held to this machine and to each feature's depth"
              : r.generated.version === "cam-gen-1" ? "starting values" : "tool makers' published values"}, not this shop&apos;s own
          </summary>
          {r.generated.cuttingSources && r.generated.cuttingSources.length > 0 && (
            <table className="mt-1 w-full tabular-nums">
              <thead>
                <tr className="border-b border-border text-left">
                  <th className="py-0.5 pr-2 font-normal">Cutting figure</th><th className="pr-2 text-right font-normal">Figure</th><th className="pr-2 font-normal">Rests on</th>
                </tr>
              </thead>
              <tbody>
                {r.generated.cuttingSources.map((c) => (
                  <tr key={c.value} className="border-b border-border/50 align-top">
                    <td className="py-0.5 pr-2 text-foreground">{c.value}<span className="block leading-snug text-muted-foreground">{c.source}</span></td>
                    <td className="pr-2 text-right text-foreground">{c.figure}</td>
                    <td className={`pr-2 ${c.basis === "assumption" || c.check ? "text-amber-600 dark:text-amber-400" : "text-foreground"}`}>
                      {cuttingBasisName(c.basis)}{c.check ? ", above the reference range" : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {r.generated.assumptions.length > 0 && (
            <ul className="mt-1 list-disc space-y-0.5 pl-4 leading-snug">
              {r.generated.assumptions.map((a) => <li key={a}>{a}</li>)}
            </ul>
          )}
        </details>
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
  // A machine's setup turns its table between the sides it cuts: that time is the operation's it turns for.
  const turns = r.indexS !== undefined;
  const travel = r.retractS !== undefined;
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
            <th className="pr-2 text-right font-normal">Rapid</th>{travel && <th className="pr-2 text-right font-normal">To tool change</th>}<th className="pr-2 text-right font-normal">Tool change</th>
            {turns && <th className="pr-2 text-right font-normal">Table turn</th>}
            <th className="pr-2 text-right font-normal">Total</th><th className="w-20 font-normal">Share</th>
          </tr>
        </thead>
        <tbody>
          {r.operations.map((o, n) => [
            opensSetup(n) ? (
              <tr key={`setup-${o.index.toString()}`} className="border-b border-border bg-muted/40">
                <td colSpan={turns ? 12 : 11} className="py-0.5 font-medium">{o.setup}</td>
              </tr>
            ) : null,
            <tr
              key={o.index} aria-selected={focus === o.index} tabIndex={0} title={`${o.side ? `Cut on ${o.side}. ` : ""}Show this operation on the 3D model`}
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
              {travel && <td className="pr-2 text-right">{formatSeconds(o.retractS ?? 0)}</td>}
                  <td className="pr-2 text-right">{formatSeconds(o.toolChangeS)}</td>
              {turns && <td className="pr-2 text-right">{formatSeconds(o.indexS ?? 0)}</td>}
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
            <td className="pt-1 pr-2 text-right">{formatSeconds(r.rapidS)}</td>{travel && <td className="pt-1 pr-2 text-right">{formatSeconds(r.retractS ?? 0)}</td>}<td className="pt-1 pr-2 text-right">{formatSeconds(r.toolChangeS)}</td>
            {turns && <td className="pt-1 pr-2 text-right">{formatSeconds(r.indexS ?? 0)}</td>}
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
      <dd>{r.kind === "cut" ? "Cutting" : r.kind === "thread" ? "Threading the wire" : "Rapid"} · {r.speedMmMin.toLocaleString()} mm/min{tool && r.kind === "cut" ? ` · ${Math.round(tool.rpm).toLocaleString()} rpm` : ""}</dd>
      <dt className="text-muted-foreground">Operation</dt>
      <dd className="truncate">{r.operation ? `${r.operation.setup ? `${r.operation.setup} · ` : ""}${r.operation.tool ? `T${r.operation.tool} ` : ""}${r.operation.label}` : "—"}{tool ? ` · ${tool.label}` : ""}</dd>
    </dl>
  );
}
