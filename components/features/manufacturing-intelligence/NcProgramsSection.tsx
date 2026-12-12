"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChevronDown, ChevronRight, Eye, EyeOff, Loader2, Pause, Play, Trash2, Upload, Wand2 } from "@/components/ui/icons";
import { ApiError } from "@/lib/api/client";
import { useAddNcProgram, useGenerateNcPrograms, useNcPrograms, useNcToolpath, useRemoveNcProgram } from "@/lib/api/hooks/useNcPrograms";
import {
  assumedValues, formatSeconds, generatedTotal, isCurrentGenerated, machineOverCam, type NcProgram, operationColour, operationName, operationStart, pointReadout, programOnRoute, type ToolpathOverlay, toolSheet, toolSpeedText,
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
}

const ACCEPT = ".nc,.tap,.txt,.mpf,.min,.eia,.ngc,.gcode,.cnc,.ptp,.iso,.h,.spf";
const SPEEDS = [1, 10, 60, 600] as const;
const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

/**
 * The part's NC programs (a Mastercam post, or any Fanuc-style G-code), each timed as the machine that cuts it runs it: the CAM way of
 * finding its cycle time, beside the calculators' time on the same machine. A program's toolpath can be shown on the 3D model and played
 * back in machine time. Nothing here changes a cost.
 */
export function NcProgramsSection({ itemId, onToolpath, autoGenerate = false, fromDrawing = false, routeSetups = null, routeMachines = null }: Props) {
  const source = fromDrawing ? "2D drawing" : "3D model";
  const programs = useNcPrograms(itemId);
  const add = useAddNcProgram(itemId);
  const generate = useGenerateNcPrograms(itemId);
  const remove = useRemoveNcProgram(itemId);
  const fromModel = generatedTotal(programs.data ?? []);
  const picker = useRef<HTMLInputElement>(null);
  const [shown, setShown] = useState<string | null>(null);
  const toolpath = useNcToolpath(itemId, shown);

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
        toast.success(`${list.length.toString()} setup${list.length === 1 ? "" : "s"} ${fromDrawing ? "planned from the 2D drawing" : "generated from the 3D model"}: ${formatSeconds(total)} on ${list[0]?.machine.name ?? "the machine"}`);
      },
      onError: (e) => { toast.error(message(e, `Toolpaths could not be generated from the ${source}.`)); },
    });
  };

  const shownProgram = (programs.data ?? []).find((p) => p.id === shown);

  const show = (id: string | null) => {
    setShown(id);
    setT(0);
    setPlaying(false);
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
    show(first.id);
  });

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
      {fromModel && (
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

      {shown && (
        <section aria-label="Toolpath playback" className="space-y-1.5 rounded-md border border-border bg-muted/20 px-2.5 py-2">
          <p className="font-medium">{fromDrawing ? "Playback" : "On the model"}: {shownProgram ? (shownProgram.result.generated ? programOnRoute(shownProgram.result.generated.setup, routeMachines).title : shownProgram.fileName) : "the program"}</p>
          {toolpath.isLoading && <p className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> Reading the toolpath…</p>}
          {toolpath.error && <p className="text-destructive">{message(toolpath.error, "The toolpath could not be read.")}</p>}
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
              <PointReadoutRow toolpath={toolpath.data} t={t} tools={shownProgram?.result.generated?.tools ?? []} />
              <p className="leading-snug text-muted-foreground">
                {shownProgram?.result.generated?.source === "drawing"
                  ? "Planned from the drawing: the part has no 3D model to draw it on, and its features' positions are assumed, so only the time and the moves are shown."
                  : toolpath.data.frame === "model"
                  ? "Generated from the model: drawn where it cuts the part, its setup already applied."
                  : "Drawn in the program's own coordinates, placed on the model's origin; set the shift when the program's origin (G54) is elsewhere."} Cuts are coloured by operation, rapids dashed grey.{toolpath.data.thinned ? ` Thinned to ${toolpath.data.points.toLocaleString()} points for the viewer.` : ""}
                {toolpath.data.frame === "lathe_xz_radius" ? " A lathe program: X is a radius, drawn in the XZ plane." : ""}
              </p>
            </>
          )}
        </section>
      )}

      {(programs.data ?? []).map((p) => (
        <ProgramCard
          key={p.id} program={p} shown={shown === p.id} routeMachines={routeMachines}
          focus={shown === p.id ? focus : null} onPick={(op) => { pick(p.id, op); }}
          onShow={() => { show(shown === p.id ? null : p.id); }}
          onRemove={() => {
            if (shown === p.id) show(null);
            remove.mutate(p.id, { onError: (e) => { toast.error(message(e, "The NC program could not be removed.")); } });
          }}
          removing={remove.isPending && remove.variables === p.id}
        />
      ))}

    </div>
  );
}

