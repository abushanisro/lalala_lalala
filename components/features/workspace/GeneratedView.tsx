'use client';

import { AlertTriangle, CheckCircle2, ExternalLink, Info, Sparkles } from '@/components/ui/icons';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { USD_DISPLAY, money } from '@/lib/workspace/mini-mi';
import { minutes, viewSummary, type RouteCost, type StudioView, type Tone, type ViewBlock, type ViewEntry } from '@/lib/workspace/view';

const HEAD = 'text-xs font-semibold uppercase tracking-wider text-muted-foreground';
const TONES: Record<Tone, { box: string; icon: typeof Info; tint: string }> = {
  info: { box: 'border-border bg-muted/40', icon: Info, tint: 'text-info' },
  warning: { box: 'border-warning/40 bg-warning/10', icon: AlertTriangle, tint: 'text-warning' },
  success: { box: 'border-success/40 bg-success/10', icon: CheckCircle2, tint: 'text-success' },
};

/** Money of a block the application filled: already in the block's own currency, written as the panel writes money. */
const shower = (symbol: string) => (value: number | null): string => money(value, { ...USD_DISPLAY, symbol });

function Verdict({ route }: { route: RouteCost }) {
  return route.canMake
    ? <span className="inline-flex items-center gap-1 rounded-full bg-success/10 px-2 py-0.5 text-xs font-medium text-success"><CheckCircle2 className="h-3.5 w-3.5" /> Can make the part</span>
    : <span className="inline-flex items-center gap-1 rounded-full bg-warning/10 px-2 py-0.5 text-xs font-medium text-warning"><AlertTriangle className="h-3.5 w-3.5" /> Cannot make the part</span>;
}

