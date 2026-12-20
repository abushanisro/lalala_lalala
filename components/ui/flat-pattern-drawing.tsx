'use client';

import { useEffect, useMemo, useState } from 'react';

import { useSvgPanZoom } from '@/components/ui/use-svg-pan-zoom';
import { flatPatternFit, type PxSize } from '@/lib/geometry/flat-pattern-fit';
import { boundingBoxMm } from '@/lib/geometry/polygon2d';
import { cn } from '@/lib/utils';

export interface NormalizedHole {
  cx_mm: number;
  cy_mm: number;
  diameter_mm: number;
}
export interface NormalizedFlatPattern {
  widthMm: number;
  lengthMm: number;
  points: number[][];
  holes: NormalizedHole[];
}

export function normalizeFlatPattern(
  outlinePointsMm: number[][] | undefined,
  holesMm: { cx_mm: number; cy_mm: number; diameter_mm: number }[] | undefined,
): NormalizedFlatPattern | null {
  if (!Array.isArray(outlinePointsMm) || outlinePointsMm.length < 3) return null;
  const { widthMm, lengthMm, minXMm, minYMm } = boundingBoxMm(outlinePointsMm);
  const points = outlinePointsMm.map(([x, y]) => [(x ?? 0) - minXMm, (y ?? 0) - minYMm]);
  const holes = (holesMm ?? []).map((h) => ({
    ...h,
    cx_mm: h.cx_mm - minXMm,
    cy_mm: h.cy_mm - minYMm,
  }));
  return { widthMm, lengthMm, points, holes };
}

function blankPath(bbox: NormalizedFlatPattern): string {
  const lengthMm = bbox.lengthMm;
  const outline = bbox.points
    .filter(
      (p): p is [number, number] =>
        p.length === 2 && typeof p[0] === 'number' && typeof p[1] === 'number',
    )
    .map(
      ([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toString()} ${(lengthMm - y).toString()}`,
    )
    .join(' ');
  const holes = bbox.holes.map((h) => {
    const r = h.diameter_mm / 2;
    const left = `${(h.cx_mm - r).toString()} ${(lengthMm - h.cy_mm).toString()}`;
    const arc = (dx: number) =>
      `a${r.toString()} ${r.toString()} 0 1 0 ${dx.toString()} 0`;
    return `M${left} ${arc(2 * r)} ${arc(-2 * r)} Z`;
  });
  return [`${outline} Z`, ...holes].join(' ');
}

interface FlatPatternDrawingProps {
  bbox: NormalizedFlatPattern;
  selectedHoleIdx?: number | null | undefined;
  onHoleClick?: ((index: number) => void) | undefined;
  showDimensions?: boolean | undefined;
}

export function FlatPatternDrawing({
  bbox,
  selectedHoleIdx = null,
  onHoleClick,
  showDimensions = true,
}: FlatPatternDrawingProps) {
  const [view, setView] = useState<PxSize | null>(null);
  const fit = useMemo(
    () => flatPatternFit(bbox.widthMm, bbox.lengthMm, view, showDimensions),
    [bbox.widthMm, bbox.lengthMm, view, showDimensions],
  );
  const {
    svgRef,
    effectiveViewBox,
    handleWheel,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
  } = useSvgPanZoom(bbox.widthMm, bbox.lengthMm, fit.viewBox);

  useEffect(() => {
    const el = svgRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setView((v) =>
        v && Math.abs(v.w - width) < 1 && Math.abs(v.h - height) < 1
          ? v
          : { w: width, h: height },
      );
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [svgRef]);

  const path = useMemo(() => blankPath(bbox), [bbox]);
  const w = bbox.widthMm;
  const l = bbox.lengthMm;
  const { across, up, arrowMm: a, arrowHalfMm: b } = fit;
  const tri = (pts: [number, number][]) =>
    pts.map(([x, y]) => `${x.toString()},${y.toString()}`).join(' ');
  const line = {
    stroke: 'currentColor',
    strokeWidth: 1,
    vectorEffect: 'non-scaling-stroke',
  } as const;

  return (
    <svg
      ref={svgRef}
      role="img"
      aria-label={`Flat pattern, ${w.toFixed(1)} by ${l.toFixed(1)} mm`}
      className="h-full w-full cursor-grab active:cursor-grabbing"
      viewBox={
        effectiveViewBox
          ? [
              effectiveViewBox.x,
              effectiveViewBox.y,
              effectiveViewBox.w,
              effectiveViewBox.h,
            ].join(' ')
          : undefined
      }
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      preserveAspectRatio="xMidYMid meet"
    >
      <path
        d={path}
        fillRule="evenodd"
        className="fill-primary/15 stroke-primary"
        strokeWidth={1.5}
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      {bbox.holes.map((h, hi) => (
        <circle
          key={hi}
          cx={h.cx_mm}
          cy={l - h.cy_mm}
          r={h.diameter_mm / 2}
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
          className={cn(
            selectedHoleIdx === hi
              ? 'fill-primary/40 stroke-primary'
              : 'fill-transparent stroke-transparent',
            onHoleClick && 'cursor-pointer',
            onHoleClick && selectedHoleIdx !== hi && 'hover:fill-primary/20',
          )}
          onClick={
            onHoleClick
              ? (e) => {
                  e.stopPropagation();
                  onHoleClick(hi);
                }
              : undefined
          }
        />
      ))}
      {showDimensions && (
        <g aria-hidden="true">
          <line x1={0} y1={across.extFromY} x2={0} y2={across.extToY} {...line} />
          <line x1={w} y1={across.extFromY} x2={w} y2={across.extToY} {...line} />
          <line x1={0} y1={across.lineY} x2={w} y2={across.lineY} {...line} />
          <polygon
            fill="currentColor"
            points={tri([
              [0, across.lineY],
              [a, across.lineY - b],
              [a, across.lineY + b],
            ])}
          />
          <polygon
            fill="currentColor"
            points={tri([
              [w, across.lineY],
              [w - a, across.lineY - b],
              [w - a, across.lineY + b],
            ])}
          />
          <text
            x={w / 2}
            y={across.labelY}
            fontSize={fit.fontMm}
            textAnchor="middle"
            fill="currentColor"
            className="font-medium tabular-nums"
          >
            {w.toFixed(1)} mm
          </text>
          <line x1={up.extFromX} y1={0} x2={up.extToX} y2={0} {...line} />
          <line x1={up.extFromX} y1={l} x2={up.extToX} y2={l} {...line} />
          <line x1={up.lineX} y1={0} x2={up.lineX} y2={l} {...line} />
          <polygon
            fill="currentColor"
            points={tri([
              [up.lineX, 0],
              [up.lineX - b, a],
              [up.lineX + b, a],
            ])}
          />
          <polygon
            fill="currentColor"
            points={tri([
              [up.lineX, l],
              [up.lineX - b, l - a],
              [up.lineX + b, l - a],
            ])}
          />
          <text
            x={up.labelX}
            y={l / 2}
            fontSize={fit.fontMm}
            textAnchor="middle"
            fill="currentColor"
            transform={`rotate(-90 ${up.labelX.toString()} ${(l / 2).toString()})`}
            className="font-medium tabular-nums"
          >
            {l.toFixed(1)} mm
          </text>
        </g>
      )}
    </svg>
  );
}
