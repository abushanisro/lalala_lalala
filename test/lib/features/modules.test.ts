import { describe, expect, it } from 'vitest'

import { disabledModuleOfPath, isModuleEnabled, isProcessGroupInScope, parseDisabledModules } from '@/lib/features/modules'

describe('optional modules', () => {
  const off = parseDisabledModules('vave, vendors, quality-control, supplier-nomination')

  it('switches nothing off by default and rejects unknown names', () => {
    expect(parseDisabledModules(undefined).size).toBe(0)
    expect(() => parseDisabledModules('vave,vaev')).toThrow('vaev')
  })

  it('finds the disabled module of a page or Next API path', () => {
    expect(disabledModuleOfPath('/vave', off)).toBe('vave')
    expect(disabledModuleOfPath('/vendors/123', off)).toBe('vendors')
    expect(disabledModuleOfPath('/api/vave/ai', off)).toBe('vave')
    expect(disabledModuleOfPath('/projects/p1/quality-control', off)).toBe('quality-control')
    expect(disabledModuleOfPath('/projects/p1/supplier-nomination', off)).toBe('supplier-nomination')
    expect(disabledModuleOfPath('/supplier-nominations', off)).toBe('supplier-nomination')
  })

  it('leaves everything else alone', () => {
    expect(disabledModuleOfPath('/projects/p1/bom', off)).toBeNull()
    expect(disabledModuleOfPath('/benchmarks', off)).toBeNull()
    expect(disabledModuleOfPath('/', off)).toBeNull()
    expect(disabledModuleOfPath('/vave', new Set())).toBeNull()
    expect(isModuleEnabled('vave', off)).toBe(false)
    expect(isModuleEnabled('benchmarks', off)).toBe(true)
  })
})

describe('process group scope', () => {
  it('shows every group when no scope is set', () => {
    expect(isProcessGroupInScope('Sheet Metal', [])).toBe(true)
  })

  it('shows only the scoped groups', () => {
    expect(isProcessGroupInScope('Machining', ['Machining', 'Forging'])).toBe(true)
    expect(isProcessGroupInScope('Forging', ['Machining', 'Forging'])).toBe(true)
    expect(isProcessGroupInScope('Sheet Metal', ['Machining', 'Forging'])).toBe(false)
    expect(isProcessGroupInScope(undefined, ['Machining'])).toBe(false)
  })
})
