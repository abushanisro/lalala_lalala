"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";

import { operationColour, sweptRings, toolAt, toolShape, toViewer, type ToolpathOverlay } from "@/lib/cam/nc-programs";
import { TO_COME } from "@/lib/cam/path-legibility";
import { activeAt, cutBlocks, segmentsDone, type CutBlock } from "@/lib/cam/playback-state";

/** Line widths on screen (px): WebGL's own lines are one pixel whatever is asked, so the path is drawn as thick lines. */
const DONE_PX = 3;
const RAPID_PX = 1.5;
const RING_PX = 2;
/** Where a wire EDM threads its wire: a cross at the place, in a colour no cut or rapid has. */
const THREAD_PX = 2.5;
const THREAD_COLOUR = "#f59e0b";
const FOCUS_PX = 5;
/**
 * The operation being cut: its cuts so far, in its own colour, on a white band with a dark edge. Its colour is the one it keeps when
 * it is made, so the colour alone cannot say which operation the tool is in; the white band does, on any colour of model or selection.
 */
const ACTIVE_PX = 4;
const ACTIVE_HALO_PX = 1.5;
const ACTIVE_HALO_COLOUR = "#ffffff";
const ACTIVE_EDGE_PX = 1;
/** The picked operation's cuts the tool has not made yet: its own colour, plain to find, and plainly not yet cut. */
const FOCUS_TO_COME_OPACITY = 0.55;
/**
 * The cuts still to come: one neutral light line, thin, on a thin dark edge (lib/cam/path-legibility.ts, where the style is held to
 * being seen on any colour). Drawn in their operations' colours they filled a long program's part with colour before the tool had
 * moved, so playing it changed nothing a person could see; drawn in one faint grey they could not be seen on a selected face at all.
 */
/**
 * A dark edge under every bright line of the path, this much wider on each side. A cut is drawn in its operation's colour, and the
 * faces that operation makes are lit up in the same colour when it is picked (the viewer's selection): without an edge of its own the
 * path cannot be told from the face it lies on. The edge is the path's, so it is there whatever the model is coloured.
 */
const CASING_PX = 1.5;
const CASING_COLOUR = "#0f172a";
/** The edge under the picked operation's cuts to come: fainter than under the cuts made, as those cuts are. */
const FOCUS_TO_COME_CASING_OPACITY = 0.4;
/**
 * The viewer lights a selection up as a see-through layer with no depth test, at this render order (FaceHighlight). The path is drawn
 * above it: every line of it is above this order, and in the same (see-through) pass, since the renderer draws every solid thing
 * before any see-through one whatever their orders.
 */
export const SELECTION_RENDER_ORDER = 100;
/** The render order of each layer of the path, lowest first: an edge is just under the line it edges. */
export const TOOLPATH_ORDER = {
  ringAll: 108, ringDone: 109, cutAllCasing: 110, cutAll: 111, rapidCasing: 112, rapidDone: 113, cutCasing: 114, cutDone: 115,
  // Where a wire EDM threads its wire: a mark of its own, over the cuts made and under a picked operation.
  threadCasing: 115.5, thread: 116,
  focusAllCasing: 117, focusAll: 118, focusCasing: 119, focus: 120, activeEdge: 121, activeHalo: 122, active: 123,
} as const;

