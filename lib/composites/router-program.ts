interface RouterProgramItem {
  scenarioOverrides?: Record<string, unknown> | null;
  featureGraph?: { summary?: unknown } | null;
}

export function hasCompositeRouterProgram(item: RouterProgramItem): boolean {
  if (item.scenarioOverrides?.processGroup !== 'Composites') return false;
  const summary = item.featureGraph?.summary as
    { compositeLaminate?: { router?: unknown } | null } | null | undefined;
  return summary?.compositeLaminate?.router != null;
}
