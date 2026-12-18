'use client';

import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';

import {
  operationColour,
  sweptRings,
  toolAt,
  toolShape,
  toViewer,
  type ToolpathOverlay,
} from '@/lib/cam/nc-programs';
import { TO_COME } from '@/lib/cam/path-legibility';
import {
  activeAt,
  cutBlocks,
  segmentsDone,
  type CutBlock,
} from '@/lib/cam/playback-state';

const DONE_PX = 3;
const RAPID_PX = 1.5;
const RING_PX = 2;
const THREAD_PX = 2.5;
const THREAD_COLOUR = '#f59e0b';
const FOCUS_PX = 5;
const ACTIVE_PX = 4;
const ACTIVE_HALO_PX = 1.5;
const ACTIVE_HALO_COLOUR = '#ffffff';
const ACTIVE_EDGE_PX = 1;
const FOCUS_TO_COME_OPACITY = 0.55;
const CASING_PX = 1.5;
const CASING_COLOUR = '#0f172a';
const FOCUS_TO_COME_CASING_OPACITY = 0.4;
export const SELECTION_RENDER_ORDER = 100;
export const TOOLPATH_ORDER = {
  ringAll: 108,
  ringDone: 109,
  cutAllCasing: 110,
  cutAll: 111,
  rapidCasing: 112,
  rapidDone: 113,
  cutCasing: 114,
  cutDone: 115,
  threadCasing: 115.5,
  thread: 116,
  focusAllCasing: 117,
  focusAll: 118,
  focusCasing: 119,
  focus: 120,
  activeEdge: 121,
  activeHalo: 122,
  active: 123,
} as const;

export function toolpathLine(
  geometry: LineSegmentsGeometry,
  width: number,
  order: number,
  opts: {
    vertexColours?: boolean;
    colour?: string;
    opacity?: number;
    dashed?: { dash: number; gap: number };
  } = {},
): LineSegments2 {
  const material = new LineMaterial({
    linewidth: width,
    vertexColors: !!opts.vertexColours,
    color: new THREE.Color(opts.colour ?? '#ffffff').getHex(),
    transparent: true,
    opacity: opts.opacity ?? 1,
    depthTest: false,
    dashed: !!opts.dashed,
    ...(opts.dashed ? { dashSize: opts.dashed.dash, gapSize: opts.dashed.gap } : {}),
  });
  material.userData.opacity = opts.opacity ?? 1;
  const line = new LineSegments2(geometry, material);
  if (opts.dashed) line.computeLineDistances();
  line.renderOrder = order;
  return line;
}
const casingOf = (
  line: LineSegments2,
  width: number,
  order: number,
  opacity = 0.9,
  edgePx = CASING_PX,
  colour: string = CASING_COLOUR,
): LineSegments2 =>
  toolpathLine(line.geometry, width + 2 * edgePx, order, { colour, opacity });

