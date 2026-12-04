import { describe, expect, it } from 'vitest'

import { RIGHT_TABS, isRightTabShown, rightTabsFor } from '@/lib/features/mi-right-tabs'
import { parseDisabledModules } from '@/lib/features/modules'

// The Vendors tab of the Manufacturing Intelligence page calls the vendor, RFQ and supplier APIs. Where the vendors module is switched
// off those answer 404, so the tab, its panel and the shortcut to it must not be there at all.
describe('the right-hand tabs of the Manufacturing Intelligence page', () => {
  it('are all shown when no module is switched off: the list is what it always was', () => {
    expect(rightTabsFor(new Set()).map((t) => t.label)).toEqual(['Cost', 'CAM', 'Summary', 'Validation', 'Sustain', 'Detail', 'Invest', 'Vendors'])
    expect(rightTabsFor(new Set())).toEqual([...RIGHT_TABS])
    expect(isRightTabShown('vendor_network', new Set())).toBe(true)
  })

  it('have no Vendors tab where the vendors module is switched off; every other tab stays, in order', () => {
    const off = parseDisabledModules('vendors')
    expect(rightTabsFor(off).map((t) => t.key)).toEqual(['cost', 'cam', 'part_summary', 'design_guidance', 'sustainability', 'detail', 'investment'])
    expect(isRightTabShown('vendor_network', off)).toBe(false)
    expect(isRightTabShown('cost', off)).toBe(true)
  })

  it('keep the Vendors tab when another module is switched off', () => {
    const off = parseDisabledModules('vave, quality-control, supplier-evaluation')
    expect(isRightTabShown('vendor_network', off)).toBe(true)
    expect(rightTabsFor(off)).toHaveLength(RIGHT_TABS.length)
  })
})
