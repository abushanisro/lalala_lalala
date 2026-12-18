'use client';

import { useSvgPanZoom } from '@/components/ui/use-svg-pan-zoom';
import { boundingBoxMm } from '@/lib/geometry/polygon2d';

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

function polygonToPoints(pts: number[][]): string {
  return pts
    .filter(
      (p): p is [number, number] =>
        p.length === 2 && typeof p[0] === 'number' && typeof p[1] === 'number',
    )
    .map(([x, y]) => `${x.toString()},${y.toString()}`)
    .join(' ');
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
  const {
    svgRef,
    effectiveViewBox,
    handleWheel,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
  } = useSvgPanZoom(bbox.widthMm, bbox.lengthMm);

  const dimOffsetMm = Math.max(bbox.widthMm, bbox.lengthMm) * 0.08;

  return (
    <svg
      ref={svgRef}
      className="w-full h-full cursor-grab active:cursor-grabbing"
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
      <g transform={`translate(0 ${bbox.lengthMm.toString()}) scale(1 -1)`}>
        <polygon
          points={polygonToPoints(bbox.points)}
          fill="#8ecae6"
          fillOpacity={0.55}
          stroke="#2a6f97"
          strokeWidth={Math.max(bbox.widthMm, bbox.lengthMm) * 0.0015}
        />
        {bbox.holes.map((h, hi) => (
          <circle
            key={hi}
            cx={h.cx_mm}
            cy={h.cy_mm}
            r={h.diameter_mm / 2}
            fill={selectedHoleIdx === hi ? '#4f9dff' : '#2b2b2b'}
            stroke={selectedHoleIdx === hi ? '#fff' : 'none'}
            strokeWidth={Math.max(bbox.widthMm, bbox.lengthMm) * 0.0015}
            className={onHoleClick ? 'cursor-pointer' : undefined}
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
          <>
            <g
              stroke="#aaa"
              strokeWidth={Math.max(bbox.widthMm, bbox.lengthMm) * 0.001}
              fill="none"
            >
              <line x1={0} y1={-dimOffsetMm} x2={bbox.widthMm} y2={-dimOffsetMm} />
              <line x1={0} y1={-dimOffsetMm * 0.6} x2={0} y2={-dimOffsetMm * 1.2} />
              <line
                x1={bbox.widthMm}
                y1={-dimOffsetMm * 0.6}
                x2={bbox.widthMm}
                y2={-dimOffsetMm * 1.2}
              />
            </g>
            <g
              transform={`translate(${(bbox.widthMm / 2).toString()} ${(-dimOffsetMm * 1.4).toString()}) scale(1 -1)`}
            >
              <text
                x={0}
                y={0}
                fill="#ccc"
                fontSize={Math.max(bbox.widthMm, bbox.lengthMm) * 0.035}
                textAnchor="middle"
              >
                {bbox.widthMm.toFixed(1)} mm
              </text>
            </g>
            <g
              stroke="#aaa"
              strokeWidth={Math.max(bbox.widthMm, bbox.lengthMm) * 0.001}
              fill="none"
            >
              <line x1={-dimOffsetMm} y1={0} x2={-dimOffsetMm} y2={bbox.lengthMm} />
              <line x1={-dimOffsetMm * 0.6} y1={0} x2={-dimOffsetMm * 1.2} y2={0} />
              <line
                x1={-dimOffsetMm * 0.6}
                y1={bbox.lengthMm}
                x2={-dimOffsetMm * 1.2}
                y2={bbox.lengthMm}
              />
            </g>
            <g
              transform={`translate(${(-dimOffsetMm * 1.6).toString()} ${(bbox.lengthMm / 2).toString()}) scale(1 -1)`}
            >
              <text
                x={0}
                y={0}
                fill="#ccc"
                fontSize={Math.max(bbox.widthMm, bbox.lengthMm) * 0.035}
                textAnchor="middle"
              >
                {bbox.lengthMm.toFixed(1)} mm
              </text>
            </g>
          </>
        )}
      </g>
    </svg>
  );
}
