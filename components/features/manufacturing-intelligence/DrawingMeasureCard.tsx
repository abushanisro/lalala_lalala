'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { usePatchScenarioOverrides } from '@/lib/api/hooks/useBOMItems';
import {
  FINISHED_WEIGHT_KEY,
  drawingMeasureStatusText,
  drawingVolumeBasisText,
  drawingVolumeLeftOut,
  type DrawingMeasure,
} from '@/lib/types/manufacturing';

const grouped = (v: number, places = 0): string =>
  v.toLocaleString('en-IN', {
    minimumFractionDigits: places,
    maximumFractionDigits: places,
  });

function Line({
  label,
  value,
  title,
  testId,
}: {
  label: string;
  value: string;
  title?: string;
  testId?: string;
}) {
  return (
    <div className="flex items-baseline gap-2" title={title} data-testid={testId}>
      <span className="text-[11px] text-muted-foreground flex-1 min-w-0 truncate">
        {label}
      </span>
      <span className="text-[11px] font-medium tabular-nums text-right shrink-0">
        {value}
      </span>
    </div>
  );
}

function Folded({
  title,
  count,
  testId,
  children,
}: {
  title: string;
  count: number;
  testId?: string;
  children: React.ReactNode;
}) {
  if (count === 0) return null;
  return (
    <details data-testid={testId}>
      <summary className="cursor-pointer select-none py-1.5 text-[10px] font-medium text-foreground/80 hover:text-foreground hover:underline">
        {title} ({count})
      </summary>
      <div className="space-y-0.5 pb-1 text-[10px] leading-snug">{children}</div>
    </details>
  );
}

