'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Loader2, Pencil } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError } from '@/lib/api/client';
import {
  useClearFactoryQuoteRates,
  useFactoryQuoteRates,
  useSetFactoryQuoteRates,
  type FactoryQuoteRates,
} from '@/lib/api/hooks/useQuoteRates';
import {
  exWorksQuote,
  formatPct,
  readQuoteRates,
  sameQuoteRates,
  QUOTE_BASE_LABELS,
  QUOTE_LINES,
  type QuoteBases,
  type QuoteRates,
} from '@/lib/costing/ex-works-quote';
import { isOrganizationAdmin, useAuth } from '@/lib/providers/auth-context';
import { cn } from '@/lib/utils';

export interface QuoteDisplay {
  format: (amount: number) => string;
  formatUsd?: ((amount: number) => string) | undefined;
}

interface QuoteProps {
  factory: string;
  bases: QuoteBases | null;
  display: QuoteDisplay;
}

export function ExWorksQuoteHeadline({ factory, bases, display }: QuoteProps) {
  const { rates } = useFactoryQuoteRates(factory);
  if (!bases || !rates) return null;
  return (
    <p className="mt-1 text-xs text-muted-foreground tabular-nums">
      Ex-works quote{' '}
      <span className="font-semibold text-foreground">
        {display.format(exWorksQuote(bases, rates.rates).total)}
      </span>
    </p>
  );
}

