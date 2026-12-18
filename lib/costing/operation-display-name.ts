const DISPLAY_NAMES: Readonly<Record<string, string>> = { 'End Machining': 'Facing' };

export function operationDisplayName(name: string): string;
export function operationDisplayName(
  name: string | null | undefined,
): string | null | undefined;
export function operationDisplayName(
  name: string | null | undefined,
): string | null | undefined {
  return name == null ? name : (DISPLAY_NAMES[name.trim()] ?? name);
}
