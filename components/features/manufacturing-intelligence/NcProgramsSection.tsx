"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChevronDown, ChevronRight, Eye, EyeOff, Loader2, Pause, Play, Trash2, Upload, Wand2 } from "@/components/ui/icons";
import { ApiError } from "@/lib/api/client";
import { useAddNcProgram, useGenerateNcPrograms, useNcPrograms, useNcToolpath, useRemoveNcProgram } from "@/lib/api/hooks/useNcPrograms";
import {
  assumedValues, calculatorSecondsOn, formatSeconds, generatedTotal, machineOverCam, operationColour, type NcProgram, type ToolpathOverlay,
} from "@/lib/cam/nc-programs";
import { cn } from "@/lib/utils";

export type { ToolpathOverlay } from "@/lib/cam/nc-programs";

interface Props {
  itemId: string;
  /** The quote's lines (the applied route's), to set the calculators' time on the same machine beside the program's. */
  quoteLines: readonly { machineName?: string | null; cycleTimeMin?: number | null }[];
  /** Shows a program's toolpath on the 3D model, or nothing. */
  onToolpath?: ((overlay: ToolpathOverlay | null) => void) | undefined;
  /**
   * Generates the toolpaths from the part's own 3D model as soon as the section opens on a part that has none generated yet (once), and
   * plays the first generated setup on the model: nothing to press, nothing to upload.
   */
  autoGenerate?: boolean;
}

const ACCEPT = ".nc,.tap,.txt,.mpf,.min,.eia,.ngc,.gcode,.cnc,.ptp,.iso,.h,.spf";
const SPEEDS = [1, 10, 60, 600] as const;
const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

/**
 * The part's NC programs (a Mastercam post, or any Fanuc-style G-code), each timed as the machine that cuts it runs it: the CAM way of
 * finding its cycle time, beside the calculators' time on the same machine. A program's toolpath can be shown on the 3D model and played
 * back in machine time. Nothing here changes a cost.
 */
export function NcProgramsSection({ itemId, quoteLines, onToolpath, autoGenerate = false }: Props) {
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
    onToolpath?.(toolpath.data && shown ? { toolpath: toolpath.data, clock, shift } : null);
  }, [onToolpath, toolpath.data, shown, shift, clock]);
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
        toast.success(`${list.length.toString()} setups generated from the 3D model: ${formatSeconds(total)} on ${list[0]?.machine.name ?? "the machine"}`);
      },
      onError: (e) => { toast.error(message(e, "Toolpaths could not be generated from the 3D model.")); },
    });
  };

  const shownProgram = (programs.data ?? []).find((p) => p.id === shown);

  const show = (id: string | null) => {
    setShown(id);
    setT(0);
    setPlaying(false);
  };

  // Opened on a part with nothing generated: generate from its own model, once. Opened with generated setups: play the first on the
  // model, once (a person who hides it keeps it hidden).
  const autoGenerated = useRef(false);
  const autoShown = useRef(false);
  const list = programs.data;
  useEffect(() => {
    if (!autoGenerate || !list || autoGenerated.current || generate.isPending) return;
    if (list.some((p) => p.result.generated)) return;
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
      <p className="leading-snug text-muted-foreground">
        Generate the part&apos;s toolpaths from its 3D model, or upload its NC program (a Mastercam post, or any Fanuc-style G-code). Each
        is timed as the machine runs it: acceleration, corners, arcs, rapids and tool changes, beside the calculators&apos; time on the same
        machine. It changes no cost.
      </p>
      <div className="flex flex-wrap gap-1.5">
        <Button type="button" variant="outline" size="sm" className="h-7 gap-1.5 px-2 text-xs" disabled={generate.isPending} onClick={generateFromModel}>
          {generate.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Wand2 className="h-3 w-3" />}
          {generate.isPending ? "Planning the setups…" : fromModel ? "Generate again from 3D model" : "Generate from 3D model"}
        </Button>
        <Button type="button" variant="outline" size="sm" className="h-7 gap-1.5 px-2 text-xs" disabled={add.isPending} onClick={() => picker.current?.click()}>
          {add.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Upload className="h-3 w-3" />}
          {add.isPending ? "Timing the program…" : "Upload NC program"}
        </Button>
      </div>
      {fromModel && (
        <p className="leading-snug">
          <span className="font-medium">Generated from the 3D model: </span>
          {fromModel.setups.toString()} setups, <span className="font-semibold tabular-nums">{formatSeconds(fromModel.totalS)}</span> on the machine
          {fromModel.unreachedPct >= 2 ? (
            <span className="text-amber-600 dark:text-amber-400">; about {fromModel.unreachedPct.toString()}% of the material to remove is not reached by these 3-axis setups</span>
          ) : null}.
        </p>
      )}

      {generate.isPending && <p className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> Generating the toolpaths from the part&apos;s 3D model and timing each setup on its machine…</p>}
      {generate.error && <p className="text-destructive">{message(generate.error, "Toolpaths could not be generated from the 3D model.")}</p>}
      {programs.isLoading && <p className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> Reading the part&apos;s programs…</p>}
      {programs.error && <p className="text-destructive">{message(programs.error, "The part's NC programs could not be read.")}</p>}

      {shown && (
        <section aria-label="Toolpath playback" className="space-y-1.5 rounded-md border border-border bg-muted/20 px-2.5 py-2">
          <p className="font-medium">On the model: {shownProgram ? (shownProgram.result.generated?.setup ?? shownProgram.fileName) : "the program"}</p>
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
              <p className="leading-snug text-muted-foreground">
                {toolpath.data.frame === "model"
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
          key={p.id} program={p} quoteLines={quoteLines} shown={shown === p.id}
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

function ProgramCard({ program: p, quoteLines, shown, onShow, onRemove, removing }: {
  program: NcProgram; quoteLines: Props["quoteLines"]; shown: boolean; onShow: () => void; onRemove: () => void; removing: boolean;
}) {
  const r = p.result;
  const over = machineOverCam(r);
  const calc = calculatorSecondsOn(p.machine.name, quoteLines);
  const assumed = assumedValues(p);
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-md border border-border px-2.5 py-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-all font-medium">{r.generated ? r.generated.setup : p.fileName}</p>
          <p className="text-muted-foreground">
            {r.generated ? `From the 3D model, setup ${r.generated.setupIndex.toString()} of ${r.generated.setups.toString()} · ` : ""}
            {p.machine.name}{p.kind === "lathe" ? " (read as a lathe program)" : ""}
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
        <dt className="text-muted-foreground">Calculators, same machine</dt><dd className="text-right">{calc != null ? formatSeconds(calc) : "no line of the quote on this machine"}</dd>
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
          Cut as {r.generated.materialGroup.replace("_", " ")} with {r.generated.tools.length.toString()} tools; its cutting data are starting
          values, not this shop&apos;s: hover to read what was assumed.
        </p>
      )}
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="mt-1 flex items-center gap-1 text-muted-foreground hover:text-foreground">
          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          {r.operations.length.toString()} operations
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="mt-1 space-y-0.5">
            {r.operations.map((o) => (
              <li key={o.index} className="flex items-baseline justify-between gap-3">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className={cn("inline-block h-2 w-2 shrink-0 rounded-full")} style={{ backgroundColor: operationColour(o.index) }} />
                  <span className="truncate">{o.tool ? `T${o.tool} ` : ""}{o.label || `Operation ${(o.index + 1).toString()}`}</span>
                </span>
                <span className="shrink-0 tabular-nums">{formatSeconds(o.totalS)}</span>
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
