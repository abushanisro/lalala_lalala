'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { AlertTriangle, ExternalLink, Loader2 } from '@/components/ui/icons';
import { costStudioTurnsApi, type ShownFeatures } from '@/lib/api/cost-studio-turns';
import { useBOMItem } from '@/lib/api/hooks/useBOMItems';
import { useCostTable } from '@/lib/api/hooks/useCostTable';
import { useMHRRegions } from '@/lib/api/hooks/useMHR';
import { operationDisplayName } from '@/lib/costing/operation-display-name';
import { appliedRevision, currencyNote, cycle, miniInputs, miniMiFrom, money, type MiniMi, type MiniOperation, type MiniQuote, type MiniSplit } from '@/lib/workspace/mini-mi';
import { madeBefore, viewTabs, type ViewEntry } from '@/lib/workspace/view';
import { partPagePath, type WorkspacePart } from '@/lib/workspace/workspace';

import { ComponentInformation } from './ComponentInformation';
import { GeneratedView } from './GeneratedView';
import { MiniModel } from './MiniModel';
import { PartsList } from './PartsList';
import { ShownFeature } from './ShownFeature';

const HEAD = 'text-xs font-semibold uppercase tracking-wider text-muted-foreground';
/** The colours of the cost's parts in the bar: the theme's chart tokens, in the order the parts are read. */
const TONE: Record<MiniSplit['key'], string> = {
  material: 'bg-chart-1', process: 'bg-chart-2', setup: 'bg-chart-3', tooling: 'bg-chart-4', logistics: 'bg-chart-5', other: 'bg-muted-foreground',
};

/**
 * The compact Manufacturing Intelligence of one part, beside the chat that made it: its cost per part and what that is made of, each
 * operation with its machine and cycle time, the tooling, the inputs the cost was applied with, and the 3D model. The model comes
 * first, the bill of material (the chat's parts) under it, then the part's Component Information (its masses, sizes, surface and
 * volume), and the cost below them. It reads the applied
 * (stored) cost, the same figures as the full page, and reads them again whenever the part's applied revision moves. The cost is
 * written in the currency the part's scenario shows it in, with the ex-works quote (the price the part is quoted at) under it. The
 * full page opens in a new tab; when this tab is shown again the part is read again, so what was changed there shows here. Under the
 * part's own figures the panel shows either the applied cost or a view the chat composed (`views`: the conversation's views of this
 * part; `openView`: the one shown, null for the cost): a row of tabs chooses. `others` is the switch between the chat's parts, when it made several. `shown` is what the 3D model lights up
 * and zooms to: the chat sets it, and so does a click on a face of the model; a bar under the bill of material names it, steps
 * through its occurrences and clears it.
 */
