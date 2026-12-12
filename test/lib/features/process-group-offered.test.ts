import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { isProcessGroupOffered, processGroupOptionsFrom } from '@/lib/features/process-group'

// The Process catalog as the API lists it: every primary process group, and the secondary ones that are never a part's Process.
const CATALOG = [
  '2-Model Machining', 'Additive Manufacturing', 'Assembly', 'Assembly Molding', 'Assembly Plastic Molding', 'Bar and Tube Fabrication',
  'Casting', 'Casting Investment', 'Composites', 'Die Casting', 'Forging', 'Heat Treatment', 'Machining', 'Multi-Spindle Machining',
  'Other Secondary Processes', 'PCB', 'Part Assembly', 'Plastic Molding', 'Powder Metal', 'Rapid Prototyping', 'Roto & Blow Molding',
  'Sand Casting', 'Sheet Metal', 'Sheet Metal - Hydroforming', 'Sheet Metal Roll Forming', 'Sheet Plastic', 'Stock Machining', 'Surface Treatment',
].map((processGroup) => ({ processGroup }))
const SECONDARY = ['Heat Treatment', 'Other Secondary Processes', 'Surface Treatment']

// An installation limited to two process groups (PROCESS_GROUPS=Machining,Forging): the backend test pins the same list for it.
const templateScope = ['Machining', 'Forging']
// What the on-premises template names: the same line the backend reads to decide which parts it costs.
const templateLine = fs.readFileSync(path.resolve(process.cwd(), 'env/onprem.env.example'), 'utf8').split('\n').find((l) => l.startsWith('PROCESS_GROUPS='))
const namedByTemplate = (templateLine ?? '').slice('PROCESS_GROUPS='.length).split(',').map((g) => g.trim()).filter(Boolean)

describe('the Processes a part can be set to', () => {
  it('are every primary process of the catalog where the deployment names no process groups, but Machining: it is Stock Machining\'s route, not a Process', () => {
    const primary = CATALOG.map((m) => m.processGroup).filter((g) => !SECONDARY.includes(g) && g !== 'Machining').sort((a, b) => a.localeCompare(b))
    expect(processGroupOptionsFrom(CATALOG, [])).toEqual(primary)
    expect(primary).toHaveLength(24)
    expect(primary).toContain('Stock Machining')
    expect(isProcessGroupOffered('Sheet Plastic', [])).toBe(true)
  })

  it('are every primary process on a customer\'s server too: the on-premises template names no process groups', () => {
    expect(templateLine).toBe('PROCESS_GROUPS=')
    expect(processGroupOptionsFrom(CATALOG, namedByTemplate)).toEqual(processGroupOptionsFrom(CATALOG, []))
  })

  it('are only the ones the deployment costs where it names some: the ones the backend costs for Machining and Forging, Machining itself being Stock Machining', () => {
    // backend: effective-family.spec.ts pins the costed list for the same template line
    expect(processGroupOptionsFrom(CATALOG, templateScope)).toEqual(['Forging', 'Multi-Spindle Machining', 'Stock Machining'])
  })

  it('leave out a Process that needs a family the deployment does not cost, and one with no cost model', () => {
    for (const group of ['2-Model Machining', 'Casting', 'Sheet Metal', 'Sheet Metal - Hydroforming', 'Assembly', 'Plastic Molding', 'Sheet Plastic', 'PCB']) {
      expect(isProcessGroupOffered(group, templateScope), group).toBe(false)
    }
  })

  it('offer the generic Casting only with every casting process', () => {
    expect(isProcessGroupOffered('Casting', ['Die Casting'])).toBe(false)
    expect(isProcessGroupOffered('Die Casting', ['Die Casting'])).toBe(true)
    expect(isProcessGroupOffered('Casting', ['Die Casting', 'Sand Casting', 'Casting Investment'])).toBe(true)
  })

  it('are not widened by a secondary group in the list: it scopes the Master Data pages only', () => {
    expect(processGroupOptionsFrom(CATALOG, [...templateScope, 'Heat Treatment', 'Surface Treatment'])).toEqual(['Forging', 'Multi-Spindle Machining', 'Stock Machining'])
  })
})