/** One layer of the path as thick lines. Always in the see-through pass, with no depth test: see SELECTION_RENDER_ORDER. */
export function toolpathLine(
  geometry: LineSegmentsGeometry, width: number, order: number,
  opts: { vertexColours?: boolean; colour?: string; opacity?: number; dashed?: { dash: number; gap: number } } = {},
): LineSegments2 {
  const material = new LineMaterial({
    linewidth: width, vertexColors: !!opts.vertexColours, color: new THREE.Color(opts.colour ?? "#ffffff").getHex(),
    transparent: true, opacity: opts.opacity ?? 1, depthTest: false,
    dashed: !!opts.dashed, ...(opts.dashed ? { dashSize: opts.dashed.dash, gapSize: opts.dashed.gap } : {}),
  });
  material.userData.opacity = opts.opacity ?? 1;
  const line = new LineSegments2(geometry, material);
  if (opts.dashed) line.computeLineDistances();
  line.renderOrder = order;
  return line;
}
/** The dark edge of a layer: the same segments (so it grows with the layer as the program plays), wider, just under it. */
const casingOf = (line: LineSegments2, width: number, order: number, opacity = 0.9, edgePx = CASING_PX, colour: string = CASING_COLOUR): LineSegments2 =>
  toolpathLine(line.geometry, width + 2 * edgePx, order, { colour, opacity });

/**
 * An NC program's toolpath drawn over the part (a backplot): cuts coloured by operation, rapids dashed and light, as thick lines with a
 * dark edge, so both read on any colour of the model under them, a selection included. Three states, told apart at any moment of the
 * playback: the cuts made are in their operation's colour; the operation being cut has its cuts so far on a white band; the cuts to
 * come are grey and faint. An operation picked in the table keeps its colour and steps the others back, and is drawn by the same
 * clock: its cuts to come lighter, its cuts made thick. A lathe program is also swept round its turning axis. The tool is drawn as
 * the cutter it is (an end mill, face mill or drill of its operation's diameter standing along the spindle, or a lathe's insert on its
 * holder) with its tip on the path. Everything that changes with time is changed in place every frame from the playback's clock, so playing
 * re-renders nothing in React.
 *
 * `modelCentre` is where the viewer moved the model from (it centres the model on its own box): the program's points are moved the same
 * way, then by the overlay's shift.
 */
