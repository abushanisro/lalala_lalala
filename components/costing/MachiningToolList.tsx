'use client';

import { useState, type ReactNode } from 'react';

import { useSourceRefEye } from '@/components/costing/SourceRefEye';
import { ChevronDown, ChevronRight } from '@/components/ui/icons';
import type { CalculationTraceStep, MachiningToolUse } from '@/lib/api/hooks/useBOMItems';
import { priceBasisLabel, toolCostUsd, toolFigure, toolName, toolSummary, toolTotals } from '@/lib/costing/machining-tools';

/** One fact of a tool: what it is, and its value at the right. */
function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="shrink-0 text-muted-foreground">{name}</span>
      <span className="min-w-0 text-right tabular-nums text-foreground">{children}</span>
    </div>
  );
}

/**
 * What a tool's cost is made of: the tool and its holder, its life and what one life costs, the minutes it is in cut on this part and
 * the share of a life that uses, the wear and the worn-tool changes that follow. The eye opens the calculation itself.
 */
export function MachiningToolDetails({ tool, money }: { tool: MachiningToolUse; money: (usd: number) => string }) {
  const calculation: CalculationTraceStep = {
    fieldName: 'Tool wear', displayLabel: 'Tool wear (USD)', kind: 'calculated', value: tool.wearCostUsd, unit: 'USD', ...(tool.ref ? { ref: tool.ref } : {}),
  };
  const eye = useSourceRefEye(calculation);
  const basis = priceBasisLabel(tool.priceBasis);
  return (
    <div className="mt-1.5 space-y-1 rounded-md bg-muted/30 p-2 text-xs">
      <Fact name="Tool">{toolName(tool)}{tool.toolSeries && tool.toolSeries !== tool.toolType ? ` (${tool.toolSeries})` : ''}</Fact>
      {tool.holder && <Fact name="Holder">{tool.holder.type} Ø{toolFigure(tool.holder.diameterMm)} mm</Fact>}
      {tool.toolLifeMin != null && <Fact name="Tool life">{toolFigure(tool.toolLifeMin)} min</Fact>}
      {tool.toolLifeCostUsd != null && (
        <Fact name="One tool life">
          {money(tool.toolLifeCostUsd)}
          {basis && <span className="block text-muted-foreground">from {basis}{tool.priceSource ? `: ${tool.priceSource}` : ''}</span>}
        </Fact>
      )}
      {tool.minutesInCut != null && <Fact name="In cut on this part">{toolFigure(tool.minutesInCut)} min = {toolFigure(tool.livesPerPart)} of a tool life</Fact>}
      {!tool.notCosted && (
        <>
          <Fact name="Wear">{money(tool.wearCostUsd)}</Fact>
          <Fact name="Worn-tool changes">{toolFigure(tool.changeSecPerPart)} s a part = {money(tool.changeCostUsd)}</Fact>
        </>
      )}
      {tool.notes.map((note) => <p key={note} className="text-muted-foreground">{note}</p>)}
      {eye.button && (
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <span className="text-muted-foreground">How it is calculated</span>
          {eye.button}
        </div>
      )}
      {eye.panel}
    </div>
  );
}

/**
 * The cutting tools of one machining line, under its cost: closed, one row saying how many tools the line uses and what their wear and
 * changes add to the part; opened, each tool with what it cuts and what it adds. A tool opens onto what that figure is made of. A tool
 * that could not be costed stays in the list with its reason, at no cost, and is counted on the closed row.
 * `money` writes a US dollar amount in the page's own currency. Nothing is shown for a line with no tools.
 */
export function MachiningToolList({ tools, money, defaultOpen = false }: {
  tools: readonly MachiningToolUse[] | undefined; money: (usd: number) => string;
  /** Whether the list starts opened (it starts closed on the page, so an opened line stays short until its tools are asked for). */
  defaultOpen?: boolean;
}) {
  const [listOpen, setListOpen] = useState(defaultOpen);
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  if (!tools || tools.length === 0) return null;
  const totals = toolTotals(tools);
  const toggle = (index: number) => {
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(index)) next.add(index);
      return next;
    });
  };
  const ListChevron = listOpen ? ChevronDown : ChevronRight;
  return (
    <div>
      <button
        type="button" className="flex w-full items-baseline justify-between gap-2 text-left" aria-expanded={listOpen}
        onClick={() => { setListOpen((was) => !was); }}
      >
        <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          <ListChevron className="h-3 w-3 shrink-0" />
          Cutting tools
        </span>
        <span className="min-w-0 text-right text-[10px] text-muted-foreground tabular-nums">
          {tools.length} tool{tools.length === 1 ? '' : 's'}: wear {money(totals.wearUsd)}, changes {money(totals.changeUsd)}
          {totals.notCosted > 0 ? `; ${totals.notCosted} not costed` : ''}
        </span>
      </button>
      {listOpen && (
        <div className="mt-1.5 space-y-1.5">
          {tools.map((tool, index) => {
            const isOpen = open.has(index);
            const Chevron = isOpen ? ChevronDown : ChevronRight;
            return (
              // A line can cut two features with the same tool: the position tells its rows apart.
              <div key={index} className="border-b border-border/30 pb-1.5 last:border-0">
                <button type="button" className="flex w-full items-start gap-1 text-left text-xs" aria-expanded={isOpen} onClick={() => { toggle(index); }}>
                  <Chevron className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="font-medium text-foreground">{tool.label ?? tool.operation}</span>
                    <span className={`block ${tool.notCosted ? 'text-amber-600' : 'text-muted-foreground'}`}>{toolSummary(tool)}</span>
                  </span>
                  <span className="shrink-0 font-semibold tabular-nums text-foreground">{tool.notCosted ? '—' : money(toolCostUsd(tool))}</span>
                </button>
                {isOpen && <MachiningToolDetails tool={tool} money={money} />}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
