// What the dashboard's readiness score and module list take from the deployment's module switches (lib/features/modules.ts): a
// deployment with the vendors module switched off has no vendors to count and no page to link to.
import { OPTIONAL_MODULES, isModuleEnabled, type OptionalModule } from '@/lib/features/modules'

export interface ResourceCounts {
  vendors: number
  rawMaterials: number
  machines: number
  labourRates: number
}

/**
 * The master-data part of the readiness score, out of 30: whether each kind of resource is on file. With vendors it is what it always
 * was (vendors 8, raw materials 8, machines 7, labour rates 7). Where the vendors module is switched off, the three kinds that remain
 * share the 30 equally, so such a deployment can still reach a full score.
 */
export function resourceReadiness(counts: ResourceCounts, off?: ReadonlySet<OptionalModule>): number {
  const has = (n: number, points: number) => (n > 0 ? points : 0)
  if (isModuleEnabled('vendors', off)) {
    return Math.min(30, has(counts.vendors, 8) + has(counts.rawMaterials, 8) + has(counts.machines, 7) + has(counts.labourRates, 7))
  }
  return has(counts.rawMaterials, 10) + has(counts.machines, 10) + has(counts.labourRates, 10)
}

/** The dashboard's module rows this deployment offers: a row whose id names a switched-off module is left out. */
export function offeredModules<T extends { id: string }>(modules: readonly T[], off?: ReadonlySet<OptionalModule>): T[] {
  const optional = OPTIONAL_MODULES as readonly string[]
  return modules.filter((m) => !optional.includes(m.id) || isModuleEnabled(m.id as OptionalModule, off))
}
