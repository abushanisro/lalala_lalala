'use client';

import { Button } from '@/components/ui/button';
import { Loader2 } from '@/components/ui/icons';

export function RemovedOperations({
  operations,
  busy,
  onRestore,
}: {
  operations: readonly string[];
  busy: string | null;
  onRestore: (operation: string) => void;
}) {
  if (operations.length === 0) return null;
  return (
    <section
      aria-label="Removed operations"
      className="border-b border-border/40 px-3 py-2"
    >
      <h4 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        Removed from the cost
      </h4>
      <ul className="mt-1 space-y-0.5">
        {operations.map((operation) => (
          <li key={operation} className="flex items-center justify-between gap-2 text-xs">
            <span
              className="min-w-0 truncate text-muted-foreground line-through"
              title={operation}
            >
              {operation}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 shrink-0 gap-1 px-2 text-[11px]"
              disabled={busy !== null}
              onClick={() => {
                onRestore(operation);
              }}
            >
              {busy === operation && (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
              )}
              Restore<span className="sr-only"> {operation}</span>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
