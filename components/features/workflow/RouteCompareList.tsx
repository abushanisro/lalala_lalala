'use client';

import { useId, useRef } from 'react';

import { ConciseNote } from '@/components/ui/concise-note';
import { AlertTriangle, Check, Info } from '@/components/ui/icons';
import {
  fmtMinutes,
  fmtMoney,
  fmtSetups,
  routeMachinesLabel,
} from '@/lib/routing/route-format';
import {
  groupRouteNodes,
  maxRouteCost,
  ROUTE_SORT_MODES,
  sortRouteNodes,
  type RouteSortMode,
} from '@/lib/routing/route-sort';
import type { RouteNode } from '@/lib/routing/route-tree';
import { cn } from '@/lib/utils';

export interface RouteCompareListProps {
  nodes: RouteNode[];
  selectedId: string | null;
  onSelect: (node: RouteNode) => void;
  recommendedIds: readonly string[];
  sortMode: RouteSortMode;
  onSortModeChange: (mode: RouteSortMode) => void;
  currencySymbol: string;
  isLoading?: boolean;
  errorMessage?: string | null;
  cuttingGroupMeta?: { title: string; description: string };
  formingGroupMeta?: { title: string; description: string };
  topRecommendedLabel?: string;
  noCompatibleMessage?: string | null;
}

function Badge({
  tone,
  children,
}: {
  tone: 'emerald' | 'blue' | 'amber' | 'violet' | 'red';
  children: React.ReactNode;
}) {
  const tones: Record<typeof tone, string> = {
    emerald: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    blue: 'bg-primary/15 text-primary border-primary/30',
    amber: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    violet: 'bg-primary/15 text-primary border-primary/30',
    red: 'bg-red-500/15 text-red-300 border-red-500/30',
  };
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-1.5 py-px text-[10px] font-medium leading-4 whitespace-nowrap',
        tones[tone],
      )}
    >
      {children}
    </span>
  );
}

