import { CanActivate, ExecutionContext, Injectable, NotFoundException, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

/**
 * The modules a deployment may switch off (DISABLED_MODULES). The frontend keeps the same list in lib/features/modules.ts, and a test
 * holds the two equal. `database-viewer` and `calculators` are pages only: no controller carries them (the calculators API serves the
 * cost dialogs of the kept pages), but one setting names both sides' modules, so they are known here too.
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
] as const;
export type OptionalModule = (typeof OPTIONAL_MODULES)[number];

const KEY = 'optionalModule';

/**
 * Marks a controller, or one route of a controller that otherwise stays, as belonging to an optional module: it answers 404 when that
 * module is disabled. A route's own mark wins over its controller's.
 */
export const BelongsToModule = (name: OptionalModule) => SetMetadata(KEY, name);

/** The modules switched off by a comma-separated list. An unknown name throws, so a typo fails at boot instead of leaving a module on. */
export function parseDisabledModules(raw: string | undefined): ReadonlySet<OptionalModule> {
  const names = (raw ?? '').split(',').map((n) => n.trim()).filter(Boolean);
  const unknown = names.filter((n) => !(OPTIONAL_MODULES as readonly string[]).includes(n));
  if (unknown.length > 0) throw new Error(`DISABLED_MODULES names unknown modules: ${unknown.join(', ')}. Known: ${OPTIONAL_MODULES.join(', ')}`);
  return new Set(names as OptionalModule[]);
}

/** Registered first, so a disabled module looks absent (404) to everyone, signed in or not. */
@Injectable()
export class OptionalModuleGuard implements CanActivate {
  private readonly disabled = parseDisabledModules(process.env.DISABLED_MODULES);

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const module = this.reflector.getAllAndOverride<OptionalModule | undefined>(KEY, [context.getHandler(), context.getClass()]);
    if (module && this.disabled.has(module)) throw new NotFoundException();
    return true;
  }
}
