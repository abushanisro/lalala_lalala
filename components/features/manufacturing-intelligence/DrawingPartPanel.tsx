'use client';

import { DrawingMeasureCard } from '@/components/features/manufacturing-intelligence/DrawingMeasureCard';
import { DrawingReadingSection } from '@/components/features/manufacturing-intelligence/DrawingReadingSection';
import { useDrawingReading } from '@/lib/api/hooks/useDrawingReading';
import { formatCycleMin } from '@/lib/costing/format-cycle';
import type { DrawingMeasure } from '@/lib/types/manufacturing';

/** A costed line of the part's route, as the cost summary gives it. */
export interface DrawingTimedLine { process: string; operation?: string; machineName: string | null; cycleTimeMin: number }

const grouped = (v: number): string => v.toLocaleString('en-IN', { maximumFractionDigits: 0 });

function Block({ title, aside, testId, children }: { title: string; aside?: string; testId: string; children: React.ReactNode }) {
  return (
    <section data-testid={testId} className="px-4 py-3 space-y-1.5">
      <h3 className="flex items-baseline justify-between gap-2 font-display text-[11px] font-semibold tracking-wide text-foreground/80">
        <span>{title}</span>
        {aside && <span className="font-sans font-medium tabular-nums text-foreground">{aside}</span>}
      </h3>
      {children}
    </section>
  );
}

/** The cuts the measurement took out of the form, and the features it could not size. */
function Features({ measure }: { measure: DrawingMeasure }) {
  const cuts = measure.working.filter((w) => w.unit === 'mm³' && w.value < 0);
  const unmeasured = measure.unmeasured ?? [];
  return (
    <table className="w-full table-fixed border-collapse text-[11px]">
      <tbody>
        {cuts.map((w, i) => (
          <tr key={`c${i.toString()}`} className="border-t border-border/40 first:border-t-0">
            <td className="truncate py-0.5 pr-2" title={w.source ? `${w.label} · ${w.source}` : w.label}>{w.label}</td>
            <td className="w-28 py-0.5 text-right tabular-nums text-muted-foreground">{grouped(-w.value)} mm³</td>
          </tr>
        ))}
        {unmeasured.map((u, i) => (
          <tr key={`u${i.toString()}`} className="border-t border-border/40 first:border-t-0 text-amber-600 dark:text-amber-400">
            <td className="truncate py-0.5 pr-2" title={u.feature}>{u.feature}</td>
            <td className="w-28 py-0.5 text-right tabular-nums">{u.upToMm3 != null ? `≤ ${grouped(u.upToMm3)} mm³` : 'not sized'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * The CAM tab's place for a part that has only a drawing: it has no programs to show, so the tab shows what the drawing gives. The cycle
 * time of each costed operation, the geometry worked out from the drawing, its features, and its tolerances and holes as read.
 */
export function DrawingPartPanel({ itemId, measure, lines, densityKgM3, materialName, enteredWeightKg }: {
  itemId: string; measure: DrawingMeasure | undefined; lines: readonly DrawingTimedLine[];
  densityKgM3: number | null; materialName: string | null; enteredWeightKg: number | null;
}) {
  const { data: reading } = useDrawingReading(itemId);
  const timed = lines.filter((l) => l.cycleTimeMin > 0);
  const unmeasured = measure?.unmeasured?.length ?? 0;
  return (
    <div className="divide-y divide-border/60">
      <Block title="Cycle time" testId="drawing-cycle-time" {...(timed.length > 0 ? { aside: formatCycleMin(timed.reduce((sum, l) => sum + l.cycleTimeMin, 0)) } : {})}>
        {timed.length === 0 ? <p className="text-[11px] text-muted-foreground">Not timed yet.</p> : (
          <table className="w-full table-fixed border-collapse text-[11px]">
            <tbody>
              {timed.map((l, i) => (
                <tr key={i} className="border-t border-border/40 first:border-t-0">
                  <td className="truncate py-0.5 pr-2 font-medium">{l.operation ?? l.process}</td>
                  <td className="truncate py-0.5 pr-2 text-muted-foreground" title={l.machineName ?? undefined}>{l.machineName ?? ''}</td>
                  <td className="w-20 py-0.5 text-right tabular-nums">{formatCycleMin(l.cycleTimeMin)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Block>
      {measure && (
        <Block title="Geometry" testId="drawing-geometry">
          <DrawingMeasureCard measure={measure} densityKgM3={densityKgM3} materialName={materialName} itemId={itemId} enteredWeightKg={enteredWeightKg} />
        </Block>
      )}
      {measure && (
        <Block title="Features" testId="drawing-features" {...(unmeasured > 0 ? { aside: `${unmeasured.toString()} not measured` } : {})}>
          <Features measure={measure} />
        </Block>
      )}
      {reading && (
        <Block title="GD&T and holes" testId="drawing-gdt">
          <DrawingReadingSection reading={reading} />
        </Block>
      )}
    </div>
  );
}
