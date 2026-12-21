interface RouterProgramItem {
  scenarioOverrides?: Record<string, unknown> | null;
  featureGraph?: { summary?: unknown } | null;
}

export function costedAsComposites(item: RouterProgramItem): boolean {
  return item.scenarioOverrides?.processGroup === 'Composites';
}

export function hasCompositeRouterProgram(item: RouterProgramItem): boolean {
  if (!costedAsComposites(item)) return false;
  const summary = item.featureGraph?.summary as
    { compositeLaminate?: { router?: unknown } | null } | null | undefined;
  return summary?.compositeLaminate?.router != null;
}
