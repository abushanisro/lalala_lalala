import {
  findRouteDataGaps,
  type RouteDataGapLine,
} from '../../../../../modules/bom-items/costing/shared/core/engine-kernel';

export function expectSetupContract(
  lines: readonly (RouteDataGapLine & { setupTimeSource?: string | null })[],
  setupOnFile: boolean,
  process: string,
): void {
  const line = lines.find((l) => l.process === process);
  if (!line)
    throw new Error(
      `no "${process}" line among ${lines.map((l) => l.process).join(', ')}`,
    );
  const setupGaps = findRouteDataGaps(lines).filter(
    (g) => g.process === process && /setup time/.test(g.reason),
  );
  if (setupOnFile) {
    expect(line.setupTimeMin).toBeGreaterThan(0);
    expect(line.setupTimeSource).toBe('machine');
    expect(setupGaps).toEqual([]);
  } else {
    expect(line.setupTimeMin == null).toBe(true);
    expect(setupGaps).toHaveLength(1);
  }
}