export function MiniMI({ part, others, back, shown, onShown, parts, onChoose, views = [], openView = null, onOpenView }: {
  part: WorkspacePart; others?: React.ReactNode; /** A button at the header's left corner, such as the way back to the BOM list. */ back?: React.ReactNode; shown: ShownFeatures | null; onShown: (shown: ShownFeatures | null) => void;
  /** The chat's parts, for the bill of material under the model, and what a press on one of them does. */
  parts?: readonly WorkspacePart[]; onChoose?: (itemId: string) => void;
  /** The views the chat composed for this part, the one that is open (null: the applied cost), and what a press on a tab does. */
  views?: readonly ViewEntry[]; openView?: number | null; onOpenView?: (id: number | null) => void;
}) {
  const { data: item, isLoading: itemLoading, error: itemError } = useBOMItem(part.itemId);
  // The part may have been changed on its own page (the Preview tab: another factory, another currency, an Apply). The app does not
  // read on focus by itself, so the part and its stored cost are read again when this tab is shown again.
  const queryClient = useQueryClient();
  useEffect(() => {
    const readAgain = (): void => {
      if (document.visibilityState !== 'visible') return;
      for (const key of [['bom-items', 'detail', part.itemId], ['bom-items', part.itemId]]) void queryClient.invalidateQueries({ queryKey: key });
    };
    document.addEventListener('visibilitychange', readAgain);
    window.addEventListener('focus', readAgain);
    return () => {
      document.removeEventListener('visibilitychange', readAgain);
      window.removeEventListener('focus', readAgain);
    };
  }, [queryClient, part.itemId]);
  // What the model can show is read from the part's analysis: asked for again when the model or its analysis is a new one.
  const { data: listed } = useQuery({
    queryKey: ['cost-studio-features', part.itemId, item?.file3dPath ?? '', item?.featureGraph?.analyzed_at ?? ''],
    queryFn: () => costStudioTurnsApi.features(part.itemId),
    enabled: !!item?.file3dPath,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
  const { data: table, isLoading: tableLoading, isFetching } = useCostTable(part.itemId, appliedRevision(item));
  const mi = miniMiFrom(table);
  // The regions of the country the part is made in: "Made in" names the one whose rates the cost uses.
  const madeIn = typeof item?.scenarioOverrides?.location === 'string' ? item.scenarioOverrides.location : '';
  const { data: regions = [] } = useMHRRegions(madeIn);
  const name = item?.name ?? mi?.name ?? part.file;
  const tabs = viewTabs(views, openView);
  const view = openView === null ? null : views.find(entry => entry.id === openView) ?? null;
  return (
    <section aria-label="Preview" className="flex h-full flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-2.5">
        {back}
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-semibold text-foreground" title={name}>{name}</p>
          <p className="break-words text-xs text-muted-foreground">{item?.partNumber ? `${item.partNumber} · ` : ''}Manufacturing Intelligence</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {isFetching && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Updating" />}
          {others}
          <a href={partPagePath(part)} target="_blank" rel="noopener noreferrer" title="Open the full Manufacturing Intelligence page in a new tab"
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-background px-3 text-sm font-medium text-foreground hover:bg-accent">
            <ExternalLink className="h-4 w-4 text-muted-foreground" /> Preview
          </a>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="h-[62%] min-h-80 border-b border-border">
          {item ? <MiniModel item={item} features={listed?.features ?? []} shown={shown} onShown={onShown} /> : <Waiting text={itemError ? 'The part could not be read.' : 'Reading the part'} busy={itemLoading} />}
        </div>
        {/* The model first, then what the chat made (its bill of material), then what the model lights up now, the part's own figures and what it costs. */}
        <PartsList parts={parts ?? [part]} shown={part} onChoose={onChoose} />
        <ShownFeature shown={shown} onShown={onShown} />
        <ComponentInformation itemId={part.itemId} />
        {tabs.length > 0 && onOpenView && (
          <div role="tablist" aria-label="What the panel shows" className="sticky top-0 z-10 flex gap-1 overflow-x-auto border-b border-border bg-card px-4 py-2">
            <Tab chosen={view === null} onChoose={() => { onOpenView(null); }}>Cost</Tab>
            {tabs.map(entry => <Tab key={entry.id} chosen={view?.id === entry.id} onChoose={() => { onOpenView(entry.id); }}>{entry.title}</Tab>)}
          </div>
        )}
        {view && <GeneratedView view={view} stale={madeBefore(view, appliedRevision(item))} shown={shown} onShow={onShown} />}
        {!view && (mi ? <Cost mi={mi} detail={part.detail} /> : <div className="p-6"><Waiting text={tableLoading || itemLoading ? 'Reading the cost' : 'No cost to show yet.'} busy={tableLoading || itemLoading} /></div>)}
        {!view && item && (
          <div className="border-t border-border px-4 py-4">
            <h3 className={HEAD}>Costed with</h3>
            <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-2 text-sm xl:grid-cols-3">
              {miniInputs(item, regions).map(input => (
                <div key={input.label} className="min-w-0">
                  <dt className="text-xs text-muted-foreground">{input.label}</dt>
                  <dd className="break-words font-medium text-foreground">{input.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </div>
    </section>
  );
}

/** One of the panel's tabs: the applied cost, or a view the chat composed, by its title. */
function Tab({ chosen, onChoose, children }: { chosen: boolean; onChoose: () => void; children: React.ReactNode }) {
  return (
    <button type="button" role="tab" aria-selected={chosen} onClick={onChoose} title={typeof children === 'string' ? children : undefined}
      className={`max-w-56 shrink-0 truncate rounded-full px-3 py-1 text-sm font-medium transition-colors ${chosen ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-accent hover:text-foreground'}`}>
      {children}
    </button>
  );
}

function Waiting({ text, busy }: { text: string; busy: boolean }) {
  return (
    <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
      {busy && <Loader2 className="h-4 w-4 animate-spin" />} {text}
    </div>
  );
}

/** An operation's cycle in words: its time per part, and beside it one cycle of its machine when that makes several parts. */
function cycleWords(op: MiniOperation): string {
  if (op.cycleSec === null) return '';
  return op.machineCycleSec === null ? `cycle ${cycle(op.cycleSec)}` : `cycle ${cycle(op.cycleSec)} per part (${cycle(op.machineCycleSec)} per machine cycle)`;
}

/** The ex-works quote: the part cost, each addition of the factory the part is made in with its rate, and the price they add up to. */
function Quote({ quote, show }: { quote: MiniQuote; show: (value: number | null) => string }) {
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h3 className={HEAD}>Ex-works quote</h3>
        <p className="text-xs text-muted-foreground">{quote.factory} · {quote.own ? "your company's rates" : 'default rates'}</p>
      </div>
      <p className="mt-1 text-2xl font-semibold tabular-nums tracking-tight text-foreground">{show(quote.total)}</p>
      <ul className="mt-2 divide-y divide-border rounded-lg border border-border">
        <li className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
          <span className="font-medium text-foreground">Part cost</span>
          <span className="shrink-0 font-medium tabular-nums text-foreground">{show(quote.partCost)}</span>
        </li>
        {quote.lines.map(line => (
          <li key={line.key} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
            <div className="min-w-0">
              <p className="break-words font-medium text-foreground">{line.label}</p>
              <p className="break-words text-xs text-muted-foreground">{line.of}</p>
            </div>
            <span className="shrink-0 font-medium tabular-nums text-foreground">{show(line.amount)}</span>
          </li>
        ))}
        <li className="flex items-start justify-between gap-3 bg-muted/40 px-3 py-2 text-sm">
          <span className="font-semibold text-foreground">Ex-works quote</span>
          <span className="shrink-0 font-semibold tabular-nums text-foreground">{show(quote.total)}</span>
        </li>
      </ul>
    </div>
  );
}

/** The cost per part, what it is made of, the quote on it, and each operation, material and tool behind it, in the currency the part is shown in. */
function Cost({ mi, detail }: { mi: MiniMi; detail: string }) {
  const whole = mi.split.reduce((sum, part) => sum + part.value, 0);
  const show = (value: number | null): string => money(value, mi.display);
  const shownIn = currencyNote(mi.display);
  return (
    <div className="space-y-5 px-4 py-4">
      <div>
        <h3 className={HEAD}>Cost per part</h3>
        <p className="mt-1 text-3xl font-semibold tabular-nums tracking-tight text-foreground">{show(mi.total)}</p>
        {mi.total === null
          ? <p className="mt-1 flex items-start gap-1.5 text-sm text-muted-foreground"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" /> {mi.attention ?? (detail || 'No cost has been applied yet.')}</p>
          : mi.investment !== null && mi.investment > 0 && <p className="mt-0.5 text-sm text-muted-foreground">Tooling investment <span className="font-medium tabular-nums text-foreground">{show(mi.investment)}</span></p>}
        {whole > 0 && (
          <>
            <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={mi.split.map(s => `${s.label} ${show(s.value)}`).join(', ')}>
              {mi.split.map(s => <span key={s.key} className={TONE[s.key]} style={{ width: `${(s.value / whole) * 100}%` }} />)}
            </div>
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {mi.split.map(s => (
                <li key={s.key} className="flex items-center gap-1.5">
                  <span aria-hidden className={`h-2 w-2 rounded-full ${TONE[s.key]}`} />
                  <span className="text-muted-foreground">{s.label}</span>
                  <span className="font-medium tabular-nums text-foreground">{show(s.value)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
        {shownIn && <p className="mt-2 break-words text-xs text-muted-foreground">{shownIn}</p>}
      </div>

      {mi.quote && <Quote quote={mi.quote} show={show} />}

      {mi.operations.length > 0 && (
        <div>
          <h3 className={HEAD}>Operations</h3>
          <ul className="mt-2 divide-y divide-border rounded-lg border border-border">
            {mi.operations.map(op => (
              <li key={op.id} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="break-words font-medium text-foreground">{operationDisplayName(op.name)}</p>
                  <p className="break-words text-xs text-muted-foreground">{[op.machine, cycleWords(op)].filter(Boolean).join(' · ') || op.group}</p>
                  {op.phases.length > 0 && <p className="break-words text-xs text-muted-foreground">{op.phases.map(phase => `${phase.name} ${cycle(phase.seconds)}`).join(' · ')}</p>}
                  {op.attention && <p className="mt-0.5 flex items-start gap-1 text-xs text-muted-foreground"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-warning" /> {op.attention}</p>}
                </div>
                <span className="shrink-0 font-medium tabular-nums text-foreground">{show(op.cost)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {(mi.materials.length > 0 || mi.tooling.length > 0) && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          {mi.materials.length > 0 && (
            <div>
              <h3 className={HEAD}>Material</h3>
              <ul className="mt-2 space-y-1.5 text-sm">
                {mi.materials.map(m => (
                  <li key={m.id} className="flex items-start justify-between gap-3">
                    <span className="min-w-0 break-words text-foreground">{m.name}</span>
                    <span className="shrink-0 font-medium tabular-nums text-foreground">{show(m.cost)}</span>
                  </li>
                ))}
              </ul>
              {(mi.finishMassKg !== null || mi.materialUnitCost !== null) && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {/* The mass is the finished part's; the cost above is of the material bought for it (the stock, less what its scrap returns), so the two are named apart. */}
                  {[mi.finishMassKg !== null ? `Finished part ${mi.finishMassKg.toLocaleString('en-US', { maximumFractionDigits: 3 })} kg` : '', mi.materialUnitCost !== null ? `material at ${show(mi.materialUnitCost)} per kg` : ''].filter(Boolean).join(' · ')}
                </p>
              )}
            </div>
          )}
          {mi.tooling.length > 0 && (
            <div>
              <h3 className={HEAD}>Tooling</h3>
              <ul className="mt-2 space-y-1.5 text-sm">
                {mi.tooling.map(t => (
                  <li key={t.id}>
                    <div className="flex items-start justify-between gap-3">
                      <span className="min-w-0 break-words text-foreground">{t.name}</span>
                      <span className="shrink-0 font-medium tabular-nums text-foreground">{show(t.investment)}</span>
                    </div>
                    <p className="text-xs text-muted-foreground">{[t.perPart !== null ? `${show(t.perPart)} per part` : '', t.note ?? ''].filter(Boolean).join(' · ')}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
