'use client';

import { Ruler } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { usePatchScenarioOverrides } from '@/lib/api/hooks/useBOMItems';
import { FINISHED_WEIGHT_KEY, drawingVolumeBasisText, drawingVolumeLeftOut, type DrawingMeasure } from '@/lib/types/manufacturing';

const grouped = (v: number, places = 0): string => v.toLocaleString('en-IN', { minimumFractionDigits: places, maximumFractionDigits: places });

function Line({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="flex items-baseline gap-2" title={title}>
      <span className="text-[11px] text-muted-foreground flex-1 min-w-0 truncate">{label}</span>
      <span className="text-[11px] font-medium tabular-nums text-right shrink-0">{value}</span>
    </div>
  );
}

/**
 * A part with only its 2D drawing: the volume, surface area and size worked out by hand from the sizes the drawing states, and the mass
 * from the material's density, each with its working. No 3D model is made: these are what the part is costed from.
 */
export function DrawingMeasureCard({ measure, densityKgM3, materialName, itemId, enteredWeightKg = null }: {
  measure: DrawingMeasure; densityKgM3: number | null; materialName: string | null;
  /** The part, and the finished weight a person has entered for it: with these the card lets the weight be set or cleared. */
  itemId?: string; enteredWeightKg?: number | null;
}) {
  const massKg = densityKgM3 && densityKgM3 > 0 ? (measure.volumeMm3 / 1e9) * densityKgM3 : null;
  const { box } = measure;
  // What the reading could not size is not in the volume: said beside it, with how much it could be, so a bore of unread depth is seen.
  const leftOut = drawingVolumeLeftOut(measure);
  const basisText = drawingVolumeBasisText(measure);
  // A finished weight the person knows pins the volume whatever the reading left out: saved with the part, which is then measured again.
  const patch = usePatchScenarioOverrides();
  const [typed, setTyped] = useState('');
  const kg = Number(typed);
  const save = (value: number | null) => { if (itemId) patch.mutate({ id: itemId, patch: { [FINISHED_WEIGHT_KEY]: value } }, { onSuccess: () => { setTyped(''); } }); };
  return (
    <div className="max-h-full w-72 overflow-y-auto rounded-md border border-border bg-background/95 shadow-sm backdrop-blur-sm p-2.5 space-y-1">
      <div className="flex items-center gap-1.5 pb-0.5">
        <Ruler className="h-3.5 w-3.5 text-primary shrink-0" />
        <span className="text-xs font-semibold">Measured from the drawing</span>
      </div>
      <p className="text-[10px] text-muted-foreground leading-snug">No 3D model: worked out from the sizes the drawing states. The part is costed from these figures.</p>
      <Line label="Volume" value={`${grouped(measure.volumeMm3)} mm³`} />
      {basisText && <p data-testid="drawing-volume-basis" className="text-[10px] leading-snug text-muted-foreground">{basisText}</p>}
      {leftOut && (
        <p data-testid="drawing-volume-left-out" className="text-[10px] leading-snug text-amber-600 dark:text-amber-400">
          At most: {leftOut.features === 1 ? 'one feature is' : `${leftOut.features.toString()} features are`} not in it, for want of a depth on the
          reading, and could take out up to {grouped(leftOut.upToMm3)} mm³ ({Math.round(leftOut.share * 100).toString()}% of it). The mass and the
          material cost follow this volume.
        </p>
      )}
      <Line label="Surface area" value={`${grouped(measure.surfaceAreaMm2)} mm²`} />
      <Line label="Size" value={measure.shape.kind === 'turned' ? `Ø${grouped(box.widthMm, 1)} × ${grouped(box.lengthMm, 1)} mm` : `${grouped(box.lengthMm, 1)} × ${grouped(box.widthMm, 1)} × ${grouped(box.heightMm, 1)} mm`} />
      <Line label="Density" value={densityKgM3 ? `${grouped(densityKgM3)} kg/m³` : 'set the material grade'} {...(materialName ? { title: materialName } : {})} />
      <Line label="Mass (volume × density)" value={massKg != null ? `${grouped(massKg, 3)} kg` : '—'} />
      {itemId && (
        <form
          className="flex items-center gap-1.5 pt-0.5"
          onSubmit={(event) => { event.preventDefault(); if (kg > 0) save(kg); }}
        >
          <label htmlFor="finished-weight" className="text-[11px] text-muted-foreground flex-1 min-w-0">Finished weight, if known (kg)</label>
          <Input
            id="finished-weight" data-testid="finished-weight-input" type="number" inputMode="decimal" min="0" step="any" value={typed}
            placeholder={enteredWeightKg != null ? enteredWeightKg.toString() : ''} onChange={(event) => { setTyped(event.target.value); }}
            className="h-6 w-20 px-1.5 text-[11px] tabular-nums"
          />
          <Button type="submit" size="sm" variant="outline" className="h-6 px-2 text-[11px]" disabled={!(kg > 0) || patch.isPending}>Set</Button>
          {enteredWeightKg != null && (
            <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-[11px]" disabled={patch.isPending} onClick={() => { save(null); }}>Clear</Button>
          )}
        </form>
      )}
      <details className="pt-0.5">
        <summary className="cursor-pointer select-none text-[10px] font-medium text-primary hover:underline">How it is worked out</summary>
        <div className="mt-1 space-y-0.5">
          {measure.working.map((w, i) => (
            <div key={i} className="text-[10px] leading-snug">
              <span className="text-muted-foreground">{w.label}: </span>
              <span className="font-mono">{w.formula}</span>
              <span className="tabular-nums"> = {grouped(w.value)} {w.unit}</span>
            </div>
          ))}
          {massKg != null && densityKgM3 != null && (
            <div className="text-[10px] leading-snug">
              <span className="text-muted-foreground">Mass: </span>
              <span className="font-mono">{grouped(measure.volumeMm3)} mm³ × {grouped(densityKgM3)} kg/m³ ÷ 10⁹</span>
              <span className="tabular-nums"> = {grouped(massKg, 4)} kg</span>
            </div>
          )}
          {measure.assumptions.map((a, i) => <p key={`a${i}`} className="text-[10px] text-amber-600 dark:text-amber-400 leading-snug">{a}</p>)}
          {(measure.unmeasured ?? []).filter(u => u.upToMm3 != null).map((u, i) => (
            <p key={`u${i}`} className="text-[10px] text-amber-600 dark:text-amber-400 leading-snug">{u.feature}: up to {grouped(u.upToMm3 ?? 0)} mm³ if it ran through the part.</p>
          ))}
          <p className="text-[10px] text-muted-foreground leading-snug">A pocket, slot, notch, fillet or chamfer that is not part of the overall form is not in these figures: the drawing&apos;s reading lists what it left out.</p>
        </div>
      </details>
    </div>
  );
}
