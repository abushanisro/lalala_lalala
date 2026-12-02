/**
 * Optional modules a deployment may switch off (NEXT_PUBLIC_DISABLED_MODULES, comma separated; unset = all on). The backend keeps the same
 * list (backend/src/common/modules/optional-module.ts) and answers 404 for them, so hiding them here is only the visible half.
 *
 * `calculators` hides the Calculators page only. Its API stays: the cost dialogs of the Manufacturing Intelligence page run on it.
 */
export const OPTIONAL_MODULES = [
  'benchmarks',
  'vave',
  'vendors',
  'supplier-evaluation',
  'supplier-nomination',
  'production-planning',
  'quality-control',
  'project-reports',
  'database-viewer',
  'calculators',
] as const
export type OptionalModule = (typeof OPTIONAL_MODULES)[number]

/** A module's own pages: /<segment>/... */
const TOP_LEVEL_PAGES: Record<string, OptionalModule> = {
  benchmarks: 'benchmarks',
  vave: 'vave',
  vendors: 'vendors',
  calculators: 'calculators',
  'supplier-evaluation': 'supplier-evaluation',
  'supplier-nominations': 'supplier-nomination',
  'production-planning': 'production-planning',
  'database-viewer': 'database-viewer',
}

/** A module's pages inside a project: /projects/<id>/<segment>/... Requests for quotation belong to supplier evaluation, as in the backend. */
const PROJECT_PAGES: Record<string, OptionalModule> = {
  'supplier-evaluation': 'supplier-evaluation',
  rfq: 'supplier-evaluation',
  'supplier-nomination': 'supplier-nomination',
  'production-planning': 'production-planning',
  'quality-control': 'quality-control',
  reports: 'project-reports',
}

/**
 * The app's own API routes (app/api/<segment>) that serve one module only. /api/vave/drawing-analysis is deliberately not here: despite
 * its path it is how the BOM item dialog reads a drawing, with or without the VAVE module.
 */
const OWN_API_ROUTES: Record<string, OptionalModule> = {
  'extract-inspection-table': 'quality-control',
  'extract-dimensions': 'quality-control',
  'pdf-to-image': 'quality-control',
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

/** The disabled module a page or Next API path belongs to (/vave, /projects/<id>/quality-control, /api/pdf-to-image), or null. */
export function disabledModuleOfPath(pathname: string, off: ReadonlySet<OptionalModule> = disabled): OptionalModule | null {
  if (off.size === 0) return null
  const [first, second, third] = pathname.split('/').filter(Boolean)
  const owner = first === 'projects' ? (third ? PROJECT_PAGES[third] : undefined)
    : first === 'api' ? (second ? OWN_API_ROUTES[second] : undefined)
      : first ? TOP_LEVEL_PAGES[first] : undefined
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
