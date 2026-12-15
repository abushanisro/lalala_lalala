// The tabs of the Manufacturing Intelligence page's right-hand panel. The Vendors tab belongs to the vendors module: a deployment that
// switches that module off (lib/features/modules.ts) has no such tab, so the page never calls the vendor, RFQ and supplier APIs.
import { isModuleEnabled, type OptionalModule } from '@/lib/features/modules'

export const RIGHT_TABS = [
  { key: 'cost',          label: 'Cost'         },
  { key: 'cam',           label: 'CAM'          },
  { key: 'part_summary',  label: 'Summary'      },
  { key: 'design_guidance', label: 'Validation' },
  { key: 'sustainability', label: 'Sustain'     },
  { key: 'detail',        label: 'Detail'       },
  { key: 'investment',    label: 'Invest'       },
  { key: 'vendor_network', label: 'Vendors'     },
] as const
export type RightTabKey = (typeof RIGHT_TABS)[number]['key']
export type RightTab = (typeof RIGHT_TABS)[number]

/** The module a tab belongs to, when it belongs to one that can be switched off. */
const TAB_MODULE: Partial<Record<RightTabKey, OptionalModule>> = { vendor_network: 'vendors' }

/** The tabs this deployment shows: all of them, less those of a switched-off module. */
export function rightTabsFor(off?: ReadonlySet<OptionalModule>): RightTab[] {
  return RIGHT_TABS.filter((tab) => {
    const owner = TAB_MODULE[tab.key]
    return owner == null || isModuleEnabled(owner, off)
  })
}

/** Whether a tab is shown in this deployment. */
export function isRightTabShown(key: RightTabKey, off?: ReadonlySet<OptionalModule>): boolean {
  return rightTabsFor(off).some((tab) => tab.key === key)
}

/**
 * A part with only a drawing has no CAM programs: its CAM tab shows the drawing and is named for it, and holds the design guidance and
 * the validation too, so that part has no Validation tab.
 */
export function rightTabLabel(tab: RightTab, drawingOnly: boolean): string {
  return tab.key === 'cam' && drawingOnly ? 'Drawing' : tab.label
}

/** The tabs a part shows, of those the deployment shows. */
export function rightTabsOfPart(tabs: readonly RightTab[], drawingOnly: boolean): RightTab[] {
  return drawingOnly ? tabs.filter((tab) => tab.key !== 'design_guidance') : [...tabs]
}

/** The tab a part shows for the one asked for: a drawing-only part's Validation is on its Drawing tab. */
export function rightTabOfPart(key: RightTabKey, drawingOnly: boolean): RightTabKey {
  return drawingOnly && key === 'design_guidance' ? 'cam' : key
}