function ProgramCard({ program: p, shown, focus, onPick, onShow, onRemove, removing, routeMachines }: {
  program: NcProgram; shown: boolean; focus: number | null; onPick: (op: number) => void; routeMachines: readonly { label: string }[] | null;
  onShow: () => void; onRemove: () => void; removing: boolean;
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
          <p className="break-all font-medium" data-testid="nc-program-title">{onRoute ? onRoute.title : p.fileName}</p>
          <p className="text-muted-foreground">
            {r.generated ? `${r.generated.source === "drawing" ? "Estimated from the 2D drawing" : "From the 3D model"}, program ${r.generated.setupIndex.toString()} of ${r.generated.setups.toString()} · ` : ""}
            {onRoute?.madeOn ? `made on the route's ${onRoute.madeOn}; timed here on ${p.machine.name}` : `${p.machine.name}${p.kind === "lathe" ? " (read as a lathe program)" : ""}`}
          </p>
        </div>
        <div className="flex shrink-0 gap-1">
          <Button type="button" variant="outline" size="sm" className="h-6 gap-1 px-2 text-[11px]" onClick={onShow}>
            {shown ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}{shown ? "Hide" : "Show on model"}
          </Button>
          <Button type="button" variant="outline" size="sm" className="h-6 px-2" aria-label="Remove" disabled={removing} onClick={onRemove}>
            {removing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
          </Button>
        </div>
      </div>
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
function OperationTable({ result: r, focus, onPick }: { result: NcProgram["result"]; focus: number | null; onPick: (op: number) => void }) {
  const longest = Math.max(...r.operations.map((o) => o.totalS), 1);
  return (
    <div className="mt-1.5 overflow-x-auto">
      <table className="w-full min-w-[34rem] border-collapse text-[11px] tabular-nums">
        <caption className="pb-1 text-left font-medium">Operations <span className="font-normal text-muted-foreground">· pick one to see it on the model</span></caption>
        <thead>
          <tr className="border-b border-border text-left text-muted-foreground">
            <th className="py-0.5 pr-2 font-normal">#</th><th className="pr-2 font-normal">Operation</th><th className="pr-2 font-normal">Tool</th>
            <th className="pr-2 text-right font-normal">Cut length</th><th className="pr-2 text-right font-normal">Cutting</th>
            <th className="pr-2 text-right font-normal">Rapid</th><th className="pr-2 text-right font-normal">Tool change</th>
            <th className="pr-2 text-right font-normal">Total</th><th className="w-20 font-normal">Share</th>
          </tr>
        </thead>
        <tbody>
          {r.operations.map((o, n) => (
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
              <td className="pr-2 text-right">{mm(o.cuttingMm)}</td>
              <td className="pr-2 text-right">{formatSeconds(o.cuttingS)}</td>
              <td className="pr-2 text-right">{formatSeconds(o.rapidS)}</td>
              <td className="pr-2 text-right">{formatSeconds(o.toolChangeS)}</td>
              <td className="pr-2 text-right font-medium">{formatSeconds(o.totalS)}</td>
              <td>
                <span className="block h-1.5 rounded bg-muted"><span className="block h-1.5 rounded" style={{ width: `${Math.max(2, (o.totalS / longest) * 100).toString()}%`, backgroundColor: operationColour(o.index) }} /></span>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-medium">
            <td colSpan={3} className="pt-1">Setup total</td>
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
function ToolSheet({ result: r }: { result: NcProgram["result"] }) {
  const rows = toolSheet(r);
  if (rows.length === 0) return null;
  return (
    <div className="mt-2.5 overflow-x-auto">
      <table className="w-full min-w-[44rem] border-collapse text-[11px] tabular-nums">
        <caption className="pb-1 text-left font-medium">Tools (setup sheet)</caption>
        <thead>
          <tr className="border-b border-border text-left text-muted-foreground">
            <th className="py-0.5 pr-2 font-normal">Tool</th><th className="pr-2 font-normal">Cutter</th><th className="pr-2 text-right font-normal">Ø mm</th>
            <th className="pr-2 text-right font-normal">Teeth</th>
            <th className="pr-2 text-right font-normal" title="A lathe tool at constant surface speed: from where its cut starts to where it ends">Spindle rpm</th>
            <th className="pr-2 text-right font-normal">Feed mm/min</th>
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
function PointReadoutRow({ toolpath, t, tools }: { toolpath: NonNullable<ReturnType<typeof useNcToolpath>["data"]>; t: number; tools: readonly { number: number; rpm: number; label: string }[] }) {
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
      <dd className="truncate">{r.operation ? `${r.operation.tool ? `T${r.operation.tool} ` : ""}${r.operation.label}` : "—"}{tool ? ` · ${tool.label}` : ""}</dd>
    </dl>
  );
}
