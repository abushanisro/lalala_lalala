'use client';

import { useState } from 'react';

import { Pencil } from '@/components/ui/icons';
import { Mark } from '@/components/ui/status-mark';
import { useMachineOverride } from '@/lib/api/hooks/useBOMItems';
import type {
  CapabilityCheck,
  MachineCandidate,
  MachineRankEntry,
  MachineSelectionResult,
} from '@/lib/api/hooks/useBOMItems';
import { cn } from '@/lib/utils';

function SelectionWhy({
  selection,
  fmtRate,
  currencySymbol,
}: {
  selection: MachineSelectionResult;
  fmtRate: (r: number) => string;
  currencySymbol: string;
}) {
  const [open, setOpen] = useState(false);
  const { ranking, decision, steps, rejected } = selection;
  if (!ranking?.length || !decision || !steps?.length) return null;
  const winner = ranking.find((r) => r.machineId === decision.winnerId) ?? ranking[0]!;
  const runner = ranking.find((r) => r.machineId === decision.runnerUpId);
  const name = (r: { machineName: string | null }) => r.machineName ?? 'Class default';
  const perPart = ranking.some((r) => r.costPerPart != null);
  const cost = (r: MachineRankEntry) =>
    r.costPerPart != null
      ? `${currencySymbol}${r.costPerPart.toFixed(4)} per part`
      : fmtRate(r.hourlyRate);

  let over: string | null = null;
  if (runner) {
    switch (decision.decidingFactor) {
      case 'cost':
        over = `${cost(winner)} against ${cost(runner)} on ${name(runner)}`;
        break;
      case 'fit':
        over = `the same cost as ${name(runner)}; the part fills this machine better (fit ${winner.fit} against ${runner.fit})`;
        break;
      case 'name':
        over = `the same cost and fit as ${name(runner)}; taken by name`;
        break;
      default:
        over = null;
    }
  }
  const flags = (r: MachineRankEntry) =>
    [r.virtual ? 'virtual' : null, r.preferred ? 'preferred' : null]
      .filter(Boolean)
      .join(', ');
  const setAside = ranking.filter((r) => !r.inPool).length;

  return (
    <div className="space-y-1">
      <p className="text-[10px] text-muted-foreground leading-snug">
        <span className="font-semibold">Chosen:</span>{' '}
        {steps.map((s) => s.text).join('; ')}
        {over ? ` (${over})` : ''}.
      </p>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="text-[10px] text-muted-foreground hover:text-foreground"
      >
        {open
          ? 'Hide machines'
          : `Show machines (${ranking.length} capable${rejected?.length ? `, ${rejected.length} rejected` : ''})`}
      </button>
      {open && (
        <div className="rounded border border-border/40 p-1.5 space-y-1">
          <table className="w-full text-[10px] tabular-nums">
            <thead>
              <tr className="text-muted-foreground">
                <th className="text-left font-normal">Machine</th>
                <th className="text-left font-normal">In the reference data</th>
                <th className="text-right font-normal">Rate</th>
                {perPart && <th className="text-right font-normal">Per part</th>}
              </tr>
            </thead>
            <tbody>
              {ranking.map((r) => (
                <tr
                  key={r.machineId ?? r.machineName ?? 'x'}
                  className={
                    r.machineId === winner.machineId
                      ? 'text-foreground font-medium'
                      : r.inPool
                        ? 'text-foreground'
                        : 'text-muted-foreground'
                  }
                >
                  <td className="text-left truncate max-w-[140px]" title={name(r)}>
                    {name(r)}
                  </td>
                  <td className="text-left">{flags(r) || 'Not set'}</td>
                  <td className="text-right">{fmtRate(r.hourlyRate)}</td>
                  {perPart && (
                    <td className="text-right">
                      {r.costPerPart != null
                        ? `${currencySymbol}${r.costPerPart.toFixed(4)}`
                        : 'Not set'}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {setAside > 0 && (
            <p className="text-[9px] text-muted-foreground/70 leading-snug">
              The {setAside} greyed machine{setAside === 1 ? ' is' : 's are'} capable too;
              the choice was made from the others first, as the steps above say.
            </p>
          )}
          {rejected && rejected.length > 0 && (
            <div className="space-y-0.5 pt-1 border-t border-border/30">
              {rejected.map((r) => (
                <p
                  key={r.machineId ?? r.machineName ?? 'r'}
                  className="text-[10px] text-red-500/80 leading-snug"
                >
                  <Mark kind="fail" /> {name(r)} cannot hold this part:{' '}
                  {r.reasons.join('; ')}
                </p>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AvailabilityChip({ candidate }: { candidate: MachineCandidate }) {
  const status = candidate.availabilityStatus;
  if (status === 'down' || status === 'retired' || status === 'maintenance') {
    return (
      <span className="text-[10px] text-red-500">
        {status === 'maintenance' ? 'Maintenance' : 'Down'}
      </span>
    );
  }
  if (status === 'commissioning') {
    return <span className="text-[10px] text-amber-500">Commissioning</span>;
  }
  const load = candidate.scheduledLoadPct;
  if (load != null && load >= 80) {
    return <span className="text-[10px] text-amber-500">Booked {Math.round(load)}%</span>;
  }
  return (
    <span className="text-[10px] text-emerald-500">
      Available now{load != null ? ` (${Math.round(load)}% load)` : ''}
    </span>
  );
}

export function MachineSelector({
  itemId,
  processKey,
  selection,
  currencySymbol,
  conversionRate = 1,
  location,
  onApply,
  applyPending,
  applyError,
  currentMachine,
  savedExplanation,
}: {
  itemId: string;
  processKey: string;
  selection: MachineSelectionResult;
  currencySymbol: string;
  conversionRate?: number;
  location: string;
  onApply?: (candidate: MachineCandidate | null) => void;
  applyPending?: boolean;
  applyError?: boolean;
  currentMachine?: {
    mhrId?: string | null;
    machineName?: string | null;
    machineRate?: number | null;
  } | null;
  savedExplanation?: {
    reasons: string[];
    capabilityCheck: CapabilityCheck | null;
  } | null;
}) {
  const override = useMachineOverride(itemId, location);

  const active = selection.balanced;
  const liveRecommended = active.candidate;
  const fmtRate = (rate: number) => `${currencySymbol}${rate.toFixed(2)}/hr`;

  const hasSavedMachine = !!(currentMachine?.mhrId || currentMachine?.machineName);
  const differsFromLive =
    hasSavedMachine && currentMachine?.mhrId !== liveRecommended.machineId;

  const recommended: MachineCandidate = differsFromLive
    ? {
        machineId: currentMachine?.mhrId ?? null,
        machineName: currentMachine?.machineName ?? null,
        commodityCode: null,
        processGroup: null,
        machineClass: liveRecommended.machineClass,
        hourlyRate: Number(currentMachine?.machineRate ?? 0) * conversionRate,
        utilizationPct: 0,
        scheduledLoadPct: null,
        availabilityStatus: 'available',
        nextAvailableAt: null,
        maintenanceWindowStart: null,
        maintenanceWindowEnd: null,
        capability: liveRecommended.capability,
        capabilitySource: 'imported',
        capabilityVersion: null,
      }
    : liveRecommended;

  const explanation: {
    reasons: string[];
    capabilityCheck: CapabilityCheck | null;
  } | null = differsFromLive
    ? (savedExplanation ?? null)
    : { reasons: active.reasons, capabilityCheck: active.capabilityCheck ?? null };

  const alternativeTag = (c: MachineCandidate): string | null =>
    c.machineId === selection.cheapest.candidate.machineId
      ? 'lowest rate of all capable'
      : null;

  const alternativeCandidates = selection.alternatives.filter(
    (c) => c.machineId !== recommended.machineId,
  );

  const isPending = onApply ? !!applyPending : override.isPending;
  const isError = onApply ? !!applyError : override.isError;

  const applyOverride = (mhrRecordId: string | null, candidate?: MachineCandidate) => {
    if (onApply) {
      onApply(candidate ?? null);
    } else {
      override.mutate({ processKey, mhrRecordId });
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <div className="min-w-0">
          <span className="text-xs text-foreground">
            {differsFromLive || selection.overridden ? (
              <Pencil className="mr-1 inline h-3 w-3" />
            ) : (
              <Mark kind="star" className="mr-1" />
            )}
            {recommended.machineName ??
              `Class default (${recommended.machineClass.replace(/_/g, ' ')})`}
          </span>
          <span className="text-[10px] text-muted-foreground ml-1.5">
            {fmtRate(recommended.hourlyRate)}
          </span>
        </div>
        <div className="shrink-0 flex items-center gap-2">
          <AvailabilityChip candidate={recommended} />
        </div>
      </div>

      {selection.availabilityWarning && (
        <p className="text-[10px] text-amber-500">
          <Mark kind="warn" /> {selection.availabilityWarning}
        </p>
      )}

      {alternativeCandidates.map((c) => (
        <button
          key={c.machineId ?? c.machineName ?? 'default'}
          type="button"
          disabled={isPending || !c.machineId}
          onClick={() => c.machineId && applyOverride(c.machineId, c)}
          className="w-full flex items-baseline justify-between gap-2 text-left hover:bg-muted/20 rounded px-1 -mx-1 transition-colors disabled:opacity-60"
        >
          <span className="text-xs text-muted-foreground min-w-0">
            ○ {c.machineName ?? 'Class default'}
            {alternativeTag(c) && (
              <span className="text-[10px] ml-1.5 italic">· {alternativeTag(c)}</span>
            )}
          </span>
          <span className="text-[10px] text-muted-foreground tabular-nums shrink-0">
            {fmtRate(c.hourlyRate)}
          </span>
        </button>
      ))}

      {explanation?.capabilityCheck && (
        <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[10px]">
          {explanation.capabilityCheck.materialGrade && (
            <>
              <span className="text-muted-foreground">Material</span>
              <span className="text-foreground text-right">
                {explanation.capabilityCheck.materialGrade}
              </span>
            </>
          )}
          <span className="text-muted-foreground">
            {explanation.capabilityCheck.parameter}
          </span>
          <span className="text-foreground text-right tabular-nums">
            {explanation.capabilityCheck.value} {explanation.capabilityCheck.unit}
          </span>
          <span className="text-muted-foreground">Machine Capacity</span>
          <span className="text-foreground text-right tabular-nums">
            {explanation.capabilityCheck.limit != null
              ? `${explanation.capabilityCheck.limit} ${explanation.capabilityCheck.unit}`
              : 'unknown'}
          </span>
          <span className="text-muted-foreground">Status</span>
          <span
            className={cn(
              'text-right',
              explanation.capabilityCheck.supported ? 'text-emerald-500' : 'text-red-500',
            )}
          >
            {explanation.capabilityCheck.supported ? (
              <>
                <Mark kind="ok" /> Supported
              </>
            ) : (
              <>
                <Mark kind="fail" /> Not Supported
              </>
            )}
          </span>
        </div>
      )}

      {explanation && explanation.reasons.length > 0 && (
        <p className="text-[10px] text-muted-foreground leading-snug">
          <span className="font-semibold">Why:</span> {explanation.reasons.join('; ')}
        </p>
      )}
      {!differsFromLive && !selection.overridden && (
        <SelectionWhy
          selection={selection}
          fmtRate={fmtRate}
          currencySymbol={currencySymbol}
        />
      )}
      {differsFromLive && !savedExplanation && (
        <p className="text-[10px] text-muted-foreground/60 italic">
          Manually selected, differs from the current algorithm recommendation
        </p>
      )}

      <div className="flex items-center gap-3">
        {!onApply && selection.overridden && (
          <button
            type="button"
            disabled={isPending}
            onClick={() => applyOverride(null)}
            className="text-[10px] text-amber-500 hover:text-amber-400 underline underline-offset-2 transition-colors disabled:opacity-60"
          >
            Reset to recommended
          </button>
        )}
        {isPending && <span className="text-[10px] text-muted-foreground">Saving…</span>}
        {isError && (
          <span className="text-[10px] text-red-500">Failed to save. Retry</span>
        )}
      </div>
    </div>
  );
}