export function RouteCompareList({
  nodes,
  selectedId,
  onSelect,
  recommendedIds,
  sortMode,
  onSortModeChange,
  currencySymbol,
  isLoading = false,
  errorMessage = null,
  cuttingGroupMeta,
  formingGroupMeta,
  topRecommendedLabel = 'CAD-optimal',
  noCompatibleMessage = null,
}: RouteCompareListProps) {
  const groupId = useId();
  const listRef = useRef<HTMLDivElement>(null);

  const groups = groupRouteNodes(
    sortRouteNodes(nodes, sortMode, recommendedIds),
    cuttingGroupMeta,
    formingGroupMeta,
  ).map((g) => ({
    ...g,
    nodes: [
      ...g.nodes.filter((n) => n.feasible && !n.incompatible),
      ...g.nodes.filter((n) => !n.feasible || n.incompatible),
    ],
  }));
  const costScale = maxRouteCost(nodes);
  const selectableIds = groups.flatMap((g) =>
    g.nodes.filter((n) => n.selectable).map((n) => n.id),
  );

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    if (selectableIds.length === 0) return;
    const current = selectedId ? selectableIds.indexOf(selectedId) : -1;
    const delta = e.key === 'ArrowDown' ? 1 : -1;
    const nextIndex =
      current < 0
        ? delta === 1
          ? 0
          : selectableIds.length - 1
        : (current + delta + selectableIds.length) % selectableIds.length;
    const nextId = selectableIds[nextIndex];
    const next = nodes.find((n) => n.id === nextId);
    if (next) {
      onSelect(next);
      listRef.current
        ?.querySelector<HTMLElement>(`[data-route-id="${next.id}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    }
  }

  return (
    <div className="flex flex-col lg:h-full lg:min-h-0">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-border/60 px-4 py-2.5">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold leading-tight">Manufacturing route</h3>
          <p className="text-[11px] leading-tight text-muted-foreground">
            {isLoading
              ? 'Pricing every route for this part…'
              : `${String(nodes.length)} ${nodes.length === 1 ? 'option' : 'options'} priced for this part`}
          </p>
        </div>
        <div
          className="flex shrink-0 items-center gap-1"
          role="group"
          aria-label="Sort routes by"
        >
          {ROUTE_SORT_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => {
                onSortModeChange(m.id);
              }}
              aria-pressed={sortMode === m.id}
              className={cn(
                'min-h-6 rounded px-2 py-1 text-[11px] font-medium transition-colors',
                sortMode === m.id
                  ? 'bg-primary/20 text-primary ring-1 ring-inset ring-primary/40'
                  : 'text-muted-foreground hover:bg-muted/40 hover:text-foreground',
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {noCompatibleMessage && (
        <div
          role="alert"
          className="flex shrink-0 items-start gap-2 border-b border-red-500/30 bg-red-500/10 px-4 py-2.5 text-[12px] font-medium text-red-300"
        >
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
          <span>{noCompatibleMessage}</span>
        </div>
      )}

      <div className="flex shrink-0 items-center gap-3 border-b border-border/60 bg-muted/30 px-4 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        <span className="flex-1">Route</span>
        <span className="w-[68px] shrink-0 text-right">Cost</span>
        <span className="w-[56px] shrink-0 text-right">Cycle</span>
      </div>

      <div
        ref={listRef}
        role="radiogroup"
        aria-labelledby={groupId}
        onKeyDown={handleKeyDown}
        className="wrap-break-word lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:overscroll-contain lg:scrollbar-gutter-stable"
      >
        <span id={groupId} className="sr-only">
          Manufacturing route
        </span>

        {groups.map((group) => (
          <section key={group.family}>
            <header className="sticky top-0 z-10 border-b border-border/60 bg-background px-4 py-2">
              <h4 className="text-[11px] font-semibold uppercase tracking-wide text-foreground/80">
                {group.title}
              </h4>
            </header>
            <p className="border-b border-border/60 px-4 py-2 text-[11px] leading-snug text-muted-foreground">
              {group.description}
            </p>

            <div className="divide-y divide-border/40">
              {group.nodes.map((node) => {
                const isSelected = node.id === selectedId;
                const recommendedRank = recommendedIds.indexOf(node.id);
                const barPct =
                  costScale && node.cost !== null && costScale > 0
                    ? Math.max(2, Math.round((node.cost / costScale) * 100))
                    : null;
                const setups = fmtSetups(node.setupCount, node.machines);

                return (
                  <div
                    key={node.id}
                    data-route-id={node.id}
                    role="radio"
                    aria-checked={isSelected}
                    aria-disabled={!node.selectable}
                    tabIndex={
                      isSelected || (!selectedId && node.id === group.nodes[0]?.id)
                        ? 0
                        : -1
                    }
                    onClick={() => {
                      if (node.selectable) onSelect(node);
                    }}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && node.selectable) {
                        e.preventDefault();
                        onSelect(node);
                      }
                    }}
                    className={cn(
                      'group relative flex select-none items-start gap-3 px-4 py-2.5 outline-hidden transition-colors',
                      'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40',
                      node.selectable
                        ? 'cursor-pointer hover:bg-muted/30'
                        : 'cursor-default',
                      isSelected && 'bg-primary/10',
                      !node.feasible && 'text-muted-foreground',
                      recommendedRank === 0 && !isSelected && 'bg-primary/5',
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        'absolute inset-y-0 left-0 w-[3px]',
                        isSelected ? 'bg-brand-500' : 'bg-transparent',
                      )}
                    />

                    <span
                      aria-hidden
                      className={cn(
                        'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors',
                        isSelected
                          ? 'border-primary/40 bg-brand-500 text-white'
                          : 'border-muted-foreground/40',
                        !node.selectable && 'opacity-0',
                      )}
                    >
                      {isSelected && <Check className="h-2.5 w-2.5" strokeWidth={3.5} />}
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                        <span
                          className={cn(
                            'text-[13px] leading-tight',
                            isSelected ? 'font-semibold' : 'font-medium',
                          )}
                        >
                          {routeMachinesLabel(node.label, node.machines)}
                        </span>
                        {recommendedRank === 0 && (
                          <Badge tone="blue">{topRecommendedLabel}</Badge>
                        )}
                        {recommendedRank > 0 && <Badge tone="blue">Recommended</Badge>}
                        {node.badges.lowestCost && (
                          <Badge tone="emerald">Lowest cost</Badge>
                        )}
                        {node.badges.fastest && <Badge tone="violet">Fastest</Badge>}
                        {node.badges.bestQuality && (
                          <Badge tone="amber">Best quality</Badge>
                        )}
                        {node.incompatible && <Badge tone="red">Incompatible</Badge>}
                        {!node.feasible && (
                          <span className="inline-flex items-center rounded-full border border-border px-1.5 py-px text-[10px] font-medium leading-4 text-muted-foreground">
                            {node.selectable ? 'Not recommended' : 'Not usable'}
                          </span>
                        )}
                      </div>

                      {node.machineName && (
                        <p
                          className="mt-0.5 truncate text-[11px] leading-tight text-muted-foreground"
                          title={node.machineName}
                        >
                          {node.machineName}
                        </p>
                      )}
                      {setups && (
                        <p className="mt-0.5 text-[11px] leading-tight tabular-nums text-muted-foreground">
                          {setups}
                        </p>
                      )}

                      {barPct !== null && (
                        <div
                          aria-hidden
                          className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-muted/50"
                        >
                          <div
                            className={cn(
                              'h-full rounded-full',
                              isSelected ? 'bg-brand-500' : 'bg-muted-foreground/40',
                            )}
                            style={{ width: `${String(barPct)}%` }}
                          />
                        </div>
                      )}

                      {!node.feasible && node.infeasibleReason && (
                        <p className="mt-1.5 flex items-start gap-1 text-[11px] leading-snug text-muted-foreground">
                          <AlertTriangle className="mt-px h-3 w-3 shrink-0 text-amber-500" />
                          <ConciseNote as="span" text={node.infeasibleReason} />
                        </p>
                      )}
                      {node.selectionNote &&
                        (!node.selectable || !node.feasible || node.incompatible) &&
                        !node.infeasibleReason?.includes(node.selectionNote) && (
                          <p className="mt-1.5 flex items-start gap-1 text-[11px] leading-snug text-muted-foreground">
                            <Info className="mt-px h-3 w-3 shrink-0" />
                            <span>{node.selectionNote}</span>
                          </p>
                        )}
                      {node.processIncompatibilities.length > 0 && (
                        <div className="mt-1.5 text-[11px] leading-snug text-amber-300/90">
                          <p className="flex items-start gap-1 font-medium">
                            <AlertTriangle className="mt-px h-3 w-3 shrink-0" />
                            <span>
                              {node.incompatible ? 'Incompatible: not recommended. ' : ''}
                              This process cannot make{' '}
                              {node.processIncompatibilities.length === 1
                                ? 'a feature'
                                : `${String(node.processIncompatibilities.length)} features`}{' '}
                              of this part
                            </span>
                          </p>
                          <ul className="mt-0.5 space-y-0.5 pl-4 text-muted-foreground">
                            {node.processIncompatibilities.map((i) => (
                              <li
                                key={`${i.featureType}:${i.variant}:${i.featureIds.join(',')}`}
                              >
                                <span className="text-foreground/80">
                                  {i.count} × {i.featureType}
                                  {i.variant ? ` (${i.variant})` : ''}
                                </span>
                                : {i.reason}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {node.compatibilityWarnings.length > 0 && (
                        <ul className="mt-1 space-y-0.5 text-[11px] leading-snug text-muted-foreground">
                          {node.compatibilityWarnings.map((w) => (
                            <li key={w} className="flex items-start gap-1">
                              <Info className="mt-px h-3 w-3 shrink-0" />
                              <span>{w}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      {node.toolingVolumeNote && (
                        <p
                          className={cn(
                            'mt-1 text-[11px] leading-snug',
                            node.toolingVolumeNote.startsWith('Economical')
                              ? 'text-emerald-300/90'
                              : 'text-amber-300/90',
                          )}
                        >
                          {node.toolingVolumeNote}
                        </p>
                      )}
                    </div>

                    <div className="w-[68px] shrink-0 pt-0.5 text-right text-[13px] font-medium tabular-nums">
                      {fmtMoney(node.cost, currencySymbol)}
                    </div>
                    <div className="w-[56px] shrink-0 pt-1 text-right text-[11px] tabular-nums text-muted-foreground">
                      {fmtMinutes(node.cycleTimeMin)}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ))}

        {nodes.length === 0 &&
          (isLoading ? (
            <div className="space-y-px p-4" aria-live="polite" aria-busy="true">
              <span className="sr-only">Pricing routes…</span>
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="flex items-center gap-3 py-2.5">
                  <span className="h-4 w-4 shrink-0 animate-pulse rounded-full bg-muted" />
                  <span
                    className="h-3 flex-1 animate-pulse rounded bg-muted"
                    style={{ opacity: 1 - i * 0.15 }}
                  />
                  <span
                    className="h-3 w-[52px] shrink-0 animate-pulse rounded bg-muted"
                    style={{ opacity: 1 - i * 0.15 }}
                  />
                </div>
              ))}
            </div>
          ) : errorMessage ? (
            <p className="px-4 py-8 text-center text-xs leading-relaxed text-red-300">
              Routes could not be priced for this part.
              <span className="mt-1 block text-muted-foreground">{errorMessage}</span>
            </p>
          ) : (
            <p className="px-4 py-8 text-center text-xs text-muted-foreground">
              No routes have been priced for this part yet.
            </p>
          ))}
      </div>
    </div>
  );
}
