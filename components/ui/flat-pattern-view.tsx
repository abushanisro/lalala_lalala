'use client';

import { Scan } from 'lucide-react';
import React, { useMemo, useState } from 'react';

import { ReanalyzeButton } from '@/components/features/bom/ReanalyzeButton';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import {
  FlatPatternDrawing,
  normalizeFlatPattern,
} from '@/components/ui/flat-pattern-drawing';
import { Mark } from '@/components/ui/status-mark';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { fmt, fmtInt } from '@/lib/features/display-format';
import { shoelaceAreaMm2 } from '@/lib/geometry/polygon2d';
import type { FlatPatternBlank } from '@/lib/types/manufacturing';
import { cn } from '@/lib/utils';

export interface FlatPatternHole {
  cx_mm: number;
  cy_mm: number;
  diameter_mm: number;
}

type OutlineSource =
  | 'wire_walk'
  | 'unavailable'
  | 'dxf'
  | 'drawing_flat_view'
  | 'drawing_view'
  | 'drawing_bends'
  | 'drawing_weight'
  | 'drawing_size';

interface FlatPatternViewProps {
  bomItemId?: string | undefined;
  processConflict?: string | null | undefined;
  partName?: string | undefined;
  outlinePointsMm?: number[][] | undefined;
  holesMm?: FlatPatternHole[] | undefined;
  outlineSource?: OutlineSource | undefined;
  boundingLengthMm?: number | undefined;
  boundingWidthMm?: number | undefined;
  flatPatternAreaMm2?: number | undefined;
  materialLabel?: string | undefined;
  gradeLabel?: string | undefined;
  thicknessMm?: number | undefined;
  cutLengthMm?: number | undefined;
  bendCount?: number | undefined;
  holeCount?: number | undefined;
  pierceCount?: number | undefined;
  blanks?: FlatPatternBlank[] | undefined;
}

const AREA_MATCH_PCT = 10;

function sourceLabel(source: OutlineSource | undefined): string {
  if (source === 'wire_walk') return '3D model, verified';
  if (source === 'dxf') return "Part's DXF";
  if (source === 'drawing_flat_view') return "Drawing's flat pattern";
  if (source === 'drawing_view') return "Drawing's view of the blank";
  return 'Unavailable';
}