export function ToolpathLines({ overlay, modelCentre }: { overlay: ToolpathOverlay; modelCentre: readonly [number, number, number] }) {
  const { toolpath, clock, shift } = overlay;
  const focus = overlay.focus ?? null;
  const size = useThree((s) => s.size);
  const lathe = toolpath.frame === "lathe_xz_radius" || toolpath.revolve != null;

  const built = useMemo(() => {
    const cut: number[] = [], cutColour: number[] = [], cutEnd: number[] = [], cutOp: number[] = [];
    const rapid: number[] = [], rapidEnd: number[] = [];
    const threadAt: [number, number, number][] = [];
    const colour = new THREE.Color();
    for (const run of toolpath.runs) {
      const n = run.points.length / 3;
      // A wire's threading is no move: it is marked where the wire stands (below), and is neither a cut nor a rapid.
      if (run.kind === "thread") {
        threadAt.push(toViewer([run.points[0] ?? 0, run.points[1] ?? 0, run.points[2] ?? 0], modelCentre, shift));
        continue;
      }
      colour.set(operationColour(run.op));
      for (let i = 0; i < n - 1; i++) {
        const a = toViewer([run.points[3 * i] ?? 0, run.points[3 * i + 1] ?? 0, run.points[3 * i + 2] ?? 0], modelCentre, shift);
        const b = toViewer([run.points[3 * i + 3] ?? 0, run.points[3 * i + 4] ?? 0, run.points[3 * i + 5] ?? 0], modelCentre, shift);
        const end = run.times[i] ?? run.tEnd;
        if (run.kind === "rapid") {
          rapid.push(...a, ...b);
          rapidEnd.push(end);
        } else {
          cut.push(...a, ...b);
          cutColour.push(colour.r, colour.g, colour.b, colour.r, colour.g, colour.b);
          cutEnd.push(end);
          cutOp.push(run.op);
        }
      }
    }
    const box = toolpath.bounds;
    const extent = box ? Math.max(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) : 100;

    const segments = (positions: number[], colours: number[] | null = null) => {
      const g = new LineSegmentsGeometry();
      g.setPositions(positions);
      if (colours) g.setColors(colours);
      return g;
    };
    // The whole path faint, thin and grey (where the tool will go), the path so far bright, thick and coloured by operation: separate
    // geometries, as each has its own number of segments drawn.
    const cutAll = toolpathLine(segments(cut), TO_COME.px, TOOLPATH_ORDER.cutAll, { colour: TO_COME.colour, opacity: TO_COME.opacity });
    const cutAllCasing = casingOf(cutAll, TO_COME.px, TOOLPATH_ORDER.cutAllCasing, TO_COME.edgeOpacity, TO_COME.edgePx, TO_COME.edgeColour);
    const cutDone = toolpathLine(segments(cut, cutColour), DONE_PX, TOOLPATH_ORDER.cutDone, { vertexColours: true });
    const cutCasing = casingOf(cutDone, DONE_PX, TOOLPATH_ORDER.cutCasing);
    const rapidDone = toolpathLine(segments(rapid), RAPID_PX, TOOLPATH_ORDER.rapidDone,
      { colour: "#e5e7eb", opacity: 0.95, dashed: { dash: Math.max(extent / 150, 0.6), gap: Math.max(extent / 250, 0.4) } });
    const rapidCasing = casingOf(rapidDone, RAPID_PX, TOOLPATH_ORDER.rapidCasing);

    // Each place a wire is threaded: a cross across the wire, so it is found before the wire comes to it and after it has left.
    const threads: number[] = [];
    if (threadAt.length > 0) {
      const wire = new THREE.Vector3(...(toolpath.toolAxis ?? [0, 0, 1])).normalize();
      const u = new THREE.Vector3(1, 0, 0).cross(wire).lengthSq() > 1e-6 ? new THREE.Vector3(1, 0, 0).cross(wire).normalize() : new THREE.Vector3(0, 1, 0).cross(wire).normalize();
      const v = wire.clone().cross(u).normalize();
      const arm = Math.max(extent / 40, 1);
      for (const p of threadAt) {
        const at = new THREE.Vector3(...p);
        for (const [a, b] of [[u, v], [u, v.clone().negate()]] as const) {
          const d = a.clone().add(b).multiplyScalar(arm / Math.SQRT2);
          threads.push(...at.clone().sub(d).toArray(), ...at.clone().add(d).toArray());
        }
      }
    }
    const thread = threads.length > 0 ? toolpathLine(segments(threads), THREAD_PX, TOOLPATH_ORDER.thread, { colour: THREAD_COLOUR }) : null;
    const threadCasing = thread ? casingOf(thread, THREAD_PX, TOOLPATH_ORDER.threadCasing) : null;

    // A lathe program swept round its axis: every surface it turns, faint, and what it has turned so far, amber and thick.
    const swept = sweptRings(toolpath);
    const ringPositions: number[] = [];
    for (let i = 0; i < swept.positions.length; i += 3) {
      ringPositions.push(...toViewer([swept.positions[i] ?? 0, swept.positions[i + 1] ?? 0, swept.positions[i + 2] ?? 0], modelCentre, shift));
    }
    const ringAll = ringPositions.length > 0 ? toolpathLine(segments(ringPositions), 1, TOOLPATH_ORDER.ringAll, { colour: "#0ea5e9", opacity: 0.18 }) : null;
    const ringDone = ringPositions.length > 0 ? toolpathLine(segments(ringPositions), RING_PX, TOOLPATH_ORDER.ringDone, { colour: "#f59e0b", opacity: 0.9 }) : null;

    // The operation being cut, over everything else of the path: its geometry is the stretch of cuts the tool is on, put in when the
    // tool comes to it (see the frame below), so the three lines start with none and are not shown.
    const none = segments([0, 0, 0, 0, 0, 0]);
    const active = toolpathLine(none, ACTIVE_PX, TOOLPATH_ORDER.active);
    const activeHalo = toolpathLine(none, ACTIVE_PX + 2 * ACTIVE_HALO_PX, TOOLPATH_ORDER.activeHalo, { colour: ACTIVE_HALO_COLOUR });
    const activeEdge = toolpathLine(none, ACTIVE_PX + 2 * (ACTIVE_HALO_PX + ACTIVE_EDGE_PX), TOOLPATH_ORDER.activeEdge, { colour: CASING_COLOUR, opacity: 0.9 });
    for (const line of [activeEdge, activeHalo, active]) line.visible = false;

    return { lines: [cutAllCasing, cutAll, rapidCasing, rapidDone, cutCasing, cutDone, threadCasing, thread, ringAll, ringDone].filter((l): l is LineSegments2 => l != null),
      activeLines: [activeEdge, activeHalo, active], active,
      cutDone, rapidDone, rapidCasing, ringDone, cut, cutEnd, cutBlocks: cutBlocks(cutOp), rapidEnd, ringEnd: swept.ends, extent };
  }, [toolpath, modelCentre, shift]);

  // The operation picked in the table: every other cut steps back and its own are drawn over them in its colour, by the playback's
  // clock as any other operation's: the cuts it has still to make lighter and thinner, the cuts made thick. (Drawn whole and thick
  // whatever the time, as it was, playing a picked operation changed nothing on the model.)
  const focused = useMemo(() => {
    if (focus == null) return null;
    const positions: number[] = [], ends: number[] = [];
    for (const run of toolpath.runs) {
      if (run.op !== focus) continue;
      const n = run.points.length / 3;
      for (let i = 0; i < n - 1; i++) {
        positions.push(
          ...toViewer([run.points[3 * i] ?? 0, run.points[3 * i + 1] ?? 0, run.points[3 * i + 2] ?? 0], modelCentre, shift),
          ...toViewer([run.points[3 * i + 3] ?? 0, run.points[3 * i + 4] ?? 0, run.points[3 * i + 5] ?? 0], modelCentre, shift),
        );
        ends.push(run.times[i] ?? run.tEnd);
      }
    }
    if (positions.length === 0) return null;
    const geometry = () => {
      const g = new LineSegmentsGeometry();
      g.setPositions(positions);
      return g;
    };
    const colour = operationColour(focus);
    const all = toolpathLine(geometry(), DONE_PX, TOOLPATH_ORDER.focusAll, { colour, opacity: FOCUS_TO_COME_OPACITY });
    const done = toolpathLine(geometry(), FOCUS_PX, TOOLPATH_ORDER.focus, { colour });
    return { lines: [casingOf(all, DONE_PX, TOOLPATH_ORDER.focusAllCasing, FOCUS_TO_COME_CASING_OPACITY), all, casingOf(done, FOCUS_PX, TOOLPATH_ORDER.focusCasing), done], all, done, ends };
  }, [focus, toolpath, modelCentre, shift]);
  useEffect(() => () => {
    if (!focused) return;
    for (const line of focused.lines) line.material.dispose();
    focused.all.geometry.dispose();
    focused.done.geometry.dispose();
  }, [focused]);
  useEffect(() => { for (const line of focused?.lines ?? []) line.material.resolution.set(size.width, size.height); }, [focused, size.width, size.height]);
  useEffect(() => {
    // With an operation picked the rest steps back.
    const faint = focus != null;
    for (const line of built.lines) {
      if (line === built.rapidDone || line === built.rapidCasing) { line.visible = !faint; continue; }
      const own = (line.material.userData.opacity as number | undefined) ?? 1;
      line.material.opacity = faint ? Math.min(own, 0.12) : own;
    }
  }, [built, focus]);

  useEffect(() => () => {
    for (const line of built.lines) {
      line.geometry.dispose();
      line.material.dispose();
    }
    // The three lines of the operation being cut share one geometry.
    built.active.geometry.dispose();
    for (const line of built.activeLines) line.material.dispose();
  }, [built]);

  // Thick lines are sized in pixels: they need the canvas size.
  useEffect(() => {
    for (const line of [...built.lines, ...built.activeLines]) line.material.resolution.set(size.width, size.height);
  }, [built, size.width, size.height]);

  // The tool: a cutter body (a cylinder for a mill, a drill or a boring bar; a box for a lathe's holder), a red band where a mill cuts and
  // a red point for a drill or a lathe insert.
  const bodyRef = useRef<THREE.Mesh>(null);
  const holderRef = useRef<THREE.Mesh>(null);
  const bandRef = useRef<THREE.Mesh>(null);
  const pointRef = useRef<THREE.Mesh>(null);
  const shapes = useMemo(() => toolpath.operations.map((o) => toolShape(o.label, lathe)), [toolpath.operations, lathe]);

  const lastT = useRef<number | null>(null);
  // The stretch of cuts the lines of the operation being cut hold now.
  const activeBlock = useRef<CutBlock | null>(null);
  useFrame(() => {
    const t = clock.t;
    if (t === lastT.current) return;
    lastT.current = t;
    built.cutDone.geometry.instanceCount = segmentsDone(built.cutEnd, t);
    built.rapidDone.geometry.instanceCount = segmentsDone(built.rapidEnd, t);
    if (built.ringDone) built.ringDone.geometry.instanceCount = segmentsDone(built.ringEnd, t);
    if (focused) focused.done.geometry.instanceCount = segmentsDone(focused.ends, t);

    // The operation being cut: its stretch of cuts is put into the three lines when the tool comes to it, then drawn as far as it is cut.
    const now = activeAt(toolpath, built.cutBlocks, built.cutEnd, t);
    const block = now?.block ?? null;
    if (block && block !== activeBlock.current) {
      const g = new LineSegmentsGeometry();
      g.setPositions(built.cut.slice(6 * block.start, 6 * block.end));
      built.active.geometry.dispose();
      for (const line of built.activeLines) line.geometry = g;
      built.active.material.color.set(operationColour(block.op));
      activeBlock.current = block;
    }
    if (block) built.active.geometry.instanceCount = now?.done ?? 0;
    for (const line of built.activeLines) line.visible = block != null && (now?.done ?? 0) > 0;

    const body = bodyRef.current, holder = holderRef.current, band = bandRef.current, point = pointRef.current;
    if (!body || !holder || !band || !point) return;
    body.visible = holder.visible = band.visible = point.visible = false;
    const at = toolAt(toolpath, t);
    if (!at) return;
    const tip = new THREE.Vector3(...toViewer(at.position, modelCentre, shift));
    const shape = shapes[toolpath.runs[at.run]?.op ?? 0] ?? toolShape("", lathe);
    const r = Math.max(shape.diameterMm / 2, 0.5);
    const up = new THREE.Vector3(0, 1, 0);

    let dir: THREE.Vector3;
    if (lathe && toolpath.revolve) {
      // A lathe: an outside tool's holder comes in radially from outside; a boring bar or a drill along the axis, out of the face.
      const axis = new THREE.Vector3(...toolpath.revolve.axis).normalize();
      const origin = new THREE.Vector3(...toViewer(toolpath.revolve.origin, modelCentre, shift));
      const rel = tip.clone().sub(origin);
      const radial = rel.sub(axis.clone().multiplyScalar(rel.dot(axis)));
      dir = shape.cutter === "turn" && radial.lengthSq() > 1e-6 ? radial.normalize() : axis;
    } else {
      // All the setups played together: each run stands the tool along its own setup's spindle.
      dir = new THREE.Vector3(...(toolpath.runs[at.run]?.toolAxis ?? toolpath.toolAxis ?? [0, 0, 1])).normalize();
    }
    const along = new THREE.Quaternion().setFromUnitVectors(up, dir);
    const against = new THREE.Quaternion().setFromUnitVectors(up, dir.clone().negate());

    if (shape.cutter === "wire") {
      // A wire EDM's wire: a thin line through the part along the wire's direction, standing on the path. Red while it cuts, steel
      // while it is threaded or moved: what the machine is doing is seen on the wire itself.
      const cutting = toolpath.runs[at.run]?.kind === "cut";
      // Drawn thicker than it is (a 0.25 mm wire is a hair on a part): thick enough to be seen at the part's size.
      const thick = Math.max(shape.diameterMm / 2, built.extent / 200, 0.2);
      const len = Math.max(built.extent * 1.5, 30);
      const wire = cutting ? band : body;
      wire.scale.set(thick, len, thick);
      wire.quaternion.copy(along);
      wire.position.copy(tip);
      wire.visible = true;
      return;
    }
    if (shape.cutter === "turn") {
      const len = Math.max(built.extent / 4, 20), w = Math.max(built.extent / 40, 4);
      holder.scale.set(w, len, w);
      holder.quaternion.copy(along);
      holder.position.copy(tip).addScaledVector(dir, w + len / 2);
      point.scale.set(w * 0.7, w, w * 0.7);
      point.quaternion.copy(against);
      point.position.copy(tip).addScaledVector(dir, w / 2);
      holder.visible = point.visible = true;
      return;
    }
    // A milling cutter, a drill or a boring bar along the spindle from its tip: its cutting end red, the rest steel.
    const radius = shape.cutter === "bore" ? Math.max(r * 0.6, 2) : r;
    const len = shape.cutter === "face" ? Math.max(r * 1.2, 20) : Math.max(r * 6, 25);
    const end = shape.cutter === "drill" ? radius * 0.6 : Math.max(radius * 0.5, 1);
    body.scale.set(radius, len, radius);
    body.quaternion.copy(along);
    body.position.copy(tip).addScaledVector(dir, end + len / 2);
    if (shape.cutter === "drill") {
      point.scale.set(radius, end, radius);
      point.quaternion.copy(against);
      point.position.copy(tip).addScaledVector(dir, end / 2);
      point.visible = true;
    } else {
      band.scale.set(radius, end, radius);
      band.quaternion.copy(along);
      band.position.copy(tip).addScaledVector(dir, end / 2);
      band.visible = true;
    }
    body.visible = true;
  });
  // A new path, shift or picked operation is drawn from its clock's time at once, not on the next change of time.
  useEffect(() => { lastT.current = null; activeBlock.current = null; }, [built]);
  useEffect(() => { lastT.current = null; }, [focused]);

  return (
    <group>
      {built.lines.map((line) => <primitive key={line.uuid} object={line} />)}
      {focused?.lines.map((line) => <primitive key={line.uuid} object={line} />)}
      {built.activeLines.map((line) => <primitive key={line.uuid} object={line} />)}
      {/* The tool's parts, unit size, placed and scaled to the tool every frame; see-through in name where they are solid, so they
          are drawn in the same pass as the path and the selection, above both. */}
      <mesh ref={bodyRef} visible={false} renderOrder={130}>
        <cylinderGeometry args={[1, 1, 1, 32]} />
        <meshStandardMaterial color="#cbd5e1" metalness={0.7} roughness={0.3} transparent opacity={0.9} depthTest={false} />
      </mesh>
      <mesh ref={holderRef} visible={false} renderOrder={130}>
        <boxGeometry args={[1, 1, 1]} />
        <meshStandardMaterial color="#94a3b8" metalness={0.7} roughness={0.3} transparent opacity={0.9} depthTest={false} />
      </mesh>
      <mesh ref={bandRef} visible={false} renderOrder={131}>
        <cylinderGeometry args={[1, 1, 1, 32]} />
        <meshStandardMaterial color="#ef4444" emissive="#991b1b" depthTest={false} transparent />
      </mesh>
      <mesh ref={pointRef} visible={false} renderOrder={131}>
        <coneGeometry args={[1, 1, 32]} />
        <meshStandardMaterial color="#ef4444" emissive="#991b1b" depthTest={false} transparent />
      </mesh>
    </group>
  );
}
