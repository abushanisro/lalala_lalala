'use client';

import React, { useEffect, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { FileDown, RefreshCw } from '@/components/ui/icons';
import { Mark } from '@/components/ui/status-mark';
import { apiClient } from '@/lib/api/client';
import type { BOMItem } from '@/lib/api/hooks/useBOMItems';
import { useCostData } from '@/lib/providers/cost-data-provider';
import type { CostBreakdown } from '@/lib/services/cost-engine';
import { exportService } from '@/lib/services/export-service';

const UNKNOWN_COST_BREAKDOWN: CostBreakdown = {
  rawMaterialCost: null,
  processCost: null,
  toolingCost: null,
  packagingLogisticsCost: null,
  procuredPartsCost: null,
  sgaCost: null,
  profitAmount: null,
  totalCost: null,
  sellingPrice: null,
};

interface BomCostReportWrapperProps {
  bomId: string;
  bomName?: string;
}

const formatCurrency = (value: number | undefined | null) => {
  if (value === undefined || value === null || isNaN(value)) return '—';
  return `$${value.toFixed(2)}`;
};
const formatPercentage = (value: number | undefined | null) => {
  if (value === undefined || value === null || isNaN(value)) return '—';
  return `${value.toFixed(1)}%`;
};

export const BomCostReportWrapper: React.FC<BomCostReportWrapperProps> = ({ 
  bomId, 
  bomName = "Assembly" 
}) => {
  // Use the cost data provider to get aggregated cost data
  const { getCostData, getAggregatedData, getError, calculateBomCosts, isCalculating } = useCostData();
  const [bomItems, setBomItems] = useState<BOMItem[]>([]);
  
  const costData = getCostData(bomId);
  const aggregated = getAggregatedData(bomId);
  const costError = getError(bomId);

  // Fetch BOM items for detailed part information
  useEffect(() => {
    const fetchBomItems = async () => {
      try {
        const response = await apiClient.get(`/boms/${bomId}/items`);
        const items: BOMItem[] = response.items || response.data || [];
        setBomItems(items);
      } catch (error) {
        console.error('Error fetching BOM items:', error);
        setBomItems([]);
      }
    };

    if (bomId) {
      fetchBomItems();
    }
  }, [bomId]);

  // Trigger calculation once when the BOM is first loaded. After a failure the
  // error is shown with a retry button instead of retrying in a loop.
  useEffect(() => {
    if (bomId && !costData && !costError && !isCalculating) {
      calculateBomCosts(bomId);
    }
  }, [bomId, costData, costError, isCalculating, calculateBomCosts]);

  // Loading state
  if (isCalculating) {
    return (
      <Card>
        <CardContent className="py-8">
          <div className="flex items-center justify-center gap-3">
            <RefreshCw className="w-5 h-5 animate-spin text-primary" />
            <span className="text-muted-foreground">Calculating cost report...</span>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (costError) {
    return (
      <Card>
        <CardContent className="py-8">
          <div className="text-center">
            <p className="text-destructive font-medium mb-1">Cost report could not be loaded.</p>
            <p className="text-xs text-muted-foreground mb-3">{costError}</p>
            <Button variant="outline" size="sm" onClick={() => calculateBomCosts(bomId)}>
              <RefreshCw className="w-4 h-4 mr-2" />
              Retry
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  // No data state
  if (!aggregated || !costData) {
    return (
      <Card>
        <CardContent className="py-8">
          <div className="text-center">
            <p className="text-muted-foreground mb-3">No cost data available for this BOM.</p>
            <Button variant="outline" size="sm" onClick={() => calculateBomCosts(bomId)}>
              <RefreshCw className="w-4 h-4 mr-2" />
              Calculate Costs
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  const handleExportToDraft = async () => {
    if (!aggregated || !costData) {
      return;
    }

    try {
      const format = await exportService.showExportDialog();
      if (format) {
        const exportData = exportService.prepareExportData(
          bomId,
          bomName,
          aggregated,
          costData,
          'Manufacturing Project'
        );
        await exportService.exportCostAnalysis(exportData, format);
      }
    } catch (error) {
      console.error('Export failed:', error);
    }
  };

  // Presentation helpers (layout only: every number below comes from the same values as before).
  const costBuckets = [
    { label: 'Raw Materials', value: aggregated.totalRawMaterials, dot: 'bg-chart-1' },
    { label: 'Process Costs', value: aggregated.totalProcessCosts, dot: 'bg-chart-2' },
    { label: 'Tooling & Fixtures', value: aggregated.totalToolingCosts, dot: 'bg-chart-3' },
    { label: 'Packaging & Logistics', value: aggregated.totalPackagingLogistics, dot: 'bg-chart-4' },
    { label: 'Procured Parts', value: aggregated.totalProcuredParts, dot: 'bg-chart-5' },
  ];
  const bucketTotal = costBuckets.reduce<number | null>(
    (sum, b) => (sum === null || b.value === null || isNaN(b.value) ? null : sum + b.value),
    0
  );
  const partsCount = bomItems.length > 0 ? bomItems.length : costData.length;
  const num = 'tabular-nums';
  const th = 'h-10 px-3 text-right text-xs font-medium text-muted-foreground whitespace-nowrap';
  const td = `px-3 py-3 text-right text-sm ${num} whitespace-nowrap`;

  return (
    <Card className="overflow-hidden rounded-xl shadow-sm">
      {/* Header */}
      <div className="flex flex-col gap-3 border-b px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
        <h3 className="m-0 text-base font-semibold text-foreground">
          Comprehensive Cost Report: {bomName}
        </h3>
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="font-medium tabular-nums">
            {costData.length}/{bomItems.length > 0 ? bomItems.length : costData.length} Costed
          </Badge>
          <Button
            variant="outline"
            size="sm"
            onClick={handleExportToDraft}
            className="h-8 gap-1.5"
          >
            <FileDown className="h-3.5 w-3.5" />
            Export Draft
          </Button>
        </div>
      </div>

      <div className="space-y-8 p-6">
        {/* Summary: cost buckets, then the two totals */}
        <section className="overflow-hidden rounded-lg border">
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_auto]">
            <div className="grid grid-cols-2 divide-y sm:grid-cols-3 sm:divide-y-0 lg:grid-cols-5 lg:divide-x">
              {costBuckets.map(({ label, value, dot }) => (
                <div key={label} className="px-4 py-4">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} aria-hidden="true" />
                    <span className="truncate">{label}</span>
                  </div>
                  <div className={`mt-1.5 text-lg font-semibold ${num}`}>{formatCurrency(value)}</div>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-2 border-t bg-muted/40 lg:border-l lg:border-t-0">
              <div className="px-5 py-4">
                <div className="text-xs font-medium text-muted-foreground">Total Cost</div>
                <div className={`mt-1.5 text-xl font-bold ${num}`}>{formatCurrency(aggregated.totalCost)}</div>
              </div>
              <div className="border-l px-5 py-4">
                <div className="text-xs font-medium text-muted-foreground">Selling Price</div>
                <div className={`mt-1.5 text-xl font-bold text-primary ${num}`}>{formatCurrency(aggregated.totalSellingPrice)}</div>
              </div>
            </div>
          </div>
          {/* Cost mix: each bucket's share of the five buckets above */}
          {bucketTotal !== null && bucketTotal > 0 && (
            <div className="flex h-1.5 w-full overflow-hidden bg-muted" aria-hidden="true">
              {costBuckets.map(({ label, value, dot }) => (
                <div key={label} className={dot} style={{ width: `${((value ?? 0) / bucketTotal) * 100}%` }} />
              ))}
            </div>
          )}
        </section>

        {/* Detailed Part-wise Cost Breakdown Table */}
        <section>
          <h3 className="mb-3 text-sm font-semibold">Detailed Part-wise Cost Breakdown</h3>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b bg-muted/40">
                  <th className="h-10 px-4 text-left text-xs font-medium text-muted-foreground">Part Details</th>
                  <th className={th}>Qty</th>
                  <th className={th}>Raw Materials</th>
                  <th className={th}>Process</th>
                  <th className={th}>Tooling</th>
                  <th className={th}>Packaging & Logistics</th>
                  <th className={th}>Procured Parts</th>
                  <th className={th}>SGA</th>
                  <th className={th}>Profit</th>
                  <th className={`${th} pr-4 text-foreground`}>Total Cost</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {/* Show all BOM items, even if cost data is missing */}
                {bomItems.length > 0 ? bomItems.map((bomItem, index) => {
                  // Find corresponding cost data for this BOM item
                  const costItem = costData.find(ci => ci.itemId === bomItem.id);
                  const breakdown = costItem?.breakdown ?? UNKNOWN_COST_BREAKDOWN;

                  const getItemTypeColor = (type: string) => {
                    switch (type) {
                      case 'assembly': return 'border-primary/30 bg-primary/10 text-primary';
                      case 'sub_assembly': return 'border-info/30 bg-info/10 text-info';
                      case 'child_part': return 'border-success/30 bg-success/10 text-success';
                      default: return 'border-border bg-muted text-foreground';
                    }
                  };

                  return (
                    <tr key={index} className="align-top transition-colors hover:bg-muted/30">
                      <td className="min-w-72 px-4 py-3">
                        <div className="flex items-start gap-3">
                          <span className="mt-0.5 w-6 shrink-0 text-xs font-medium tabular-nums text-muted-foreground">#{index + 1}</span>
                          <div className="min-w-0 space-y-1">
                            <div className="text-sm font-semibold text-foreground">
                              {bomItem.name || `Item ${index + 1}`}
                            </div>
                            {bomItem.partNumber && (
                              <div className="font-mono text-xs text-muted-foreground">
                                PN: {bomItem.partNumber}
                              </div>
                            )}
                            {bomItem.description && (
                              <div className="max-w-xs truncate text-xs text-muted-foreground" title={bomItem.description}>
                                {bomItem.description}
                              </div>
                            )}
                            {bomItem.material && (
                              <div className="text-xs text-primary">
                                Material: {bomItem.material}
                              </div>
                            )}
                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                              <Badge variant="outline" className={`px-1.5 py-0 text-[10px] font-semibold tracking-wide ${getItemTypeColor(bomItem.itemType || 'unknown')}`}>
                                {bomItem.itemType?.replace('_', ' ').toUpperCase() || 'UNKNOWN'}
                              </Badge>
                              {bomItem.makeBuy && (
                                <Badge variant="outline" className={`px-1.5 py-0 text-[10px] font-semibold tracking-wide ${bomItem.makeBuy === 'make' ? 'border-warning/30 bg-warning/10 text-warning' : 'border-primary/30 bg-primary/10 text-primary'}`}>
                                  {bomItem.makeBuy.toUpperCase()}
                                </Badge>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className={`${td} text-muted-foreground`}>
                        {bomItem.quantity || 1} {bomItem.unit ? bomItem.unit : 'pcs'}
                      </td>
                      <td className={td}>{formatCurrency(breakdown.rawMaterialCost)}</td>
                      <td className={td}>{formatCurrency(breakdown.processCost)}</td>
                      <td className={td}>{formatCurrency(breakdown.toolingCost)}</td>
                      <td className={td}>{formatCurrency(breakdown.packagingLogisticsCost)}</td>
                      <td className={td}>{formatCurrency(breakdown.procuredPartsCost)}</td>
                      <td className={td}>{formatCurrency(breakdown.sgaCost)}</td>
                      <td className={td}>{formatCurrency(breakdown.profitAmount)}</td>
                      <td className={`${td} pr-4 font-semibold`}>{formatCurrency(breakdown.totalCost)}</td>
                    </tr>
                  );
                }) :
                // Fallback: show cost data items if BOM items are not loaded yet
                costData.map((item, index) => {
                  const breakdown = item.breakdown;

                  return (
                    <tr key={index} className="align-top transition-colors hover:bg-muted/30">
                      <td className="min-w-72 px-4 py-3">
                        <div className="flex items-start gap-3">
                          <span className="mt-0.5 w-6 shrink-0 text-xs font-medium tabular-nums text-muted-foreground">#{index + 1}</span>
                          <div className="min-w-0 space-y-1">
                            <div className="text-sm font-semibold text-foreground">
                              Item {index + 1}
                            </div>
                            <div className="font-mono text-xs text-muted-foreground">
                              ID: {item.itemId}
                            </div>
                            <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-semibold tracking-wide">
                              UNKNOWN
                            </Badge>
                          </div>
                        </div>
                      </td>
                      <td className={`${td} text-muted-foreground`}>1 pcs</td>
                      <td className={td}>{formatCurrency(breakdown.rawMaterialCost)}</td>
                      <td className={td}>{formatCurrency(breakdown.processCost)}</td>
                      <td className={td}>{formatCurrency(breakdown.toolingCost)}</td>
                      <td className={td}>{formatCurrency(breakdown.packagingLogisticsCost)}</td>
                      <td className={td}>{formatCurrency(breakdown.procuredPartsCost)}</td>
                      <td className={td}>{formatCurrency(breakdown.sgaCost)}</td>
                      <td className={td}>{formatCurrency(breakdown.profitAmount)}</td>
                      <td className={`${td} pr-4 font-semibold`}>{formatCurrency(breakdown.totalCost)}</td>
                    </tr>
                  );
                })}
              </tbody>

              <tfoot>
                <tr className="border-t bg-muted/40 font-semibold">
                  <td className="px-4 py-3 text-sm" colSpan={2}>Total ({partsCount} parts):</td>
                  <td className={td}>{formatCurrency(aggregated.totalRawMaterials)}</td>
                  <td className={td}>{formatCurrency(aggregated.totalProcessCosts)}</td>
                  <td className={td}>{formatCurrency(aggregated.totalToolingCosts)}</td>
                  <td className={td}>{formatCurrency(aggregated.totalPackagingLogistics)}</td>
                  <td className={td}>{formatCurrency(aggregated.totalProcuredParts)}</td>
                  <td className={td}>{formatCurrency(aggregated.totalSgaCost)}</td>
                  <td className={td}>{formatCurrency(aggregated.totalProfitAmount)}</td>
                  <td className={`${td} pr-4 font-bold`}>{formatCurrency(aggregated.totalSellingPrice)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>

        {/* Hierarchical Cost Summary by Item Type */}
        <section>
          <h3 className="mb-3 text-sm font-semibold">Hierarchical Cost Summary by Item Type</h3>
          {/* Calculate costs by item type */}
          {(() => {
            // Group BOM items and their costs by type
            const assemblies = bomItems.filter(item => item.itemType === 'assembly');
            const subAssemblies = bomItems.filter(item => item.itemType === 'sub_assembly');
            const childParts = bomItems.filter(item => item.itemType === 'child_part');

            // Calculate totals for each type
            const calculateTypeTotal = (items: typeof bomItems) => {
              // null when any item's cost is unknown: a total with a missing term is not a total.
              let total = 0;
              for (const item of items) {
                const cost = costData.find(ci => ci.itemId === item.id)?.breakdown.totalCost ?? null;
                if (cost === null) return null;
                total += cost;
              }
              return total;
            };

            const assemblyCost = calculateTypeTotal(assemblies);
            const subAssemblyCost = calculateTypeTotal(subAssemblies);
            const childPartCost = calculateTypeTotal(childParts);
            const grandTotal =
              assemblyCost === null || subAssemblyCost === null || childPartCost === null
                ? null
                : assemblyCost + subAssemblyCost + childPartCost;
            const shareOf = (v: number | null) =>
              v === null || grandTotal === null || grandTotal === 0 ? null : (v / grandTotal) * 100;

            const groups = [
              { key: 'assembly', label: 'ASSEMBLIES', items: assemblies, cost: assemblyCost, dot: 'bg-primary' },
              { key: 'sub_assembly', label: 'SUB-ASSEMBLIES', items: subAssemblies, cost: subAssemblyCost, dot: 'bg-info' },
              { key: 'child_part', label: 'CHILD PARTS', items: childParts, cost: childPartCost, dot: 'bg-success' },
            ].filter(g => g.items.length > 0);

            const shares = [
              { label: 'Assembly', cost: assemblyCost, bar: 'bg-primary' },
              { label: 'Sub-Assembly', cost: subAssemblyCost, bar: 'bg-info' },
              { label: 'Child Parts', cost: childPartCost, bar: 'bg-success' },
            ];

            return (
              <div className={`grid grid-cols-1 gap-4 ${groups.length > 0 ? 'xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]' : ''}`}>
                {/* Groups */}
                {groups.length > 0 && (
                <div className="overflow-hidden rounded-lg border">
                    <div className="divide-y">
                      {groups.map(group => (
                        <div key={group.key}>
                          <div className="flex items-center justify-between gap-3 bg-muted/40 px-4 py-2.5">
                            <div className="flex items-center gap-2">
                              <span className={`h-2 w-2 rounded-full ${group.dot}`} aria-hidden="true" />
                              <span className="text-xs font-semibold tracking-wide text-foreground">{group.label}</span>
                              <span className="text-xs text-muted-foreground">({group.items.length} items)</span>
                            </div>
                            <div className={`text-sm font-semibold ${num}`}>{formatCurrency(group.cost)}</div>
                          </div>
                          <ul className="divide-y">
                            {group.items.map((item, index) => {
                              const costItem = costData.find(ci => ci.itemId === item.id);
                              const itemCost = costItem?.breakdown.totalCost ?? null;
                              return (
                                <li key={index} className="flex items-center justify-between gap-3 px-4 py-2.5 pl-8">
                                  <div className="min-w-0">
                                    <div className="truncate text-sm font-medium">{item.name}</div>
                                    <div className="truncate text-xs text-muted-foreground">
                                      {item.partNumber && `PN: ${item.partNumber} • `}
                                      {item.material && `Material: ${item.material} • `}
                                      Qty: {item.quantity} {item.unit || 'pcs'}
                                    </div>
                                  </div>
                                  <span className={`shrink-0 text-sm ${num}`}>{formatCurrency(itemCost)}</span>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      ))}
                    </div>
                </div>
                )}

                {/* Total Summary */}
                <div className="flex flex-col rounded-lg border bg-muted/30 p-5">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <div className="text-sm font-semibold">Total BOM Cost</div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {assemblies.length} Assembly + {subAssemblies.length} Sub-Assembly + {childParts.length} Child Parts = {bomItems.length} Total Items
                      </div>
                    </div>
                    <div className={`text-2xl font-bold tracking-tight ${num}`}>
                      {formatCurrency(grandTotal)}
                    </div>
                  </div>
                  <div className="mt-2 flex items-center gap-1 text-xs text-muted-foreground">
                    {grandTotal === null || aggregated.totalCost === null
                      ? 'Total unknown: some items have no cost'
                      : grandTotal === aggregated.totalCost
                        ? <><Mark kind="ok" /> Matches aggregated total</>
                        : <><Mark kind="warn" /> Difference: {formatCurrency(Math.abs(grandTotal - aggregated.totalCost))}</>}
                  </div>

                  {/* Breakdown by type percentages */}
                  <div className="mt-5 space-y-3 border-t pt-4">
                    {shares.map(({ label, cost, bar }) => {
                      const share = shareOf(cost);
                      return (
                        <div key={label}>
                          <div className="flex items-baseline justify-between gap-2 text-xs">
                            <span className="font-medium text-foreground">{label}</span>
                            <span className={`text-muted-foreground ${num}`}>
                              <span className="font-semibold text-foreground">{formatPercentage(share)}</span>
                              <span className="mx-1.5">·</span>
                              {formatCurrency(cost)}
                            </span>
                          </div>
                          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                            <div className={`h-full rounded-full ${bar}`} style={{ width: `${share ?? 0}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })()}
        </section>

        {/* Margins + Top-Level Assemblies */}
        <section className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          {/* Margins Section - Real API Data */}
          <div className="grid grid-cols-1 divide-y rounded-lg border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            <div className="px-5 py-4">
              <div className="text-xs font-medium text-muted-foreground">Average SGA</div>
              <div className={`mt-1.5 text-lg font-semibold ${num}`}>
                {formatPercentage(aggregated.averageSgaPercentage)}
              </div>
            </div>
            <div className="px-5 py-4">
              <div className="text-xs font-medium text-muted-foreground">Average Profit</div>
              <div className={`mt-1.5 text-lg font-semibold ${num}`}>
                {formatPercentage(aggregated.averageProfitPercentage)}
              </div>
            </div>
            <div className="px-5 py-4">
              <div className="text-xs font-medium text-muted-foreground">Total Margin</div>
              <div className={`mt-1.5 text-lg font-bold text-success ${num}`}>
                {formatCurrency(aggregated.totalMargin)}
              </div>
            </div>
          </div>

          {/* Top-Level Assemblies - Real API Data */}
          <div className="rounded-lg border">
            <h3 className="border-b px-4 py-2.5 text-xs font-semibold text-muted-foreground">Top-Level Assemblies</h3>
            <div className="flex items-center justify-between gap-4 px-4 py-3">
              <div className="flex min-w-0 items-center gap-2">
                <Badge variant="outline" className="text-xs">assembly</Badge>
                <span className="truncate text-sm font-medium">{bomName}</span>
              </div>
              <div className="flex shrink-0 items-center gap-5">
                <div className="text-right">
                  <div className="text-xs text-muted-foreground">Cost</div>
                  <div className={`text-sm font-semibold ${num}`}>{formatCurrency(aggregated.totalCost)}</div>
                </div>
                <div className="text-right">
                  <div className="text-xs text-muted-foreground">Selling</div>
                  <div className={`text-sm font-bold text-primary ${num}`}>{formatCurrency(aggregated.totalSellingPrice)}</div>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </Card>
  );
};
