import type { QueryRawMaterialsParams, RawMaterial } from '@/lib/api/hooks/useRawMaterials'
import { materialLabel } from '@/lib/features/display-format'

/** The group dropdown's "<process> materials" choice: the selected process's linked material groups (migration 879). */
export const PROCESS_MATERIALS = '__process__'

/** Where the group dropdown starts: on the selected process's materials, or on All Groups ('') when no process is selected. */
export function initialMaterialGroup(processGroup: string | null | undefined): string {
  return processGroup ? PROCESS_MATERIALS : ''
}

/** The Material Database's raw-materials query for its group dropdown value ('' = All Groups), class filter and search. */
export function materialPickerQuery(o: {
  processGroup: string | null | undefined
  group: string
  materialClass?: string
  search?: string
}): QueryRawMaterialsParams {
  const processMaterials = o.group === PROCESS_MATERIALS && !!o.processGroup
  return {
    limit: 1000,
    ...(processMaterials && o.processGroup ? { processGroup: o.processGroup } : {}),
    ...(o.group && o.group !== PROCESS_MATERIALS ? { materialGroup: o.group } : {}),
    ...(o.materialClass ? { materialClass: o.materialClass } : {}),
    ...(o.search ? { search: o.search } : {}),
  }
}

/**
 * The row of the Material Database the part is costed with (or has staged): the one whose label, as the dialog writes it when a row is
 * chosen, is the part's Material Grade; else the one whose grade or name is. Case and surrounding spaces do not count.
 */
export function currentMaterialIn(items: readonly RawMaterial[], current: string | null | undefined): RawMaterial | undefined {
  const want = (current ?? '').trim().toLowerCase()
  if (!want) return undefined
  const same = (v: string | null | undefined) => (v ?? '').trim().toLowerCase() === want
  return items.find((m) => same(materialLabel(m.material, m.materialGrade)))
    ?? items.find((m) => same(m.materialGrade))
    ?? items.find((m) => same(m.material))
}

/** How the dialog shows the catalog's prices: in the currency the part's cost is shown in. `fromUsd`: one dollar in it. */
export interface CatalogPriceDisplay {
  code: string
  symbol: string
  fromUsd: number
}

/**
 * A catalog price per kg as the dialog shows it. Every price raw_materials holds is in US dollars, whichever location it is for
 * (backend material-location-price.ts), so each is converted to the part's display currency at the rate its cost uses: rupees for a
 * part costed in India. Without a display currency (the part is not costed yet) it is shown in dollars, and says so.
 */
export function catalogPricePerKg(usd: number | null | undefined, display: CatalogPriceDisplay | null | undefined): string | null {
  if (usd == null || !Number.isFinite(usd)) return null
  const shown = display && display.fromUsd > 0 ? display : { code: 'USD', symbol: '$', fromUsd: 1 }
  const value = usd * shown.fromUsd
  // Whole units from a hundred up (₹2,597), cents below (₹48.20, $11.45): the table's columns stay narrow enough to read.
  const digits = Math.abs(value) >= 100 ? 0 : 2
  return `${shown.symbol}${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
}