export function ToolpathLines({
  overlay,
  modelCentre,
}: {
  overlay: ToolpathOverlay;
  modelCentre: readonly [number, number, number];
}) {
  const { toolpath, clock, shift } = overlay;
  const focus = overlay.focus ?? null;
  const size = useThree((s) => s.size);
  const lathe = toolpath.frame === 'lathe_xz_radius' || toolpath.revolve != null;

  const built = useMemo(() => {
    const cut: number[] = [],
      cutColour: number[] = [],
      cutEnd: number[] = [],
      cutOp: number[] = [];
    const rapid: number[] = [],
      rapidEnd: number[] = [];
    const threadAt: [number, number, number][] = [];
    const colour = new THREE.Color();
    for (const run of toolpath.runs) {
      const n = run.points.length / 3;
      if (run.kind === 'thread') {
        threadAt.push(
          toViewer(
            [run.points[0] ?? 0, run.points[1] ?? 0, run.points[2] ?? 0],
            modelCentre,
            shift,
          ),
        );
        continue;
      }
      colour.set(operationColour(run.op));
      for (let i = 0; i < n - 1; i++) {
        const a = toViewer(
          [
            run.points[3 * i] ?? 0,
            run.points[3 * i + 1] ?? 0,
            run.points[3 * i + 2] ?? 0,
          ],
          modelCentre,
          shift,
        );
        const b = toViewer(
          [
            run.points[3 * i + 3] ?? 0,
            run.points[3 * i + 4] ?? 0,
            run.points[3 * i + 5] ?? 0,
          ],
          modelCentre,
          shift,
        );
        const end = run.times[i] ?? run.tEnd;
        if (run.kind === 'rapid') {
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
    const extent = box
      ? Math.max(
          box.max[0] - box.min[0],
          box.max[1] - box.min[1],
          box.max[2] - box.min[2],
        )
      : 100;

    const segments = (positions: number[], colours: number[] | null = null) => {
      const g = new LineSegmentsGeometry();
      g.setPositions(positions);
      if (colours) g.setColors(colours);
      return g;
    };
    const cutAll = toolpathLine(segments(cut), TO_COME.px, TOOLPATH_ORDER.cutAll, {
      colour: TO_COME.colour,
      opacity: TO_COME.opacity,
    });
    const cutAllCasing = casingOf(
      cutAll,
      TO_COME.px,
      TOOLPATH_ORDER.cutAllCasing,
      TO_COME.edgeOpacity,
      TO_COME.edgePx,
      TO_COME.edgeColour,
    );
    const cutDone = toolpathLine(
      segments(cut, cutColour),
      DONE_PX,
      TOOLPATH_ORDER.cutDone,
      { vertexColours: true },
    );
    const cutCasing = casingOf(cutDone, DONE_PX, TOOLPATH_ORDER.cutCasing);
    const rapidDone = toolpathLine(segments(rapid), RAPID_PX, TOOLPATH_ORDER.rapidDone, {
      colour: '#e5e7eb',
      opacity: 0.95,
      dashed: { dash: Math.max(extent / 150, 0.6), gap: Math.max(extent / 250, 0.4) },
    });
    const rapidCasing = casingOf(rapidDone, RAPID_PX, TOOLPATH_ORDER.rapidCasing);

    const threads: number[] = [];
    if (threadAt.length > 0) {
      const wire = new THREE.Vector3(...(toolpath.toolAxis ?? [0, 0, 1])).normalize();
      const u =
        new THREE.Vector3(1, 0, 0).cross(wire).lengthSq() > 1e-6
          ? new THREE.Vector3(1, 0, 0).cross(wire).normalize()
          : new THREE.Vector3(0, 1, 0).cross(wire).normalize();
      const v = wire.clone().cross(u).normalize();
      const arm = Math.max(extent / 40, 1);
      for (const p of threadAt) {
        const at = new THREE.Vector3(...p);
        for (const [a, b] of [
          [u, v],
          [u, v.clone().negate()],
        ] as const) {
          const d = a
            .clone()
            .add(b)
            .multiplyScalar(arm / Math.SQRT2);
          threads.push(...at.clone().sub(d).toArray(), ...at.clone().add(d).toArray());
        }
      }
    }
    const thread =
      threads.length > 0
        ? toolpathLine(segments(threads), THREAD_PX, TOOLPATH_ORDER.thread, {
            colour: THREAD_COLOUR,
          })
        : null;
    const threadCasing = thread
      ? casingOf(thread, THREAD_PX, TOOLPATH_ORDER.threadCasing)
      : null;

    const swept = sweptRings(toolpath);
    const ringPositions: number[] = [];
    for (let i = 0; i < swept.positions.length; i += 3) {
      ringPositions.push(
        ...toViewer(
          [
            swept.positions[i] ?? 0,
            swept.positions[i + 1] ?? 0,
            swept.positions[i + 2] ?? 0,
          ],
          modelCentre,
          shift,
        ),
      );
    }
    const ringAll =
      ringPositions.length > 0
        ? toolpathLine(segments(ringPositions), 1, TOOLPATH_ORDER.ringAll, {
            colour: '#0ea5e9',
            opacity: 0.18,
          })
        : null;
    const ringDone =
      ringPositions.length > 0
        ? toolpathLine(segments(ringPositions), RING_PX, TOOLPATH_ORDER.ringDone, {
            colour: '#f59e0b',
            opacity: 0.9,
          })
        : null;

    const none = segments([0, 0, 0, 0, 0, 0]);
    const active = toolpathLine(none, ACTIVE_PX, TOOLPATH_ORDER.active);
    const activeHalo = toolpathLine(
      none,
      ACTIVE_PX + 2 * ACTIVE_HALO_PX,
      TOOLPATH_ORDER.activeHalo,
      { colour: ACTIVE_HALO_COLOUR },
    );
    const activeEdge = toolpathLine(
      none,
      ACTIVE_PX + 2 * (ACTIVE_HALO_PX + ACTIVE_EDGE_PX),
      TOOLPATH_ORDER.activeEdge,
      { colour: CASING_COLOUR, opacity: 0.9 },
    );
    for (const line of [activeEdge, activeHalo, active]) line.visible = false;

    return {
      lines: [
        cutAllCasing,
        cutAll,
        rapidCasing,
        rapidDone,
        cutCasing,
        cutDone,
        threadCasing,
        thread,
        ringAll,
        ringDone,
      ].filter((l): l is LineSegments2 => l != null),
      activeLines: [activeEdge, activeHalo, active],
      active,
      cutDone,
      rapidDone,
      rapidCasing,
      ringDone,
      cut,
      cutEnd,
      cutBlocks: cutBlocks(cutOp),
      rapidEnd,
      ringEnd: swept.ends,
      extent,
    };
  }, [toolpath, modelCentre, shift]);

  const focused = useMemo(() => {
    if (focus == null) return null;
    const positions: number[] = [],
      ends: number[] = [];
    for (const run of toolpath.runs) {
      if (run.op !== focus) continue;
      const n = run.points.length / 3;
      for (let i = 0; i < n - 1; i++) {
        positions.push(
          ...toViewer(
            [
              run.points[3 * i] ?? 0,
              run.points[3 * i + 1] ?? 0,
              run.points[3 * i + 2] ?? 0,
            ],
            modelCentre,
            shift,
          ),
          ...toViewer(
            [
              run.points[3 * i + 3] ?? 0,
              run.points[3 * i + 4] ?? 0,
              run.points[3 * i + 5] ?? 0,
            ],
            modelCentre,
            shift,
          ),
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
    const all = toolpathLine(geometry(), DONE_PX, TOOLPATH_ORDER.focusAll, {
      colour,
      opacity: FOCUS_TO_COME_OPACITY,
    });
    const done = toolpathLine(geometry(), FOCUS_PX, TOOLPATH_ORDER.focus, { colour });
    return {
      lines: [
        casingOf(
          all,
          DONE_PX,
          TOOLPATH_ORDER.focusAllCasing,
          FOCUS_TO_COME_CASING_OPACITY,
        ),
        all,
        casingOf(done, FOCUS_PX, TOOLPATH_ORDER.focusCasing),
        done,
      ],
      all,
      done,
      ends,
    };
  }, [focus, toolpath, modelCentre, shift]);
  useEffect(
    () => () => {
      if (!focused) return;
      for (const line of focused.lines) line.material.dispose();
      focused.all.geometry.dispose();
      focused.done.geometry.dispose();
    },
    [focused],
  );
  useEffect(() => {
    for (const line of focused?.lines ?? [])
      line.material.resolution.set(size.width, size.height);
  }, [focused, size.width, size.height]);
  useEffect(() => {
    const faint = focus != null;
    for (const line of built.lines) {
      if (line === built.rapidDone || line === built.rapidCasing) {
        line.visible = !faint;
        continue;
      }
      const own = (line.material.userData.opacity as number | undefined) ?? 1;
      line.material.opacity = faint ? Math.min(own, 0.12) : own;
    }
  }, [built, focus]);

  useEffect(
    () => () => {
      for (const line of built.lines) {
        line.geometry.dispose();
        line.material.dispose();
      }
      built.active.geometry.dispose();
      for (const line of built.activeLines) line.material.dispose();
    },
    [built],
  );

  useEffect(() => {
    for (const line of [...built.lines, ...built.activeLines])
      line.material.resolution.set(size.width, size.height);
  }, [built, size.width, size.height]);

  const bodyRef = useRef<THREE.Mesh>(null);
  const holderRef = useRef<THREE.Mesh>(null);
  const bandRef = useRef<THREE.Mesh>(null);
  const pointRef = useRef<THREE.Mesh>(null);
  const shapes = useMemo(
    () => toolpath.operations.map((o) => toolShape(o.label, lathe)),
    [toolpath.operations, lathe],
  );

  const lastT = useRef<number | null>(null);
  const activeBlock = useRef<CutBlock | null>(null);
  useFrame(() => {
    const t = clock.t;
    if (t === lastT.current) return;
    lastT.current = t;
    built.cutDone.geometry.instanceCount = segmentsDone(built.cutEnd, t);
    built.rapidDone.geometry.instanceCount = segmentsDone(built.rapidEnd, t);
    if (built.ringDone)
      built.ringDone.geometry.instanceCount = segmentsDone(built.ringEnd, t);
    if (focused) focused.done.geometry.instanceCount = segmentsDone(focused.ends, t);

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
    for (const line of built.activeLines)
      line.visible = block != null && (now?.done ?? 0) > 0;

    const body = bodyRef.current,
      holder = holderRef.current,
      band = bandRef.current,
      point = pointRef.current;
    if (!body || !holder || !band || !point) return;
    body.visible = holder.visible = band.visible = point.visible = false;
    const at = toolAt(toolpath, t);
    if (!at) return;
    const tip = new THREE.Vector3(...toViewer(at.position, modelCentre, shift));
    const shape = shapes[toolpath.runs[at.run]?.op ?? 0] ?? toolShape('', lathe);
    const r = Math.max(shape.diameterMm / 2, 0.5);
    const up = new THREE.Vector3(0, 1, 0);

    let dir: THREE.Vector3;
    if (lathe && toolpath.revolve) {
      const axis = new THREE.Vector3(...toolpath.revolve.axis).normalize();
      const origin = new THREE.Vector3(
        ...toViewer(toolpath.revolve.origin, modelCentre, shift),
      );
      const rel = tip.clone().sub(origin);
      const radial = rel.sub(axis.clone().multiplyScalar(rel.dot(axis)));
      dir =
        shape.cutter === 'turn' && radial.lengthSq() > 1e-6 ? radial.normalize() : axis;
    } else {
      dir = new THREE.Vector3(
        ...(toolpath.runs[at.run]?.toolAxis ?? toolpath.toolAxis ?? [0, 0, 1]),
      ).normalize();
    }
    const along = new THREE.Quaternion().setFromUnitVectors(up, dir);
    const against = new THREE.Quaternion().setFromUnitVectors(up, dir.clone().negate());

    if (shape.cutter === 'wire') {
      const cutting = toolpath.runs[at.run]?.kind === 'cut';
      const thick = Math.max(shape.diameterMm / 2, built.extent / 200, 0.2);
      const len = Math.max(built.extent * 1.5, 30);
      const wire = cutting ? band : body;
      wire.scale.set(thick, len, thick);
      wire.quaternion.copy(along);
      wire.position.copy(tip);
      wire.visible = true;
      return;
    }
    if (shape.cutter === 'turn') {
      const len = Math.max(built.extent / 4, 20),
        w = Math.max(built.extent / 40, 4);
      holder.scale.set(w, len, w);
      holder.quaternion.copy(along);
      holder.position.copy(tip).addScaledVector(dir, w + len / 2);
      point.scale.set(w * 0.7, w, w * 0.7);
      point.quaternion.copy(against);
      point.position.copy(tip).addScaledVector(dir, w / 2);
      holder.visible = point.visible = true;
      return;
    }
    const radius = shape.cutter === 'bore' ? Math.max(r * 0.6, 2) : r;
    const len = shape.cutter === 'face' ? Math.max(r * 1.2, 20) : Math.max(r * 6, 25);
    const end = shape.cutter === 'drill' ? radius * 0.6 : Math.max(radius * 0.5, 1);
    body.scale.set(radius, len, radius);
    body.quaternion.copy(along);
    body.position.copy(tip).addScaledVector(dir, end + len / 2);
    if (shape.cutter === 'drill') {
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
  useEffect(() => {
    lastT.current = null;
    activeBlock.current = null;
  }, [built]);
  useEffect(() => {
    lastT.current = null;
  }, [focused]);

  return (
    <group>
      {built.lines.map((line) => (
        <primitive key={line.uuid} object={line} />
      ))}
      {focused?.lines.map((line) => (
        <primitive key={line.uuid} object={line} />
      ))}
      {built.activeLines.map((line) => (
        <primitive key={line.uuid} object={line} />
      ))}
      <mesh ref={bodyRef} visible={false} renderOrder={130}>
        <cylinderGeometry args={[1, 1, 1, 32]} />
        <meshStandardMaterial
          color="#cbd5e1"
          metalness={0.7}
          roughness={0.3}
          transparent
          opacity={0.9}
          depthTest={false}
        />
      </mesh>
      <mesh ref={holderRef} visible={false} renderOrder={130}>
        <boxGeometry args={[1, 1, 1]} />
        <meshStandardMaterial
          color="#94a3b8"
          metalness={0.7}
          roughness={0.3}
          transparent
          opacity={0.9}
          depthTest={false}
        />
      </mesh>
      <mesh ref={bandRef} visible={false} renderOrder={131}>
        <cylinderGeometry args={[1, 1, 1, 32]} />
        <meshStandardMaterial
          color="#ef4444"
          emissive="#991b1b"
          depthTest={false}
          transparent
        />
      </mesh>
      <mesh ref={pointRef} visible={false} renderOrder={131}>
        <coneGeometry args={[1, 1, 32]} />
        <meshStandardMaterial
          color="#ef4444"
          emissive="#991b1b"
          depthTest={false}
          transparent
        />
      </mesh>
    </group>
  );
}
