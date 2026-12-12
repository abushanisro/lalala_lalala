/**
 * The one look of every field in the Cost Guide's Scenario tab: a select, a text or a number input. Quiet until used, then the
 * brand's teal ring. Kept in one place so the fields of the tab cannot drift apart.
 */
export const SCENARIO_FIELD_CLASS = [
  'h-8 w-full min-w-0 rounded-md border border-input bg-background px-2.5 text-xs text-foreground',
  'transition-colors placeholder:text-muted-foreground/60 hover:border-foreground/25',
  'focus-visible:outline-hidden focus-visible:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/20',
  'disabled:cursor-not-allowed disabled:opacity-50',
].join(' ');

/** The small label over or beside a field. */
export const SCENARIO_LABEL_CLASS = 'text-[11px] font-medium text-muted-foreground';

/** A line of help under a field. */
export const SCENARIO_HINT_CLASS = 'text-[11px] leading-snug text-muted-foreground';