export function DrawingMeasureCard({
  measure,
  densityKgM3,
  materialName,
  itemId,
  enteredWeightKg = null,
}: {
  measure: DrawingMeasure;
  densityKgM3: number | null;
  materialName: string | null;
  itemId?: string;
  enteredWeightKg?: number | null;
}) {
  const dense = densityKgM3 != null && densityKgM3 > 0 ? densityKgM3 : null;
  const massKg = dense ? (measure.volumeMm3 / 1e9) * dense : null;
  const kgOf = (mm3: number): string =>
    dense ? `${grouped((mm3 / 1e9) * dense, 3)} kg` : '';
  const { box } = measure;
  const leftOut = drawingVolumeLeftOut(measure);
  const basisText = drawingVolumeBasisText(measure);
  const range =
    measure.volumeRangeMm3 &&
    (measure.volumeRangeMm3.minMm3 !== measure.volumeMm3 ||
      measure.volumeRangeMm3.maxMm3 !== measure.volumeMm3)
      ? measure.volumeRangeMm3
      : null;
  const checks = measure.checks ?? [];
  const bounds = (measure.unmeasured ?? []).filter((u) => u.upToMm3 != null);
  const patch = usePatchScenarioOverrides();
  const [typed, setTyped] = useState('');
  const kg = Number(typed);
  const save = (value: number | null) => {
    if (itemId)
      patch.mutate(
        { id: itemId, patch: { [FINISHED_WEIGHT_KEY]: value } },
        {
          onSuccess: () => {
            setTyped('');
          },
        },
      );
  };
  return (
    <div className="space-y-1">
      <p
        data-testid="drawing-measure-status"
        className={`text-[10px] font-medium leading-snug ${measure.status === 'incomplete' ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground'}`}
      >
        {drawingMeasureStatusText(measure)}
      </p>
      <Line label="Volume" value={`${grouped(measure.volumeMm3)} mm³`} />
      {range && (
        <Line
          testId="drawing-volume-range"
          label="Range"
          value={`${range.minMm3 != null ? grouped(range.minMm3) : 'not known'} – ${grouped(range.maxMm3)} mm³`}
          {...(dense
            ? {
                title: `${range.minMm3 != null ? kgOf(range.minMm3) : 'not known'} – ${kgOf(range.maxMm3)}`,
              }
            : {})}
        />
      )}
      {basisText && (
        <p
          data-testid="drawing-volume-basis"
          className="text-[10px] leading-snug text-muted-foreground"
        >
          {basisText}
        </p>
      )}
      {leftOut && (
        <p
          data-testid="drawing-volume-left-out"
          className="text-[10px] leading-snug text-amber-700 dark:text-amber-400"
        >
          {leftOut.features} not measured
          {leftOut.bounded > 0 &&
            ` · ${leftOut.bounded.toString()} could remove up to ${grouped(leftOut.upToMm3)} mm³ (${Math.round(leftOut.share * 100).toString()}%)`}
          {leftOut.bounded < leftOut.features &&
            ` · ${(leftOut.features - leftOut.bounded).toString()} unbounded`}
        </p>
      )}
      <Line
        label="Surface area"
        value={`${grouped(measure.surfaceAreaMm2)} mm²`}
        {...(measure.status === 'incomplete'
          ? { title: 'Without the features that are not measured' }
          : {})}
      />
      <Line
        label="Size"
        value={
          measure.shape.kind === 'turned'
            ? `Ø${grouped(box.widthMm, 1)} × ${grouped(box.lengthMm, 1)} mm`
            : `${grouped(box.lengthMm, 1)} × ${grouped(box.widthMm, 1)} × ${grouped(box.heightMm, 1)} mm`
        }
      />
      <Line
        label="Density"
        value={densityKgM3 ? `${grouped(densityKgM3)} kg/m³` : 'set the material grade'}
        {...(materialName ? { title: materialName } : {})}
      />
      <Line
        label="Mass"
        value={massKg != null ? `${grouped(massKg, 3)} kg` : 'Not set'}
        title="Volume × density"
      />
      {itemId && (
        <form
          className="flex items-center gap-1.5 pt-0.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (kg > 0) save(kg);
          }}
        >
          <label
            htmlFor="finished-weight"
            className="text-[11px] text-muted-foreground flex-1 min-w-0"
          >
            Finished weight, if known (kg)
          </label>
          <Input
            id="finished-weight"
            data-testid="finished-weight-input"
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            value={typed}
            placeholder={enteredWeightKg != null ? enteredWeightKg.toString() : ''}
            onChange={(event) => {
              setTyped(event.target.value);
            }}
            className="h-6 w-20 px-1.5 text-[11px] tabular-nums"
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            className="h-6 px-2 text-[11px]"
            disabled={!(kg > 0) || patch.isPending}
          >
            Set
          </Button>
          {enteredWeightKg != null && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px]"
              disabled={patch.isPending}
              onClick={() => {
                save(null);
              }}
            >
              Clear
            </Button>
          )}
        </form>
      )}
      <Folded title="Checks" count={checks.length} testId="drawing-measure-checks">
        {checks.map((check) => (
          <p key={check} className="text-amber-700 dark:text-amber-400">
            {check}
          </p>
        ))}
      </Folded>
      <Folded title="Notes" count={measure.assumptions.length + bounds.length}>
        {measure.assumptions.map((a, i) => (
          <p key={`a${i.toString()}`} className="text-amber-700 dark:text-amber-400">
            {a}
          </p>
        ))}
        {bounds.map((u, i) => (
          <p key={`u${i.toString()}`} className="text-amber-700 dark:text-amber-400">
            {u.feature}: up to {grouped(u.upToMm3 ?? 0)} mm³ if it ran through the part.
          </p>
        ))}
      </Folded>
      <Folded title="Working" count={measure.working.length}>
        {measure.working.map((w, i) => (
          <div key={i}>
            <span className="text-muted-foreground">{w.label}: </span>
            <span className="font-mono">{w.formula}</span>
            <span className="tabular-nums">
              {' '}
              = {grouped(w.value)} {w.unit}
            </span>
            {w.source && (
              <span
                data-testid="drawing-working-source"
                className="text-muted-foreground"
              >
                {' '}
                · {w.source}
              </span>
            )}
          </div>
        ))}
        {massKg != null && dense != null && (
          <div>
            <span className="text-muted-foreground">Mass: </span>
            <span className="font-mono">
              {grouped(measure.volumeMm3)} mm³ × {grouped(dense)} kg/m³ ÷ 10⁹
            </span>
            <span className="tabular-nums"> = {grouped(massKg, 4)} kg</span>
          </div>
        )}
      </Folded>
    </div>
  );
}
