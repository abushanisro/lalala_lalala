/**
 * Optional modules a deployment may switch off (NEXT_PUBLIC_DISABLED_MODULES, comma separated; unset = all on). The backend keeps the same
 * list (backend/src/common/modules/optional-module.ts) and answers 404 for them, so hiding them here is only the visible half.
 */
export const OPTIONAL_MODULES = [
  'benchmarks',
  'vave',
  'vendors',
  'supplier-evaluation',
  'supplier-nomination',
  'production-planning',
  'quality-control',
  'calculators',
] as const
export type OptionalModule = (typeof OPTIONAL_MODULES)[number]

const BY_SEGMENT: Record<string, OptionalModule> = {
  benchmarks: 'benchmarks',
  vave: 'vave',
  vendors: 'vendors',
  calculators: 'calculators',
  'supplier-evaluation': 'supplier-evaluation',
  'supplier-nomination': 'supplier-nomination',
  'supplier-nominations': 'supplier-nomination',
  'production-planning': 'production-planning',
  'quality-control': 'quality-control',
}

/** The modules switched off by a comma-separated list. An unknown name throws, so a typo fails the build instead of leaving a module on. */
export function parseDisabledModules(raw: string | undefined): ReadonlySet<OptionalModule> {
  const names = (raw ?? '').split(',').map((n) => n.trim()).filter(Boolean)
  const unknown = names.filter((n) => !(OPTIONAL_MODULES as readonly string[]).includes(n))
  if (unknown.length > 0) throw new Error(`NEXT_PUBLIC_DISABLED_MODULES names unknown modules: ${unknown.join(', ')}`)
  return new Set(names as OptionalModule[])
}

const disabled = parseDisabledModules(process.env.NEXT_PUBLIC_DISABLED_MODULES)

export function isModuleEnabled(module: OptionalModule, off: ReadonlySet<OptionalModule> = disabled): boolean {
  return !off.has(module)
}

/** The disabled module a page or Next API path belongs to (/vave, /projects/<id>/quality-control, /api/vave), or null. */
export function disabledModuleOfPath(pathname: string, off: ReadonlySet<OptionalModule> = disabled): OptionalModule | null {
  if (off.size === 0) return null
  const [first, second, third] = pathname.split('/').filter(Boolean)
  const segment = first === 'projects' ? third : first === 'api' ? second : first
  const owner = segment ? BY_SEGMENT[segment] : undefined
  return owner && off.has(owner) ? owner : null
}

/**
 * The process groups Master Data shows (NEXT_PUBLIC_PROCESS_GROUPS, comma separated, e.g. "Machining,Forging"). Unset = every group.
 * A display scope for a customer who uses only some families, not a security boundary: the reference data is the same for everyone.
 */
export const SCOPED_PROCESS_GROUPS: readonly string[] = (process.env.NEXT_PUBLIC_PROCESS_GROUPS ?? '')
  .split(',')
  .map((g) => g.trim())
  .filter(Boolean)

export function isProcessGroupInScope(group: string | null | undefined, scope: readonly string[] = SCOPED_PROCESS_GROUPS): boolean {
  return scope.length === 0 || (group != null && scope.includes(group))
}
