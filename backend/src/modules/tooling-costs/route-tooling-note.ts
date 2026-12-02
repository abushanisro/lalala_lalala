/**
 * Marks a tooling record as written by an apply (the tool the applied route's cost engine priced): its `notes` start with this,
 * followed by the tool's stable key. The apply finds its own records by it, replaces those and never touches a tool a person
 * added. It is the engine's bookkeeping, not a reason a person gave: a page never shows it as one.
 */
export const ROUTE_TOOLING_NOTE_PREFIX = 'auto_fill_from_scenario:';

/** True for the notes of a tooling record an apply wrote. */
export const isRouteToolingNote = (notes: unknown): boolean => typeof notes === 'string' && notes.startsWith(ROUTE_TOOLING_NOTE_PREFIX);
