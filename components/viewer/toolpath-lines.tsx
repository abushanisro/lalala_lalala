"use client";

import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import { operationColour, sweptRings, toolAt, toViewer, type ToolpathOverlay } from "@/lib/cam/nc-programs";

/**
 * An NC program's toolpath drawn over the part (a backplot): cuts coloured by operation, rapids dashed grey. The path up to the machine
 * time shown is drawn bright and the rest faint, and the tool is a sphere where it is at that time. The segments are kept in time order,
 * so moving the time only changes how many of them are drawn bright (a draw range), never the geometry.
 *
 * `modelCentre` is where the viewer moved the model from (it centres the model on its own box): the program's points are moved the same
 * way, then by the overlay's shift.
 */
export function ToolpathLines({ overlay, modelCentre }: { overlay: ToolpathOverlay; modelCentre: readonly [number, number, number] }) {
  const { toolpath, clock, shift } = overlay;
  const toolRef = useRef<THREE.Mesh>(null);

  const built = useMemo(() => {
    const cut: number[] = [], cutColour: number[] = [], cutEnd: number[] = [];
    const rapid: number[] = [], rapidEnd: number[] = [];
    const colour = new THREE.Color();
    let size = 0;
    for (const run of toolpath.runs) {
      const n = run.points.length / 3;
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
        }
      }
    }
    const bounds = toolpath.bounds;
    if (bounds) size = Math.max(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]);
    const geometry = (positions: number[], colours?: number[]) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      if (colours) g.setAttribute("color", new THREE.Float32BufferAttribute(colours, 3));
      return g;
    };
    const cutGeometry = geometry(cut, cutColour);
    // The bright part shares the faint part's points and colours: only its draw range differs.
    const cutBright = new THREE.BufferGeometry();
    cutBright.setAttribute("position", cutGeometry.getAttribute("position"));
    cutBright.setAttribute("color", cutGeometry.getAttribute("color"));
    const rapidGeometry = geometry(rapid);
    const rapidLines = new THREE.LineSegments(rapidGeometry, new THREE.LineDashedMaterial({ color: "#9ca3af", dashSize: Math.max(size / 200, 0.5), gapSize: Math.max(size / 300, 0.3), transparent: true, opacity: 0.8, depthTest: false }));
    rapidLines.computeLineDistances();
    rapidLines.renderOrder = 120;
    // A lathe program: its cutting points swept round the turning axis, so what it turns shows as rings (faint all, bright so far).
    const swept = sweptRings(toolpath);
    const ringPositions: number[] = [];
    for (let i = 0; i < swept.positions.length; i += 3) {
      ringPositions.push(...toViewer([swept.positions[i] ?? 0, swept.positions[i + 1] ?? 0, swept.positions[i + 2] ?? 0], modelCentre, shift));
    }
    const ringGeometry = geometry(ringPositions);
    const ringBright = new THREE.BufferGeometry();
    ringBright.setAttribute("position", ringGeometry.getAttribute("position"));
    return { cutGeometry, cutBright, rapidGeometry, rapidLines, cutEnd, rapidEnd, ringGeometry, ringBright, ringEnd: swept.ends, rings: swept.ends.length > 0,
      toolRadius: Math.max(size / 120, 0.3) };
  }, [toolpath, modelCentre, shift]);

  useEffect(() => () => {
    built.cutGeometry.dispose();
    built.cutBright.dispose();
    built.ringGeometry.dispose();
    built.ringBright.dispose();
    built.rapidGeometry.dispose();
    (built.rapidLines.material as THREE.Material).dispose();
  }, [built]);

  // Every frame, from the playback's clock: how many segments end by its time (the bright part's draw range, two vertices a segment)
  // and where the tool is. Three.js objects are changed in place; React renders nothing while the path plays.
  const lastT = useRef<number | null>(null);
  useFrame(() => {
    const t = clock.t;
    if (t === lastT.current) return;
    lastT.current = t;
    const upTo = (ends: number[]) => {
      let lo = 0, hi = ends.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if ((ends[m] ?? 0) <= t) lo = m + 1; else hi = m; }
      return lo;
    };
    built.cutBright.setDrawRange(0, upTo(built.cutEnd) * 2);
    built.rapidGeometry.setDrawRange(0, upTo(built.rapidEnd) * 2);
    built.ringBright.setDrawRange(0, upTo(built.ringEnd) * 2);
    const mesh = toolRef.current;
    if (!mesh) return;
    const tool = toolAt(toolpath, t);
    mesh.visible = tool != null;
    if (tool) mesh.position.set(...toViewer(tool.position, modelCentre, shift));
  });
  // A new path or shift is drawn from its clock's time at once, not on the next change of time.
  useEffect(() => { lastT.current = null; }, [built]);

  return (
    <group>
      {/* The whole path, faint: where the tool will go. */}
      <lineSegments geometry={built.cutGeometry} renderOrder={110}>
        <lineBasicMaterial vertexColors transparent opacity={0.18} depthTest={false} />
      </lineSegments>
      {/* The path up to the time shown, bright. */}
      <lineSegments geometry={built.cutBright} renderOrder={111}>
        <lineBasicMaterial vertexColors depthTest={false} />
      </lineSegments>
      <primitive object={built.rapidLines} />
      {built.rings && (
        <>
          {/* A lathe program swept round its axis: every surface it turns, faint, and what it has turned by the time shown, bright. */}
          <lineSegments geometry={built.ringGeometry} renderOrder={108}>
            <lineBasicMaterial color="#38bdf8" transparent opacity={0.08} depthTest={false} />
          </lineSegments>
          <lineSegments geometry={built.ringBright} renderOrder={109}>
            <lineBasicMaterial color="#f59e0b" transparent opacity={0.55} depthTest={false} />
          </lineSegments>
        </>
      )}
      <mesh ref={toolRef} visible={false} renderOrder={130}>
        <sphereGeometry args={[built.toolRadius, 16, 12]} />
        <meshBasicMaterial color="#ef4444" depthTest={false} />
      </mesh>
    </group>
  );
}
