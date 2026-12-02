import { NotFoundException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { BelongsToModule, OptionalModuleGuard, parseDisabledModules } from './optional-module';

@BelongsToModule('vave')
class VaveController {}
class OtherController {}

const context = (cls: new () => unknown) => ({ getClass: () => cls }) as unknown as ExecutionContext;

describe('optional modules', () => {
  const original = process.env.DISABLED_MODULES;
  afterEach(() => {
    if (original === undefined) delete process.env.DISABLED_MODULES;
    else process.env.DISABLED_MODULES = original;
  });

  it('switches nothing off by default', () => {
    expect(parseDisabledModules(undefined).size).toBe(0);
    expect(parseDisabledModules(' ').size).toBe(0);
  });

  it('reads a comma-separated list and rejects unknown names', () => {
    expect([...parseDisabledModules('vave, vendors')]).toEqual(['vave', 'vendors']);
    expect(() => parseDisabledModules('vave,vaev')).toThrow('vaev');
  });

  it('answers 404 for a disabled module and lets everything else through', () => {
    process.env.DISABLED_MODULES = 'vave';
    const guard = new OptionalModuleGuard(new Reflector());
    expect(() => guard.canActivate(context(VaveController))).toThrow(NotFoundException);
    expect(guard.canActivate(context(OtherController))).toBe(true);
  });

  it('lets a tagged module through while it is enabled', () => {
    delete process.env.DISABLED_MODULES;
    expect(new OptionalModuleGuard(new Reflector()).canActivate(context(VaveController))).toBe(true);
  });
});
