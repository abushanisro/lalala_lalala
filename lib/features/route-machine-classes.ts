import { type RouteResultDto } from '@/lib/api/hooks/useBOMItems';

export const IM_MACHINE_CLASSES = new Set([
  'injection_molding',
  'compression_molding',
  'reaction_injection_molding',
  'structural_foam_molding',
  'assembly_molding_insert_injection_molding',
  'assembly_plastic_molding_multi_shot_molding',
]);

export function cuttingMachineClassesFromRoutes(
  routes: Pick<RouteResultDto, 'processLines'>[],
): Set<string> {
  if (routes.length === 0) return new Set();
  const classSets = routes.map((r) => new Set(r.processLines.map((l) => l.machineClass)));
  const shared = new Set(
    [...classSets[0]!].filter((cls) => classSets.every((s) => s.has(cls))),
  );
  const cutting = new Set<string>();
  for (const s of classSets) for (const cls of s) if (!shared.has(cls)) cutting.add(cls);
  return cutting;
}

export function cuttingMachineClassToRouteId(
  routes: Pick<RouteResultDto, 'routeId' | 'processLines'>[],
): Record<string, string> {
  const cuttingClasses = cuttingMachineClassesFromRoutes(routes);
  const map: Record<string, string> = {};
  for (const r of routes) {
    const cuttingLine = r.processLines.find((l) => cuttingClasses.has(l.machineClass));
    if (cuttingLine) map[cuttingLine.machineClass] = r.routeId;
  }
  return map;
}

export const REAL_PROCESS_ORDER = [
  'Laser Cutting',
  'Turret Punching',
  'Waterjet Cutting',
  'Hole Extrusion (Burring)',
  'Tapping',
  'Press Brake',
  'Deburring',
  'Counterboring',
  'Countersinking',
  'PEM Insertion',
  'Reaming',
  'CMM Inspection',
  'Surface Treatment',
];

export function orderingWarnings(orderedProcesses: string[]): Record<string, string> {
  const warnings: Record<string, string> = {};
  for (let i = 0; i < orderedProcesses.length; i++) {
    const p = orderedProcesses[i]!;
    const pIdx = REAL_PROCESS_ORDER.indexOf(p);
    if (pIdx < 0) continue;
    for (let j = 0; j < i; j++) {
      const q = orderedProcesses[j]!;
      const qIdx = REAL_PROCESS_ORDER.indexOf(q);
      if (qIdx > pIdx) {
        warnings[p] = `Typically performed before ${q}`;
        break;
      }
    }
  }
  return warnings;
}
