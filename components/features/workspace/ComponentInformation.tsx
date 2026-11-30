'use client';

import { Loader2 } from '@/components/ui/icons';
import { type PartSummary, usePartSummary } from '@/lib/api/hooks/useBOMItems';
import { NO_FIGURE, componentInformation } from '@/lib/workspace/component-information';

/**
 * The figures, each under its name. The columns come from the width the preview is given (it sits in a pane the person resizes), so
 * they go four, three or two across and no name or value is ever cut.
 */
export function ComponentInformationView({ component }: { component: PartSummary['component'] }) {
  return (
    <dl className="mt-2 grid gap-x-6 gap-y-2 text-sm [grid-template-columns:repeat(auto-fit,minmax(min(100%,9rem),1fr))]">
      {componentInformation(component).map(figure => (
        <div key={figure.label} className="min-w-0">
          <dt className="break-words text-xs text-muted-foreground">{figure.label}</dt>
          <dd className={`break-words font-medium tabular-nums ${figure.value === NO_FIGURE ? 'text-muted-foreground' : 'text-foreground'}`}>{figure.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The part's Component Information in the preview beside the chat: its rough and finish mass, its length, width and height, its
 * surface area and its volume. The same part summary as the Summary tab of the full page, so the figures are the same in both; it is
 * read again when the chat changes the part.
 */
export function ComponentInformation({ itemId }: { itemId: string }) {
  const { data, error } = usePartSummary(itemId);
  return (
    <div className="border-b border-border px-4 py-3">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Component Information</h3>
      {data
        ? <ComponentInformationView component={data.component} />
        : (
          <p className="mt-2 flex items-center gap-2 text-sm text-muted-foreground" role={error ? 'alert' : 'status'}>
            {!error && <Loader2 className="h-4 w-4 animate-spin" />}
            {error ? 'The component information could not be read.' : 'Reading the component information'}
          </p>
        )}
    </div>
  );
}