export function ExWorksQuoteSection({
  factory,
  bases,
  display,
  partial = false,
}: QuoteProps & { partial?: boolean }) {
  const { rates: factoryRates, isLoading, error } = useFactoryQuoteRates(factory);
  const canEdit = isOrganizationAdmin(useAuth().user);
  const [editing, setEditing] = useState(false);
  const quote = bases && factoryRates ? exWorksQuote(bases, factoryRates.rates) : null;

  return (
    <section
      aria-label="Ex-works quote"
      className="mt-4 rounded-md border border-border bg-muted/20 px-3 pb-2.5 pt-2"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-xs font-bold uppercase tracking-widest text-muted-foreground">
            Ex-Works Quote
          </h3>
          {factoryRates && (
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
              {factoryRates.source === 'organization'
                ? "Your company's rates"
                : 'Default rates'}{' '}
              for{' '}
              <span className="font-medium text-foreground">{factoryRates.location}</span>
              {factoryRates.source === 'organization' && factoryRates.setBy
                ? ` · set by ${factoryRates.setBy}`
                : ''}
            </p>
          )}
        </div>
        {factoryRates && canEdit && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 shrink-0 gap-1 px-2 text-[11px]"
            onClick={() => {
              setEditing(true);
            }}
          >
            <Pencil className="h-3 w-3" /> Edit rates
          </Button>
        )}
      </div>

      {isLoading && (
        <p className="py-2 text-xs text-muted-foreground">Reading the quote rates…</p>
      )}
      {!isLoading && error && (
        <p className="py-2 text-xs text-destructive">
          {error instanceof ApiError
            ? error.message
            : 'The quote rates could not be read.'}
        </p>
      )}
      {!isLoading && !error && factoryRates === null && (
        <p className="py-2 text-xs text-amber-600 dark:text-amber-400">
          No quote rates are on file for {factory}, so there is no ex-works quote.
        </p>
      )}

      {factoryRates && (
        <>
          <div className="mt-2 space-y-1">
            <div className="flex items-baseline justify-between gap-3 text-xs">
              <span className="text-foreground">Part cost</span>
              <span className="shrink-0 tabular-nums text-foreground">
                {quote ? display.format(quote.partCost) : 'Not set'}
              </span>
            </div>
            {QUOTE_LINES.map(({ key, label, rate, base }) => {
              const line = quote?.lines.find((l) => l.key === key);
              return (
                <div
                  key={key}
                  className="flex items-baseline justify-between gap-3 text-xs"
                >
                  <span className="min-w-0 text-foreground">
                    {label}
                    <span className="ml-1.5 text-[11px] text-muted-foreground tabular-nums">
                      {formatPct(factoryRates.rates[rate])} of {QUOTE_BASE_LABELS[base]}
                      {line && base !== 'partCost'
                        ? ` ${display.format(line.baseAmount)}`
                        : ''}
                    </span>
                  </span>
                  <span className="shrink-0 tabular-nums text-foreground">
                    {line ? display.format(line.amount) : 'Not set'}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="mt-2 flex items-baseline justify-between border-t border-border pt-2">
            <span className="text-sm font-bold text-foreground">Ex-Works Quote</span>
            <div className="ml-4 shrink-0 text-right">
              <span
                className={cn(
                  'text-lg font-bold tabular-nums',
                  !quote
                    ? 'text-muted-foreground/30'
                    : partial
                      ? 'text-destructive'
                      : 'text-foreground',
                )}
              >
                {quote ? display.format(quote.total) : 'Not set'}
              </span>
              {quote && display.formatUsd && (
                <span className="ml-2 text-sm text-muted-foreground tabular-nums">
                  {display.formatUsd(quote.total)}
                </span>
              )}
            </div>
          </div>
          {!quote && (
            <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
              Apply a scenario to quote the part: the quote is its applied cost at these
              rates.
            </p>
          )}
          {quote && partial && (
            <p className="mt-1 text-[11px] text-destructive">
              Quoted on a partial total: an operation above is unresolved.
            </p>
          )}
          {!canEdit && (
            <p className="mt-1 text-[10px] text-muted-foreground/70">
              The rates are set per factory by your company&apos;s admins.
            </p>
          )}
        </>
      )}

      {factoryRates && editing && (
        <QuoteRatesDialog
          current={factoryRates}
          onClose={() => {
            setEditing(false);
          }}
        />
      )}
    </section>
  );
}

const draftsOf = (rates: QuoteRates): Record<keyof QuoteRates, string> =>
  Object.fromEntries(
    QUOTE_LINES.map(({ rate }) => [rate, String(rates[rate])]),
  ) as Record<keyof QuoteRates, string>;

function QuoteRatesDialog({
  current,
  onClose,
}: {
  current: FactoryQuoteRates;
  onClose: () => void;
}) {
  const [drafts, setDrafts] = useState(() => draftsOf(current.rates));
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const setRates = useSetFactoryQuoteRates();
  const clearRates = useClearFactoryQuoteRates();
  const busy = setRates.isPending || clearRates.isPending;
  useEffect(() => {
    setDrafts(draftsOf(current.rates));
  }, [current.rates]);

  const failed = (err: unknown, fallback: string) => {
    toast.error(err instanceof ApiError ? err.message : fallback);
  };
  const save = () => {
    const read = readQuoteRates(drafts);
    if ('error' in read) {
      setProblem(read.error);
      return;
    }
    if (reason.trim() === '') {
      setProblem('Say why the rates change: the reason is kept with them.');
      return;
    }
    if (sameQuoteRates(read.rates, current.rates)) {
      setProblem('These are the rates already on file.');
      return;
    }
    setProblem(null);
    setRates.mutate(
      { location: current.location, rates: read.rates, reason: reason.trim() },
      {
        onSuccess: () => {
          toast.success(`Quote rates for ${current.location} updated`);
          onClose();
        },
        onError: (err) => {
          failed(err, `Could not update the quote rates for ${current.location}`);
        },
      },
    );
  };
  const useDefault = () => {
    clearRates.mutate(
      { location: current.location },
      {
        onSuccess: () => {
          toast.success(`${current.location} is back on the default quote rates`);
          onClose();
        },
        onError: (err) => {
          failed(err, `Could not return ${current.location} to the default quote rates`);
        },
      },
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Quote rates for {current.location}</DialogTitle>
          <DialogDescription>
            These rates quote every part your company makes in {current.location}. Other
            companies and your other factories are not affected. Each change is kept with
            who made it and why.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          {QUOTE_LINES.map(({ label, rate, base }) => (
            <div key={rate} className="flex items-center gap-3">
              <Label htmlFor={`quote-rate-${rate}`} className="min-w-0 flex-1 text-xs">
                {label}
                <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">
                  % of {QUOTE_BASE_LABELS[base]}
                  {current.source === 'organization' &&
                  current.defaultRates[rate] !== current.rates[rate]
                    ? ` · default ${formatPct(current.defaultRates[rate])}`
                    : ''}
                </span>
              </Label>
              <Input
                id={`quote-rate-${rate}`}
                type="number"
                inputMode="decimal"
                min="0"
                max="100"
                step="any"
                value={drafts[rate]}
                onChange={(e) => {
                  setDrafts((prev) => ({ ...prev, [rate]: e.target.value }));
                  setProblem(null);
                }}
                className="h-8 w-24 text-right tabular-nums"
              />
            </div>
          ))}
          <div className="pt-1">
            <Label htmlFor="quote-rate-reason" className="text-xs">
              Reason
            </Label>
            <Input
              id="quote-rate-reason"
              placeholder="Required, e.g. FY rates approved by finance"
              maxLength={500}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setProblem(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !busy) save();
              }}
              className="mt-1 h-8 text-xs"
            />
          </div>
          {problem && (
            <p role="alert" className="text-xs text-destructive">
              {problem}
            </p>
          )}
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          {current.source === 'organization' ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={useDefault}
              disabled={busy}
            >
              {clearRates.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                'Use the default'
              )}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClose}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button type="button" size="sm" onClick={save} disabled={busy}>
              {setRates.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                'Save rates'
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
