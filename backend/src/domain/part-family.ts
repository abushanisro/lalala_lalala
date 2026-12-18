export const MACHINING_FAMILIES = ['milled', 'turned', 'mill_turn'] as const;
export type MachiningFamily = (typeof MACHINING_FAMILIES)[number];

export const TURNED_FAMILIES = ['turned', 'mill_turn'] as const;

export function isMachiningFamily(
  family: string | null | undefined,
): family is MachiningFamily {
  return (MACHINING_FAMILIES as readonly string[]).includes(family ?? '');
}

export function isTurnedFamily(family: string | null | undefined): boolean {
  return (TURNED_FAMILIES as readonly string[]).includes(family ?? '');
}
