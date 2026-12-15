'use client';

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { RightTabKey } from '@/lib/features/mi-right-tabs';

/**
 * The tab bar of the Manufacturing Intelligence page's right-hand panel and the panel under it, on the shared Tabs: a tab list a
 * keyboard moves through with the arrow keys, each tab saying whether it is selected, and the panel named by its tab. The bar wraps to
 * a second row so every tab stays visible at any panel width.
 */
export function RightTabs({ tabs, value, onChange, children }: {
  tabs: readonly { key: RightTabKey; label: string }[]; value: RightTabKey; onChange: (key: RightTabKey) => void; children: React.ReactNode;
}) {
  return (
    <Tabs
      value={value} className="flex flex-col h-full"
      onValueChange={(next) => { const tab = tabs.find((t) => t.key === next); if (tab) onChange(tab.key); }}
    >
      <TabsList aria-label="Part panels" className="flex h-auto flex-wrap items-stretch gap-0 shrink-0 bg-muted/20">
        {tabs.map(({ key, label }) => (
          <TabsTrigger
            key={key} value={key}
            className="px-2.5 py-1.5 text-[11px] hover:bg-muted/40 data-[state=active]:bg-background data-[state=active]:font-medium"
          >
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value={value} className="mt-0 flex-1 overflow-y-auto min-h-0">{children}</TabsContent>
    </Tabs>
  );
}
