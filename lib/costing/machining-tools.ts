// How a machining line's cutting tools read on the page (components/costing/MachiningToolList.tsx): each tool's name, what its wear and
// its changes add to the part, and where the cost of one tool life was read. Pure: the figures are the engine's own, only worded here.
import type { MachiningToolUse } from '@/lib/api/hooks/useBOMItems';

const trimmed = (v: number, digits: number): string => String(Math.round(v * 10 ** digits) / 10 ** digits);

/** The tool as a reader names it: "Ø10 mm solid Carbide End Mill", "Carbide Turning Insert". */
export function toolName(tool: Pick<MachiningToolUse, 'toolType' | 'toolSeries' | 'toolMaterial' | 'diameterMm' | 'construction'>): string {
  const kind = tool.toolType ?? tool.toolSeries;
  if (!kind) return 'No cutting tool named';
  return [tool.diameterMm != null ? `Ø${trimmed(tool.diameterMm, 2)} mm` : null, tool.construction, tool.toolMaterial, kind].filter(Boolean).join(' ');
}

/** What the tool adds to the part, USD: its wear and the machine time of changing it when worn. */
export function toolCostUsd(tool: Pick<MachiningToolUse, 'wearCostUsd' | 'changeCostUsd'>): number {
  return tool.wearCostUsd + tool.changeCostUsd;
}

/** Where the cost of one tool life was read, in words. */
export function priceBasisLabel(basis: MachiningToolUse['priceBasis']): string | null {
  if (basis === 'reference') return 'the reference table';
  if (basis === 'regional') return 'the price on file for this location';
  if (basis === 'reference_converted') return 'the USA price, as this location has none on file';
  return null;
}

/** What is said under a tool's name while it is closed: the tool and its minutes in cut, or why it has no cost. */
export function toolSummary(tool: MachiningToolUse): string {
  if (tool.notCosted) return tool.notCosted;
  const cut = tool.minutesInCut != null ? `${trimmed(tool.minutesInCut, 2)} min in cut` : null;
  return [toolName(tool), cut].filter(Boolean).join(' · ');
}

export interface ToolTotals { costed: number; notCosted: number; wearUsd: number; changeUsd: number }

/** The line's tools added up: how many have a cost, how many do not, and the wear and change cost of those that do. */
export function toolTotals(tools: readonly MachiningToolUse[]): ToolTotals {
  const costed = tools.filter((t) => !t.notCosted);
  return {
    costed: costed.length,
    notCosted: tools.length - costed.length,
    wearUsd: costed.reduce((sum, t) => sum + t.wearCostUsd, 0),
    changeUsd: costed.reduce((sum, t) => sum + t.changeCostUsd, 0),
  };
}

/** A number of minutes, seconds or tool lives as the list shows it: enough digits to tell small figures apart, no trailing noise. */
export function toolFigure(v: number): string {
  if (v === 0) return '0';
  return Math.abs(v) >= 100 ? trimmed(v, 1) : v.toLocaleString('en-US', { maximumSignificantDigits: 3, useGrouping: false });
}
