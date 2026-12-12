/**
 * An operation's name as the screen shows it. The engine's own name for an operation is its identity (the process taxonomy, the calculator
 * and the reference tables are all keyed by it), so it is never renamed; only the words on the screen are. "End Machining" is the facing of a
 * turned part's two ends.
 */
const DISPLAY_NAMES: Readonly<Record<string, string>> = { 'End Machining': 'Facing' };

export function operationDisplayName(name: string): string;
export function operationDisplayName(name: string | null | undefined): string | null | undefined;
export function operationDisplayName(name: string | null | undefined): string | null | undefined {
  return name == null ? name : (DISPLAY_NAMES[name.trim()] ?? name);
}