function Marks({ route }: { route: RouteCost }) {
  return (
    <>
      {route.applied && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">Applied</span>}
      {route.recommended && <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">Recommended</span>}
    </>
  );
}

/** One route in full, as the cost engines price it: the verdict, what they say against it, its cost, cycle, operations and tooling. */
function Route({ route, symbol }: { route: RouteCost; symbol: string }) {
  const show = shower(symbol);
  const figures: [string, string, string][] = [
    ['Cost per part', show(route.costPerPart), 'without tooling'],
    ...(route.costPerPartWithTooling !== null ? [['With tooling', show(route.costPerPartWithTooling), 'per part'] as [string, string, string]] : []),
    ['Cycle', minutes(route.cycleMinutes), route.setups !== null ? `${route.setups} ${route.setups === 1 ? 'setup' : 'setups'}` : 'per part'],
  ];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="break-words text-base font-semibold text-foreground">{route.name}</p>
        <Verdict route={route} />
        <Marks route={route} />
      </div>
      {(route.notes.length > 0 || !route.fullyCosted) && (
        <ul className={`space-y-1 rounded-lg border px-3 py-2 text-sm ${route.canMake ? TONES.info.box : TONES.warning.box}`}>
          {route.notes.map(note => <li key={note} className="flex items-start gap-1.5 text-foreground"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" /> <span className="min-w-0 break-words">{note}</span></li>)}
          {!route.fullyCosted && <li className="flex items-start gap-1.5 text-foreground"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" /> The cost is not whole: an operation has no rate or time on file.</li>}
        </ul>
      )}
      <dl className="grid grid-cols-2 gap-3 xl:grid-cols-3">
        {figures.map(([label, value, note]) => (
          <div key={label} className="min-w-0 rounded-lg border border-border px-3 py-2">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="break-words text-xl font-semibold tabular-nums tracking-tight text-foreground">{value}</dd>
            <dd className="text-xs text-muted-foreground">{note}</dd>
          </div>
        ))}
      </dl>
      {route.operations.length > 0 && (
        <div>
          <h4 className={HEAD}>Operations</h4>
          <ul className="mt-2 divide-y divide-border rounded-lg border border-border">
            {route.operations.map((op, index) => (
              <li key={`${index}:${op.name}`} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="break-words font-medium text-foreground">{op.name}</p>
                  <p className="break-words text-xs text-muted-foreground">
                    {[op.group, op.cycleMinutes !== null ? `cycle ${minutes(op.cycleMinutes)}` : '', op.setup !== null && op.setup !== 0 ? `setup ${show(op.setup)}` : '', op.run !== null ? `run ${show(op.run)}` : ''].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <span className="shrink-0 font-medium tabular-nums text-foreground">{show(op.cost)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-sm xl:grid-cols-2">
        {route.material !== null && <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">Material</dt><dd className="font-medium tabular-nums text-foreground">{show(route.material)}</dd></div>}
        {route.process !== null && <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">Process</dt><dd className="font-medium tabular-nums text-foreground">{show(route.process)}</dd></div>}
        {route.toolingInvestment !== null && (
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-muted-foreground">Tooling investment</dt>
            <dd className="font-medium tabular-nums text-foreground">{show(route.toolingInvestment)}{route.toolingPerPart !== null ? <span className="font-normal text-muted-foreground"> · {show(route.toolingPerPart)} per part</span> : null}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}

/** All the part's routes side by side: which can make it, what each costs without tooling, and its cycle. The bar is its cost's share of the dearest. */
function Routes({ routes, symbol }: { routes: RouteCost[]; symbol: string }) {
  const show = shower(symbol);
  const dearest = Math.max(0, ...routes.map(route => route.costPerPart ?? 0));
  return (
    <ul className="divide-y divide-border rounded-lg border border-border">
      {routes.map(route => (
        <li key={route.id} className="space-y-1.5 px-3 py-2.5 text-sm">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <p className="break-words font-medium text-foreground">{route.name}</p>
              <Marks route={route} />
              {!route.canMake && <Verdict route={route} />}
            </div>
            <span className="shrink-0 font-semibold tabular-nums text-foreground">{show(route.costPerPart)}</span>
          </div>
          {route.costPerPart !== null && dearest > 0 && (
            <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
              <span className={`block h-full rounded-full ${route.canMake ? 'bg-chart-2' : 'bg-muted-foreground/40'}`} style={{ width: `${(route.costPerPart / dearest) * 100}%` }} />
            </div>
          )}
          <p className="break-words text-xs text-muted-foreground">
            {[`cycle ${minutes(route.cycleMinutes)}`, route.costPerPartWithTooling !== null ? `${show(route.costPerPartWithTooling)} with tooling` : '', route.notes[0] ?? ''].filter(Boolean).join(' · ')}
          </p>
        </li>
      ))}
    </ul>
  );
}

function Block({ block }: { block: ViewBlock }) {
  if (block.kind === 'text') return <p className="whitespace-pre-wrap break-words text-sm text-foreground">{block.text}</p>;
  if (block.kind === 'callout') {
    const tone = TONES[block.tone], Icon = tone.icon;
    return (
      <p className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm text-foreground ${tone.box}`} role={block.tone === 'warning' ? 'alert' : 'note'}>
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${tone.tint}`} /> <span className="min-w-0 whitespace-pre-wrap break-words">{block.text}</span>
      </p>
    );
  }
  if (block.kind === 'metrics') {
    return (
      <dl className="grid grid-cols-2 gap-3 xl:grid-cols-3">
        {block.items.map((item, index) => (
          <div key={`${index}:${item.label}`} className="min-w-0 rounded-lg border border-border px-3 py-2">
            <dt className="break-words text-xs text-muted-foreground">{item.label}</dt>
            <dd className="break-words text-xl font-semibold tabular-nums tracking-tight text-foreground">{item.value}</dd>
            {item.note && <dd className="break-words text-xs text-muted-foreground">{item.note}</dd>}
          </div>
        ))}
      </dl>
    );
  }
  if (block.kind === 'bars') {
    return (
      <div>
        {block.title && <h4 className={HEAD}>{block.title}</h4>}
        <ul className="mt-2 space-y-2.5">
          {block.items.map((item, index) => (
            <li key={`${index}:${item.label}`} className="text-sm">
              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 break-words text-foreground">{item.label}</span>
                <span className="shrink-0 font-medium tabular-nums text-foreground">{item.value}</span>
              </div>
              <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
                <span className="block h-full rounded-full bg-chart-2" style={{ width: `${Math.max(0, Math.min(1, item.share)) * 100}%` }} />
              </div>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  if (block.kind === 'table') {
    return (
      <div>
        {block.title && <h4 className={HEAD}>{block.title}</h4>}
        <div className="mt-2 overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader><TableRow>{block.columns.map((column, c) => <TableHead key={c} className="text-xs">{column}</TableHead>)}</TableRow></TableHeader>
            <TableBody>
              {block.rows.map((row, r) => (
                <TableRow key={r}>{block.columns.map((_, c) => <TableCell key={c} className={`align-top text-sm ${c === 0 ? 'font-medium text-foreground' : 'tabular-nums text-foreground'}`}>{row[c] ?? ''}</TableCell>)}</TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
    );
  }
  if (block.kind === 'route') return <Route route={block.route} symbol={block.symbol} />;
  return <Routes routes={block.routes} symbol={block.symbol} />;
}

/**
 * A view the chat composed for the panel: its blocks, top to bottom, drawn as data. `stale`: the part's cost was applied again since
 * the view was made, so its figures are of before, and it says so.
 */
export function GeneratedView({ view, stale }: { view: StudioView; stale: boolean }) {
  return (
    <div className="space-y-5 px-4 py-4" aria-label={view.title}>
      <div>
        <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground"><Sparkles className="h-3.5 w-3.5 text-primary" /> Made by the chat</p>
        <h3 className="mt-1 break-words text-lg font-semibold tracking-tight text-foreground">{view.title}</h3>
        {stale && (
          <p className="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" /> The part was costed again since this was made: these figures are of before. Ask again to see it as it is now.
          </p>
        )}
      </div>
      {view.blocks.map((block, index) => <Block key={`${index}:${block.kind}`} block={block} />)}
    </div>
  );
}

/** A view in the chat, where it was made: a card that opens it in the panel beside the chat again. */
export function ViewCard({ entry, open, onOpen }: { entry: ViewEntry; open: boolean; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} aria-pressed={open} title="Show it in the panel beside the chat"
      className={`flex w-full max-w-md items-center gap-3 rounded-xl border px-4 py-3 text-left transition-colors hover:bg-accent/50 ${open ? 'border-primary/50 bg-primary/5' : 'border-border bg-card'}`}>
      <Sparkles className="h-5 w-5 shrink-0 text-primary" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block break-words text-sm font-medium text-foreground">{entry.title}</span>
        <span className="block break-words text-xs text-muted-foreground">In the panel · {viewSummary(entry.blocks)}</span>
      </span>
      <ExternalLink className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  );
}