function Section({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={title} className="space-y-1.5 px-4 py-3">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-display text-[11px] font-semibold tracking-wide text-foreground/80">
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Row({
  label,
  hint,
  value,
}: {
  label: string;
  hint?: string | undefined;
  value: React.ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-3 py-0.5">
      <dt className="shrink-0 text-muted-foreground">
        {label}
        {hint && <span className="block text-[11px]">{hint}</span>}
      </dt>
      <dd className="min-w-0 break-words text-right font-medium tabular-nums text-foreground">
        {value}
      </dd>
    </div>
  );
}

export function FlatPatternDialog({
  open,
  onOpenChange,
  ...props
}: FlatPatternViewProps & { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[85vh] w-[1100px] max-w-[95vw] flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 border-b px-4 py-3 pr-12">
          <DialogTitle className="text-sm font-semibold leading-snug">
            Flat Pattern{props.partName ? ` · ${props.partName}` : ''}
          </DialogTitle>
          <DialogDescription className="sr-only">
            The unfolded blank with its size, cutting figures and holes.
          </DialogDescription>
        </DialogHeader>
        <FlatPatternView {...props} />
      </DialogContent>
    </Dialog>
  );
}

export function FlatPatternView(props: FlatPatternViewProps) {
  const { blanks } = props;
  const [index, setIndex] = useState(0);
  if (!blanks || blanks.length <= 1) return <SingleFlatPatternView {...props} />;
  const active = Math.min(index, blanks.length - 1);
  return (
    <Tabs
      value={active.toString()}
      onValueChange={(v) => {
        setIndex(Number(v));
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="flex shrink-0 flex-wrap items-end gap-x-4 border-b px-4">
        <span className="pb-2.5 text-xs text-muted-foreground">
          Cut from {blanks.length} blanks
        </span>
        <TabsList className="h-10 gap-4 border-b-0">
          {blanks.map((b, i) => (
            <TabsTrigger
              key={i}
              value={i.toString()}
              className="pb-2 text-xs tabular-nums"
            >
              Blank {i + 1} · {fmtInt(Math.round(b.areaMm2))} mm²
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {blanks.map((b, i) => (
        <TabsContent
          key={i}
          value={i.toString()}
          className="mt-0 flex min-h-0 flex-1 flex-col focus-visible:ring-inset focus-visible:ring-offset-0"
        >
          <SingleFlatPatternView
            {...props}
            outlinePointsMm={b.outlinePointsMm ?? undefined}
            holesMm={b.holesMm}
            outlineSource={b.outlineSource}
            boundingLengthMm={b.boundingLengthMm ?? undefined}
            boundingWidthMm={b.boundingWidthMm ?? undefined}
            flatPatternAreaMm2={b.areaMm2}
            cutLengthMm={undefined}
            bendCount={undefined}
            holeCount={b.holesMm.length}
            pierceCount={undefined}
          />
        </TabsContent>
      ))}
    </Tabs>
  );
}

function SingleFlatPatternView({
  bomItemId,
  processConflict,
  outlinePointsMm,
  holesMm,
  outlineSource,
  boundingLengthMm,
  boundingWidthMm,
  flatPatternAreaMm2,
  materialLabel,
  gradeLabel,
  thicknessMm,
  cutLengthMm,
  bendCount,
  holeCount,
  pierceCount,
}: FlatPatternViewProps) {
  const bbox = useMemo(
    () => normalizeFlatPattern(outlinePointsMm, holesMm),
    [outlinePointsMm, holesMm],
  );

  const areaCheck = useMemo(() => {
    if (!bbox) return null;
    const grossAreaMm2 = shoelaceAreaMm2(bbox.points);
    const totalHoleAreaMm2 = bbox.holes.reduce(
      (sum, h) => sum + Math.PI * (h.diameter_mm / 2) ** 2,
      0,
    );
    const netAreaMm2 = grossAreaMm2 - totalHoleAreaMm2;
    const diffPct =
      typeof flatPatternAreaMm2 === 'number' && flatPatternAreaMm2 > 0
        ? (Math.abs(netAreaMm2 - flatPatternAreaMm2) / flatPatternAreaMm2) * 100
        : null;
    return { grossAreaMm2, totalHoleAreaMm2, netAreaMm2, diffPct };
  }, [bbox, flatPatternAreaMm2]);

  const [selectedHoleIdx, setSelectedHoleIdx] = useState<number | null>(null);

  if (!bbox) {
    return (
      <EmptyState
        icon={Scan}
        className="flex-1"
        title={
          processConflict
            ? 'No flat pattern for this part'
            : outlineSource === 'unavailable'
              ? 'No flat pattern stored'
              : 'No flat pattern outline for this part'
        }
        description={
          processConflict ??
          (outlineSource === 'unavailable'
            ? "The last analysis could not trace this part's unfolded outline."
            : undefined)
        }
      >
        {bomItemId && !processConflict && <ReanalyzeButton bomItemId={bomItemId} />}
      </EmptyState>
    );
  }

  const selectedHole = selectedHoleIdx !== null ? bbox.holes[selectedHoleIdx] : undefined;
  const fromDrawing = outlineSource === 'dxf' || !!outlineSource?.startsWith('drawing_');
  const longSideMm = Math.max(bbox.widthMm, bbox.lengthMm);
  const shortSideMm = Math.min(bbox.widthMm, bbox.lengthMm);
  const hasBounding =
    typeof boundingWidthMm === 'number' && typeof boundingLengthMm === 'number';
  const hasCutting =
    typeof cutLengthMm === 'number' ||
    typeof pierceCount === 'number' ||
    typeof holeCount === 'number' ||
    typeof bendCount === 'number';
  const undrawnCutouts =
    typeof pierceCount === 'number' && pierceCount > bbox.holes.length + 1;
  const areaOk = areaCheck?.diffPct != null && areaCheck.diffPct <= AREA_MATCH_PCT;

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <div className="relative min-h-[240px] min-w-0 flex-1 bg-muted/40 text-muted-foreground">
        <FlatPatternDrawing
          bbox={bbox}
          selectedHoleIdx={selectedHoleIdx}
          onHoleClick={setSelectedHoleIdx}
        />
      </div>

      <aside
        aria-label="Flat pattern details"
        className="max-h-[45%] w-full shrink-0 divide-y divide-border overflow-y-auto border-t bg-card text-xs text-card-foreground md:max-h-none md:w-80 md:border-l md:border-t-0"
      >
        <Section title="Blank">
          <dl>
            {hasBounding && (
              <Row
                label={fromDrawing ? 'Blank size' : 'Bounding box'}
                value={`${fmt(Math.max(boundingLengthMm, boundingWidthMm))} × ${fmt(Math.min(boundingLengthMm, boundingWidthMm))} mm`}
              />
            )}
            <Row label="Length" value={`${fmt(longSideMm, 2)} mm`} />
            <Row label="Width" value={`${fmt(shortSideMm, 2)} mm`} />
            {typeof thicknessMm === 'number' && (
              <Row label="Thickness" value={`${thicknessMm.toString()} mm`} />
            )}
            {materialLabel && <Row label="Material" value={materialLabel} />}
            {gradeLabel && <Row label="Grade" value={gradeLabel} />}
            <Row label="Outline from" value={sourceLabel(outlineSource)} />
          </dl>
        </Section>

        {hasCutting && (
          <Section title="Cutting">
            <dl>
              {typeof cutLengthMm === 'number' && (
                <Row label="Cut length" value={`${fmt(cutLengthMm)} mm`} />
              )}
              {typeof pierceCount === 'number' && (
                <Row label="Pierces" hint="Where a cut starts" value={pierceCount} />
              )}
              {typeof holeCount === 'number' && (
                <Row
                  label="Holes"
                  hint={fromDrawing ? 'Listed on the drawing' : 'On the 3D model'}
                  value={holeCount}
                />
              )}
              {typeof bendCount === 'number' && <Row label="Bends" value={bendCount} />}
            </dl>
          </Section>
        )}

        {areaCheck && (
          <Section title="Area check">
            <dl>
              <Row label="Outline area" value={`${fmt(areaCheck.grossAreaMm2)} mm²`} />
              <Row label="Hole area" value={`−${fmt(areaCheck.totalHoleAreaMm2)} mm²`} />
              <Row label="Net area" value={`${fmt(areaCheck.netAreaMm2)} mm²`} />
              {typeof flatPatternAreaMm2 === 'number' && flatPatternAreaMm2 > 0 && (
                <Row label="Analysis area" value={`${fmt(flatPatternAreaMm2)} mm²`} />
              )}
            </dl>
            {areaCheck.diffPct !== null && (
              <p
                className={cn(
                  'flex items-start gap-1.5 rounded-md px-2 py-1.5 text-foreground',
                  areaOk ? 'bg-success/10' : 'bg-warning/10',
                )}
              >
                <Mark kind={areaOk ? 'ok' : 'warn'} className="mt-px" />
                <span>
                  {areaOk
                    ? `Matches the analysis area, ${areaCheck.diffPct.toFixed(1)}% apart`
                    : `Differs from the analysis area by ${areaCheck.diffPct.toFixed(1)}%`}
                </span>
              </p>
            )}
            <p className="text-[11px] text-muted-foreground">
              Net area of the drawn outline against the area the analysis measured.
            </p>
          </Section>
        )}

        {bbox.holes.length > 0 && (
          <Section
            title="Round holes"
            aside={
              <span className="font-sans font-medium tabular-nums text-foreground">
                {bbox.holes.length}
              </span>
            }
          >
            <p className="text-[11px] text-muted-foreground">
              Positions from the bottom-left corner.
              {undrawnCutouts && ' Slots and other cutouts are not drawn.'}
            </p>
            {selectedHole && (
              <dl className="rounded-md bg-primary/10 px-2 py-1">
                <Row
                  label={`Hole ${((selectedHoleIdx ?? 0) + 1).toString()} position`}
                  value={`${fmt(selectedHole.cx_mm, 2)}, ${fmt(selectedHole.cy_mm, 2)} mm`}
                />
                <Row
                  label={`Hole ${((selectedHoleIdx ?? 0) + 1).toString()} diameter`}
                  value={`Ø${fmt(selectedHole.diameter_mm, 2)} mm`}
                />
              </dl>
            )}
            <div className="max-h-40 space-y-0.5 overflow-y-auto">
              {bbox.holes.map((h, hi) => (
                <button
                  key={hi}
                  type="button"
                  aria-pressed={selectedHoleIdx === hi}
                  onClick={() => {
                    setSelectedHoleIdx(hi);
                  }}
                  className={cn(
                    'flex min-h-6 w-full items-center justify-between gap-2 rounded px-2 text-left tabular-nums transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card',
                    selectedHoleIdx === hi
                      ? 'bg-primary text-primary-foreground'
                      : 'hover:bg-accent hover:text-accent-foreground',
                  )}
                >
                  <span>#{hi + 1}</span>
                  <span>
                    Ø{fmt(h.diameter_mm, 2)} at {fmt(h.cx_mm)}, {fmt(h.cy_mm)}
                  </span>
                </button>
              ))}
            </div>
          </Section>
        )}
      </aside>
    </div>
  );
}
