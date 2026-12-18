'use client';

import { useState } from 'react';

import { ChevronDown, ChevronRight } from '@/components/ui/icons';
import { useMHRReferenceDetail } from '@/lib/api/hooks/useMHR';
import { cn } from '@/lib/utils';
import { groupMachineLibraryDetail } from '@/lib/utils/machineLibraryDetail';

export interface MachineSpecPanelProps {
  mhrId: string | null | undefined;
  machineName?: string | null;
  alreadyShown?: Record<string, number | string | undefined>;
  defaultOpen?: boolean;
}

export function MachineSpecPanel({
  mhrId,
  machineName,
  alreadyShown,
  defaultOpen = false,
}: MachineSpecPanelProps) {
  const [open, setOpen] = useState(defaultOpen);

  const { data, isLoading, error } = useMHRReferenceDetail(mhrId, {
    enabled: open && !!mhrId,
  });

  const groups = open
    ? groupMachineLibraryDetail(data?.raw, alreadyShown, { includeCoreFields: true })
    : [];
  const fieldCount = groups.reduce((n, g) => n + g.entries.length, 0);

  if (!mhrId) {
    return (
      <p className="pl-[26px] text-[11px] italic text-muted-foreground/60">
        No machine linked to this line — no specification to show.
      </p>
    );
  }

  return (
    <div className="pl-[26px]">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
        }}
        aria-expanded={open}
        className="flex min-h-6 items-center gap-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        {open ? (
          <ChevronDown className="h-3 w-3" />
        ) : (
          <ChevronRight className="h-3 w-3" />
        )}
        Machine specification
        {open && fieldCount > 0 && (
          <span className="font-normal text-muted-foreground/60">
            · {fieldCount} fields
          </span>
        )}
      </button>

      {open && (
        <div className="mt-1.5 space-y-2">
          {isLoading && (
            <p className="text-[11px] text-muted-foreground/60">
              Loading machine specification…
            </p>
          )}

          {!isLoading && !error && data && !data.found && (
            <p className="text-[11px] leading-snug text-amber-500/90">
              No staged machine-library record matches {machineName ?? 'this machine'}, so
              only the rate on file is known for it.
            </p>
          )}

          {!isLoading && Boolean(error) && (
            <p className="text-[11px] text-red-400/90">
              Machine specification could not be loaded.
            </p>
          )}

          {data?.found && data.sourceKey && (
            <p className="text-[10px] text-muted-foreground/60">
              Source: <span className="font-mono">{data.sourceKey}</span>
            </p>
          )}

          {groups.map((group) => (
            <div key={group.title}>
              <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/70">
                {group.title}
              </div>
              <dl className="grid grid-cols-1 gap-x-4 gap-y-0.5 sm:grid-cols-2">
                {group.entries.map((entry) => (
                  <div
                    key={entry.key}
                    className={cn(
                      'flex items-baseline justify-between gap-2 border-b border-dashed border-border/30 py-0.5',
                    )}
                  >
                    <dt
                      className="truncate text-[11px] text-muted-foreground"
                      title={entry.key}
                    >
                      {entry.label}
                    </dt>
                    <dd className="shrink-0 text-[11px] tabular-nums">{entry.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
