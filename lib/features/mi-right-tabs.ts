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

const TAB_MODULE: Partial<Record<RightTabKey, OptionalModule>> = { vendor_network: 'vendors' }

export function rightTabsFor(off?: ReadonlySet<OptionalModule>): RightTab[] {
  return RIGHT_TABS.filter((tab) => {
    const owner = TAB_MODULE[tab.key]
    return owner == null || isModuleEnabled(owner, off)
  })
}

export function isRightTabShown(key: RightTabKey, off?: ReadonlySet<OptionalModule>): boolean {
  return rightTabsFor(off).some((tab) => tab.key === key)
}

export function rightTabLabel(tab: RightTab, drawingOnly: boolean): string {
  return tab.key === 'cam' && drawingOnly ? 'Drawing' : tab.label
}

export function rightTabsOfPart(tabs: readonly RightTab[], drawingOnly: boolean): RightTab[] {
  return drawingOnly ? tabs.filter((tab) => tab.key !== 'design_guidance') : [...tabs]
}

export function rightTabOfPart(key: RightTabKey, drawingOnly: boolean): RightTabKey {
  return drawingOnly && key === 'design_guidance' ? 'cam' : key
}
