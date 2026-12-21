import { type CostSummaryDto, type BOMItem } from '@/lib/api/hooks/useBOMItems';
import { type SecondaryProcessLine } from '@/lib/api/hooks/useSecondaryProcesses';
import {
  MATERIAL_STOCK_STEP,
  allowanceLine,
  materialStockFeatures,
  pieceLine,
  quotedDropoff,
  yieldLine,
} from '@/lib/costing/stock-machining-view';
import {
  AS_SUPPLIED_STEP,
  asSuppliedFaceIdsOf,
  asSuppliedOccurrences,
} from '@/lib/costing/two-model-view';
import { fmt, fmtInt, formatEstCycleTime } from '@/lib/features/display-format';
import {
  tappedHolesOfThread,
  threadInModelText,
} from '@/lib/features/drawing-thread-callouts';
import { featureOperations, operationsLabel } from '@/lib/features/feature-operations';
import { gdtCalloutNodes } from '@/lib/features/gdt-callout-nodes';
import { groupFeaturesByType } from '@/lib/features/machining-feature-tree';
import { asProcess, familyToProcessGroupLabel } from '@/lib/features/process-group';
import {
  firstStepHoldsUnclaimedFeatures,
  isMachiningTreeFamily,
  makesNoFeature,
  showsCatalogOperations,
  showsStepTextRows,
  wholePartLabel,
} from '@/lib/features/process-tree-family';
import { moldedOperationRows } from '@/lib/features/molded-operation-rows';
import {
  sheetMetalOperationNodes,
  type OperationTreeNode,
} from '@/lib/features/sheet-metal-operation-nodes';
import { stepSetups } from '@/lib/features/step-setups';
import { fmtSetups } from '@/lib/routing/route-format';
import type {
  FeatureGraph,
  FeatureGraphSummary,
  FeatureNodeV2,
} from '@/lib/types/manufacturing';

export interface ProcessTreeNode {
  id: string;
  kind: 'part' | 'group' | 'operation' | 'feature';
  label: string;
  processName?: string;
  factory?: string;
  machine?: string;
  children?: ProcessTreeNode[];
  attrs?: { name: string; value: string }[];
  source?: string;
  holeDiameterMm?: number;
  v2FeatureId?: string;
  v2FeatureIds?: string[];
  faceOccurrences?: number[][];
  v2Occurrences?: { featureId: string; occurrenceIndex: number }[];
  setups?: string;
  setupsWhy?: string;
  wholePart?: boolean;
  componentIds?: string[];
}

export const NON_SHEET_FORMABLE_RE =
  /BRONZE|ALBC|AL\.?\s?BR|CU\s?AL|C9[0-5]\d|GUNMETAL|LG[124]\b|CAST\s?IRON|FG\s?\d{3}|SG\s?IRON|EN-?GJ/i;

export function stepRowLabel(rowName: string, stepName: string): string {
  const prefix = `${stepName} // `;
  return stepName && rowName.startsWith(prefix) && rowName.length > prefix.length
    ? rowName.slice(prefix.length)
    : rowName;
}

export function isSheetFormableMaterial(materialText: string): boolean {
  if (materialText.trim().length === 0) return true;
  return !NON_SHEET_FORMABLE_RE.test(materialText);
}

export function resolveDisplayFamily(
  item: { materialGrade?: string | null; material?: string | null },
  fg: { classification?: { family?: string | null } } | null,
): string {
  const family = fg?.classification?.family ?? '';
  if (family !== 'sheet_metal') return family;
  return isSheetFormableMaterial(`${item.materialGrade ?? ''} ${item.material ?? ''}`)
    ? family
    : 'milled';
}

export function resolveProcessGroupLabel(
  item: { scenarioOverrides?: Record<string, unknown> | null },
  family: string,
): string {
  const chosen = item.scenarioOverrides?.processGroup;
  if (typeof chosen === 'string' && chosen) return asProcess(chosen);
  return familyToProcessGroupLabel(family) ?? 'Unclassified';
}

export function collectLeaves(node: ProcessTreeNode): ProcessTreeNode[] {
  if (!node.children?.length) return node.kind === 'feature' ? [node] : [];
  return node.children.flatMap(collectLeaves);
}

export function componentIdsUnder(node: ProcessTreeNode | null): string[] {
  if (!node) return [];
  return node.componentIds ?? (node.children ?? []).flatMap(componentIdsUnder);
}

export function findComponentNode(
  root: ProcessTreeNode,
  itemIds: readonly string[],
): ProcessTreeNode | null {
  const rowFor = (node: ProcessTreeNode, id: string): ProcessTreeNode | null =>
    node.componentIds?.includes(id)
      ? node
      : (node.children ?? []).reduce<ProcessTreeNode | null>(
          (found, child) => found ?? rowFor(child, id),
          null,
        );
  return itemIds.reduce<ProcessTreeNode | null>(
    (found, id) => found ?? rowFor(root, id),
    null,
  );
}

export function findNode(node: ProcessTreeNode, id: string): ProcessTreeNode | null {
  if (node.id === id) return node;
  for (const c of node.children ?? []) {
    const f = findNode(c, id);
    if (f) return f;
  }
  return null;
}

export function buildProcessTree(
  item: BOMItem,
  fg: FeatureGraph | null,
  summary: FeatureGraphSummary,
  factory: string,
  overrideProcesses?: string[],
  cost?: CostSummaryDto | null,
  materialDensityGcm3?: number | null,
  procRecords?:
    | {
        opNbr?: number;
        category?: string;
        operation?: string;
        processGroup?: string;
        machineName?: string;
        machineClass?: string | null;
        isActive?: boolean;
      }[]
    | null,
  secondaryLines?: SecondaryProcessLine[] | null,
): ProcessTreeNode {
  const family = resolveDisplayFamily(item, fg);
  const groupLabel = resolveProcessGroupLabel(item, family);
  const overrideRecs = overrideProcesses?.map((p) => ({
    process: p,
    estimated_time_sec: null as number | null,
  }));
  const fgRecs = fg?.processRecommendations;
  const storedRecs = procRecords?.length
    ? [...procRecords]
        .filter((r) => r.isActive !== false)
        .sort((a, b) => (a.opNbr ?? 0) - (b.opNbr ?? 0))
        .map((r) => ({
          process: r.category || r.operation || r.processGroup || 'Process',
          estimated_time_sec: null as number | null,
          machineClass: r.machineClass ?? null,
        }))
    : null;
  const storedMachineByProcess = new Map<string, string>();
  for (const r of procRecords ?? []) {
    if (r.isActive === false) continue;
    const label = r.category || r.operation || r.processGroup;
    if (label && r.machineName) storedMachineByProcess.set(label, r.machineName);
  }
  const costRecs = cost?.processLines?.length
    ? cost.processLines.map((l) => ({
        process: l.process,
        estimated_time_sec: l.cycleTimeMin * 60,
      }))
    : null;
  // (not null/undefined): `??` only falls through on nullish, not on falsy
  type TreeRec = {
    process: string;
    estimated_time_sec?: number | null;
    machineClass?: string | null;
  };
  const recs: TreeRec[] =
    (overrideRecs && overrideRecs.length > 0 ? overrideRecs : null) ??
    (storedRecs && storedRecs.length > 0 ? storedRecs : null) ??
    (fgRecs && fgRecs.length > 0 ? fgRecs : null) ??
    costRecs ??
    [];

  const isMachiningFamily = isMachiningTreeFamily(family);
  const asSupplied = cost?.sourceComponent
    ? asSuppliedOccurrences(fg, asSuppliedFaceIdsOf(cost))
    : [];
  const suppliedCount = new Map<string, number>();
  for (const o of asSupplied)
    suppliedCount.set(o.featureId, (suppliedCount.get(o.featureId) ?? 0) + 1);
  const v2All = (fg?.feature_graph_v2?.features ?? []).filter(
    (f) => (suppliedCount.get(f.id) ?? 0) < f.occurrences.length,
  );
  const v2ById = new Map(v2All.map((f) => [f.id, f]));
  const lineForRec = (rec: TreeRec, recIndex: number) => {
    const lines = cost?.processLines ?? [];
    const named = lines.filter((l) => l.process === rec.process);
    if (named.length > 0) {
      const nth = recs.slice(0, recIndex).filter((r) => r.process === rec.process).length;
      return named[nth] ?? named[0];
    }
    if (!rec.machineClass) return undefined;
    const onClass = lines.filter((l) => l.machineClass === rec.machineClass);
    return onClass.length === 1 ? onClass[0] : undefined;
  };
  const claimedIds = new Set(
    recs.flatMap((r, i) => {
      const line = lineForRec(r, i);
      return [
        ...(line?.featureBreakdown ?? []).flatMap((b) => [
          ...(b.featureIds ?? []),
          ...(b.occurrenceRefs ?? []).map((o) => o.featureId),
        ]),
        ...(line?.featureOperations ?? []).flatMap((g) =>
          g.instances.flatMap((x) => (x.featureId ? [x.featureId] : [])),
        ),
      ];
    }),
  );

  const wholePieceRow = {
    mark: { wholePart: true as const },
    attr: {
      name: 'Acts on',
      value: 'The whole part: this operation is tied to no single feature',
    },
  };

  const featureLeaf = (
    idPrefix: string,
    f: FeatureNodeV2,
    machine: string,
    alone = false,
  ): ProcessTreeNode => {
    const occ = f.occurrences.length;
    const dia = f.diameter_mm != null ? ` Ø${f.diameter_mm.toFixed(1)}` : '';
    const showVariant = !!f.variant && !(alone && f.variant === 'default');
    const variant = showVariant ? ` (${f.variant})` : '';
    const operations = operationsLabel(featureOperations(f));
    return {
      id: `${idPrefix}_${f.id}`,
      kind: 'feature',
      label: `${operations || String(f.feature_type)}${variant}${dia} ×${occ}`,
      factory,
      machine,
      v2FeatureIds: [f.id],
      attrs: [
        { name: 'Feature', value: String(f.feature_type) },
        ...(showVariant ? [{ name: 'Variant', value: f.variant as string }] : []),
        ...(operations ? [{ name: 'Operation', value: operations }] : []),
        { name: 'Occurrences', value: String(occ) },
        ...(f.diameter_mm != null
          ? [{ name: 'Diameter', value: `${f.diameter_mm.toFixed(1)} mm` }]
          : []),
      ],
      ...(occ > 1
        ? {
            children: f.occurrences.map((o, i) =>
              occurrenceLeaf(`${idPrefix}_${f.id}`, f, o, i, machine),
            ),
          }
        : {}),
    };
  };
  const occurrenceLeaf = (
    idPrefix: string,
    f: FeatureNodeV2,
    o: FeatureNodeV2['occurrences'][number],
    i: number,
    machine: string,
  ): ProcessTreeNode => {
    const m = o as unknown as {
      diameter_mm?: number | null;
      depth_mm?: number | null;
      area_mm2?: number | null;
      length_mm?: number | null;
    };
    const size = m.diameter_mm != null ? ` Ø${m.diameter_mm.toFixed(1)}` : '';
    return {
      id: `${idPrefix}_occ${i}`,
      kind: 'feature',
      label: `${String(f.feature_type)} ${i + 1}${size}`,
      factory,
      machine,
      v2Occurrences: [{ featureId: f.id, occurrenceIndex: i }],
      attrs: [
        { name: 'Feature', value: String(f.feature_type) },
        ...(m.diameter_mm != null
          ? [{ name: 'Diameter', value: `${m.diameter_mm.toFixed(2)} mm` }]
          : []),
        ...(m.depth_mm != null
          ? [{ name: 'Depth', value: `${m.depth_mm.toFixed(2)} mm` }]
          : []),
        ...(m.area_mm2 != null
          ? [{ name: 'Area', value: `${m.area_mm2.toFixed(1)} mm²` }]
          : []),
        ...(m.length_mm != null
          ? [{ name: 'Length', value: `${m.length_mm.toFixed(1)} mm` }]
          : []),
        { name: 'Faces', value: String(o.face_ids.length) },
      ],
    };
  };
  const typeGroupNodes = (
    idPrefix: string,
    features: FeatureNodeV2[],
    machine: string,
  ): ProcessTreeNode[] =>
    groupFeaturesByType(features).map((g) => {
      const members = g.variants.flatMap((v) => v.features);
      if (members.length === 1) {
        const only = featureLeaf(idPrefix, members[0]!, machine, true);
        return {
          ...only,
          id: `${idPrefix}_${g.type}`,
          label: `${g.type} ×${g.occurrenceCount}`,
        };
      }
      return {
        id: `${idPrefix}_${g.type}`,
        kind: 'feature' as const,
        label: `${g.type} ×${g.occurrenceCount}`,
        factory,
        machine,
        v2FeatureIds: members.map((f) => f.id),
        attrs: [
          { name: 'Count', value: String(g.occurrenceCount) },
          ...g.variants.map((v) => ({ name: v.variant, value: `×${v.occurrenceCount}` })),
        ],
        children: members.map((f) => featureLeaf(`${idPrefix}_${g.type}`, f, machine)),
      };
    });

  const catalogOperationNodes = (
    idPrefix: string,
    line:
      | {
          catalogOperations?: CostSummaryDto['processLines'][number]['catalogOperations'];
        }
      | undefined,
    machine: string,
  ): ProcessTreeNode[] => {
    if (!showsCatalogOperations(family) || !line?.catalogOperations?.length) return [];
    const withMachine = (n: OperationTreeNode): ProcessTreeNode => ({
      ...n,
      factory,
      machine,
      ...(n.children ? { children: n.children.map(withMachine) } : {}),
    });
    const operations =
      family === 'plastic_molded'
        ? moldedOperationRows(line.catalogOperations)
        : line.catalogOperations;
    return sheetMetalOperationNodes(idPrefix, operations).map(withMachine);
  };

  const firstStepIdx = recs.findIndex((r, i) => !makesNoFeature(r, lineForRec(r, i)));

  const operations: ProcessTreeNode[] = recs.map((rec, opIdx) => {
    const isFirstOpForMolded = family === 'plastic_molded' && opIdx === 0;

    const matchedCostLine = lineForRec(rec, opIdx);
    const machine =
      storedMachineByProcess.get(rec.process) ??
      matchedCostLine?.machineName ??
      'Not set';
    const breakdown = matchedCostLine?.featureBreakdown ?? [];
    const rowTime = (sec: number): { name: string; value: string }[] =>
      matchedCostLine?.camTime ? [] : [{ name: 'Time', value: formatEstCycleTime(sec) }];
    const featureNodes: ProcessTreeNode[] = [];
    let stepAttrs: { name: string; value: string }[] | undefined;

    featureNodes.push(
      ...catalogOperationNodes(`catop_${opIdx}`, matchedCostLine, machine),
    );

    if (matchedCostLine?.gdtCallouts?.length) {
      featureNodes.push(
        ...gdtCalloutNodes(`gdt_${opIdx}`, matchedCostLine.gdtCallouts).map((n) => ({
          ...n,
          factory,
          machine,
        })),
      );
    }

    if (matchedCostLine?.formsPartFeatures && featureNodes.length === 0) {
      featureNodes.push(...typeGroupNodes(`formed_${opIdx}`, v2All, machine));
    }

    if (isMachiningFamily && (matchedCostLine?.featureOperations?.length ?? 0) > 0) {
      matchedCostLine!.featureOperations!.forEach((g, i) => {
        featureNodes.push({
          id: `castop_${opIdx}_${i}`,
          kind: 'feature',
          label: `${g.featureType} ×${g.instances.length}`,
          factory,
          machine,
          v2Occurrences: g.instances
            .filter((x) => x.featureId)
            .map((x) => ({
              featureId: x.featureId!,
              occurrenceIndex: x.occurrenceIndex,
            })),
          attrs: [
            { name: 'Operation', value: g.operation ?? 'Undetermined' },
            { name: 'Why', value: g.reason },
          ],
          children: g.instances.map((x, j) => ({
            id: `castop_${opIdx}_${i}_${j}`,
            kind: 'feature' as const,
            label: x.label,
            factory,
            machine,
            ...(x.featureId
              ? {
                  v2Occurrences: [
                    { featureId: x.featureId, occurrenceIndex: x.occurrenceIndex },
                  ],
                }
              : {}),
          })),
        });
      });
      breakdown.forEach((b, i) => {
        if (b.featureType !== 'cam_estimate' || (b.faceIds ?? []).length === 0) return;
        featureNodes.push({
          id: `machining_occ_${opIdx}_${i}`,
          kind: 'feature',
          label: stepRowLabel(b.name, rec.process),
          factory,
          machine,
          faceOccurrences: [b.faceIds ?? []],
          attrs: rowTime(b.timeSec),
        });
      });
      if (opIdx === firstStepIdx && firstStepHoldsUnclaimedFeatures(family)) {
        const unlisted = v2All.filter((f) => !claimedIds.has(f.id));
        if (unlisted.length > 0) {
          featureNodes.push({
            id: `machining_unlisted_${opIdx}`,
            kind: 'feature',
            factory,
            machine,
            label: `Listed by no operation ×${unlisted.reduce((n, f) => n + f.occurrences.length, 0)}`,
            v2FeatureIds: unlisted.map((f) => f.id),
            attrs: [
              {
                name: 'Why',
                value:
                  'No operation of this route lists these features: its NC programs state none of their faces, and the reference catalog gives the machine no operation of the route for them.',
              },
            ],
            children: typeGroupNodes(`machining_type_${opIdx}`, unlisted, machine),
          });
        }
      }
    } else if (isMachiningFamily) {
      if (
        breakdown.some(
          (b) => (b.occurrenceRefs ?? []).length > 0 || (b.faceIds ?? []).length > 0,
        )
      ) {
        breakdown.forEach((b, i) => {
          const refs = (b.occurrenceRefs ?? []).filter(
            (r) => v2ById.get(r.featureId)?.occurrences[r.occurrenceIndex],
          );
          const faces = b.faceIds ?? [];
          const ids =
            refs.length > 0 || faces.length > 0
              ? []
              : (b.featureIds ?? []).filter((id) => v2ById.has(id));
          const whole = refs.length === 0 && faces.length === 0 && ids.length === 0;
          featureNodes.push({
            id: `machining_occ_${opIdx}_${i}`,
            kind: 'feature',
            label: stepRowLabel(b.name, rec.process),
            factory,
            machine,
            ...(refs.length > 0
              ? { v2Occurrences: refs }
              : faces.length > 0
                ? { faceOccurrences: [faces] }
                : ids.length > 0
                  ? { v2FeatureIds: ids }
                  : wholePieceRow.mark),
            attrs: [...rowTime(b.timeSec), ...(whole ? [wholePieceRow.attr] : [])],
          });
        });
      } else if (breakdown.some((b) => (b.featureIds ?? []).length > 0)) {
        breakdown.forEach((b, i) => {
          const feats = (b.featureIds ?? [])
            .map((id) => v2ById.get(id))
            .filter((f): f is FeatureNodeV2 => f != null);
          featureNodes.push({
            id: `machining_line_${opIdx}_${i}`,
            kind: 'feature',
            label: stepRowLabel(b.name, rec.process),
            factory,
            machine,
            ...(feats.length > 0
              ? { v2FeatureIds: feats.map((f) => f.id) }
              : wholePieceRow.mark),
            attrs: [
              { name: 'Count', value: String(b.count) },
              ...rowTime(b.timeSec),
              ...(feats.length > 0 ? [] : [wholePieceRow.attr]),
            ],
            ...(feats.length > 0
              ? {
                  children: typeGroupNodes(
                    `machining_type_${opIdx}_${i}`,
                    feats,
                    machine,
                  ),
                }
              : {}),
          });
        });
      } else if (opIdx === firstStepIdx && firstStepHoldsUnclaimedFeatures(family)) {
        const unclaimed = v2All.filter((f) => !claimedIds.has(f.id));
        featureNodes.push(
          ...typeGroupNodes(`machining_type_${opIdx}`, unclaimed, machine),
        );
      }
    } else if (isFirstOpForMolded) {
      const wall = summary.wallThicknessNominalMm ?? null;
      const wallMin = summary.wallThicknessMinMm;
      const wallMax = summary.wallThicknessMaxMm;
      const bossCount = summary.holeOrBossCount ?? 0;
      const ribCount = summary.ribCount ?? summary.ribCountProxy ?? 0;
      const volMm3 = (item.volume as number | null | undefined) ?? 0;
      const densityGcm3 = materialDensityGcm3 ?? null;
      const massG =
        volMm3 > 0 && densityGcm3 != null
          ? Math.round((volMm3 / 1e3) * densityGcm3 * 10) / 10
          : 0;
      const undercutCount = summary.undercutFaceCount ?? 0;
      const undraftedCount = summary.undraftedFaceCount ?? 0;
      const avgDraftDeg = summary.avgDraftAngleDeg ?? null;
      const partingComplexity = summary.partingComplexity ?? null;

      stepAttrs = [
        { name: 'Volume', value: volMm3 > 0 ? `${fmtInt(volMm3)} mm³` : 'Not set' },
        { name: 'Est. mass', value: massG > 0 ? `${massG} g (net part)` : 'Not set' },
        ...(wall != null ? [{ name: 'Wall nom.', value: `${fmt(wall, 1)} mm` }] : []),
        ...(wallMin != null && wallMax != null
          ? [{ name: 'Wall range', value: `${fmt(wallMin, 1)} – ${fmt(wallMax, 1)} mm` }]
          : []),
        ...(partingComplexity != null
          ? [
              {
                name: 'Parting complexity',
                value: `${Math.round(partingComplexity * 100)}%`,
              },
            ]
          : []),
        ...(bossCount > 0 ? [{ name: 'Bosses / holes', value: String(bossCount) }] : []),
        ...(ribCount > 0 ? [{ name: 'Ribs (detected)', value: String(ribCount) }] : []),
      ];

      if (undercutCount > 0) {
        featureNodes.push({
          id: 'feat_im_undercut',
          kind: 'feature',
          label: `Undercuts (${undercutCount} face${undercutCount > 1 ? 's' : ''})`,
          factory,
          machine,
          attrs: [
            { name: 'Classification', value: 'Back-angle >5° opposing pull direction' },
            { name: 'Action', value: 'Click to highlight in 3D viewer' },
          ],
        });
      }
      if (undraftedCount > 0) {
        featureNodes.push({
          id: 'feat_im_undrafted',
          kind: 'feature',
          label: `Undrafted Faces (${undraftedCount})`,
          factory,
          machine,
          attrs: [
            { name: 'Classification', value: 'Draft angle <0.3°' },
            ...(avgDraftDeg != null
              ? [{ name: 'Part avg. draft angle', value: `${fmt(avgDraftDeg, 2)}°` }]
              : []),
            { name: 'Action', value: 'Click to highlight in 3D viewer' },
          ],
        });
      }
    }

    if (featureNodes.length === 0 && matchedCostLine?.actsOnWholePart) {
      featureNodes.push({
        id: `whole_part_${opIdx}`,
        kind: 'feature',
        label: wholePartLabel(family),
        factory,
        machine,
        wholePart: true,
      });
    }

    const secondary =
      featureNodes.length === 0
        ? secondaryLines?.find((l) => l.process === rec.process && l.status === 'costed')
        : undefined;
    if (secondary) {
      const feats = secondary.featureIds
        .map((id) => v2ById.get(id))
        .filter((f): f is FeatureNodeV2 => f != null);
      if (feats.length > 0)
        featureNodes.push(...typeGroupNodes(`secfeat_${opIdx}`, feats, machine));
      else if (secondary.highlight === 'whole_part') {
        featureNodes.push({
          id: `secondary_part_${opIdx}`,
          kind: 'feature',
          label: 'Whole part surface',
          factory,
          machine,
          wholePart: true,
          attrs: secondary.trace.map((t) => ({
            name: t.label,
            value: `${t.value}${t.unit ? ` ${t.unit}` : ''}`,
          })),
        });
      }
    }

    if (featureNodes.length === 0 && breakdown.length > 0 && showsStepTextRows(family)) {
      breakdown.forEach((b, i) => {
        const ids = (b.featureIds ?? []).filter((id) => v2ById.has(id));
        featureNodes.push({
          id: `line_${opIdx}_${i}`,
          kind: 'feature',
          label: stepRowLabel(b.name, rec.process),
          factory,
          machine,
          ...(ids.length > 0 ? { v2FeatureIds: ids } : {}),
          ...((b.componentIds ?? []).length > 0 ? { componentIds: b.componentIds } : {}),
          attrs: [{ name: 'Count', value: String(b.count) }, ...rowTime(b.timeSec)],
        });
      });
    }
    if (featureNodes.length === 0 && showsStepTextRows(family)) {
      featureNodes.push({
        id: `nodata_${opIdx}`,
        kind: 'feature',
        label: 'No feature data',
        factory,
        machine,
        attrs: [
          {
            name: 'Reason',
            value: matchedCostLine
              ? 'The cost engine reports no per-feature breakdown for this step.'
              : 'No live cost line for this step yet - nothing to break down.',
          },
        ],
      });
    }

    const instanceCount = breakdown.filter(
      (b) => (b.occurrenceRefs ?? []).length > 0,
    ).length;
    const label = instanceCount > 0 ? `${rec.process} [${instanceCount}]` : rec.process;
    const held = isMachiningFamily
      ? stepSetups(matchedCostLine, cost?.setupsByMachine)
      : null;
    const attrs = [
      ...(stepAttrs ?? []),
      ...(held
        ? [
            { name: 'Setups', value: held.text },
            { name: 'Why', value: held.why },
          ]
        : []),
    ];
    return {
      id: `op_${opIdx}`,
      kind: 'operation',
      label,
      factory,
      machine,
      ...(held ? { setups: held.text, setupsWhy: held.why } : {}),
      ...(attrs.length > 0 ? { attrs } : {}),
      children: featureNodes,
    };
  });
  const opGroups = recs.map((rec, i) => lineForRec(rec, i)?.processGroup ?? groupLabel);

  const diThreadSpecs = isMachiningFamily
    ? ((item.drawingIntelligence as any)?.threads as
        { size: string; pitch: number; count: number }[] | undefined)
    : undefined;
  if (diThreadSpecs && diThreadSpecs.length > 0) {
    const tappingIdx = recs.findIndex((r) => r.process === 'Tapping');
    const tappingOp = tappingIdx >= 0 ? operations[tappingIdx] : undefined;
    const tappingMachine: string = tappingOp?.machine ?? 'Not set';
    const threadChildren: ProcessTreeNode[] = diThreadSpecs.map((t, i) => {
      const holes = tappedHolesOfThread(v2All, t.size);
      return {
        id: `thread_di_${i}`,
        kind: 'feature' as const,
        label: `${t.size} ×${t.count}`,
        factory,
        machine: tappingMachine,
        source: 'drawing_intelligence',
        ...(holes.length > 0 ? { v2Occurrences: holes } : {}),
        attrs: [
          { name: 'Specification', value: `${t.size} × ${t.pitch}` },
          { name: 'Count', value: String(t.count) },
          { name: 'In the 3D model', value: threadInModelText(holes.length) },
        ],
      };
    });
    const allCalloutHoles = threadChildren.flatMap((row) => row.v2Occurrences ?? []);
    const threadSubOp: ProcessTreeNode = {
      id: 'thread_features',
      kind: 'feature',
      label: 'Drawing thread callouts',
      factory,
      machine: tappingMachine,
      ...(allCalloutHoles.length > 0 ? { v2Occurrences: allCalloutHoles } : {}),
      children: threadChildren,
    };
    if (tappingOp) {
      tappingOp.children = [...(tappingOp.children ?? []), threadSubOp];
    } else {
      const deburrIdx = operations.findIndex((op) => op.label === 'Deburring');
      operations.splice(deburrIdx >= 0 ? deburrIdx : operations.length, 0, {
        id: 'op_threads',
        kind: 'operation',
        label: 'Threaded Features',
        factory,
        machine: 'Not set',
        children: [threadSubOp],
      });
    }
  }

  const gapLineByOpId = new Map<
    string,
    NonNullable<typeof cost>['processLines'][number]
  >();
  const gapProcessLines = (cost?.processLines ?? []).filter(
    (l) => l.physicsGap && !operations.some((op) => op.label === l.process),
  );
  for (const l of gapProcessLines) {
    const gap = l.physicsGap!;
    const reasonText = gap.gapType === 'missing_lookup' ? gap.requiredAction : gap.reason;
    gapLineByOpId.set(`op_gap_${l.process}`, l);
    const recognised = catalogOperationNodes(`catop_gap_${l.process}`, l, 'Not applied');
    operations.push({
      id: `op_gap_${l.process}`,
      kind: 'operation',
      label: `${l.process} · unresolved`,
      processName: l.process,
      factory,
      machine: 'Not applied',
      attrs: [{ name: 'Reason', value: reasonText }],
      ...(recognised.length > 0 ? { children: recognised } : {}),
    });
  }

  if (cost?.sourceComponent && asSupplied.length > 0) {
    const source = cost.sourceComponent;
    operations.unshift({
      id: 'op_as_supplied',
      kind: 'operation',
      label: AS_SUPPLIED_STEP,
      processName: AS_SUPPLIED_STEP,
      factory,
      machine: source.name,
      attrs: [
        { name: 'Source component', value: source.name },
        { name: 'Occurrences', value: String(asSupplied.length) },
      ],
      children: asSupplied.map((o) => ({
        id: `as_supplied_${o.featureId}_${o.occurrenceIndex}`,
        kind: 'feature' as const,
        label: `${o.featureType} ${o.occurrenceIndex + 1}`,
        factory,
        machine: source.name,
        v2Occurrences: [{ featureId: o.featureId, occurrenceIndex: o.occurrenceIndex }],
        attrs: [
          { name: 'Feature', value: o.featureType },
          { name: 'Faces', value: String(o.faceIds.length) },
          { name: 'Machined', value: 'No: as supplied' },
        ],
      })),
    });
  }

  const stock = cost?.stockMachining?.stock;
  if (cost?.stockMachining && stock) {
    const supplied = materialStockFeatures(cost.stockMachining);
    operations.unshift({
      id: 'op_material_stock',
      kind: 'operation',
      label: MATERIAL_STOCK_STEP,
      processName: MATERIAL_STOCK_STEP,
      factory,
      machine: stock.sizeLabel,
      attrs: [
        { name: 'Stock', value: stock.sizeLabel },
        { name: 'Allowance', value: allowanceLine(stock) },
        { name: 'Piece', value: pieceLine(stock) },
        { name: 'Yield', value: yieldLine(stock, quotedDropoff(cost.stockMachining)) },
        { name: 'Cost', value: "In the part's material cost" },
      ],
      children:
        supplied.length > 0
          ? supplied.map((f) => ({
              id: `material_stock_${f.key}`,
              kind: 'feature' as const,
              label: f.label,
              factory,
              machine: stock.sizeLabel,
              faceOccurrences: [f.faceIds],
              attrs: [
                { name: 'Faces', value: String(f.faceIds.length) },
                { name: 'Machined', value: 'No: as supplied' },
              ],
            }))
          : [
              {
                id: 'material_stock_none',
                kind: 'feature' as const,
                label: 'No as-supplied faces',
                factory,
                machine: stock.sizeLabel,
                attrs: [
                  {
                    name: 'Why',
                    value:
                      'Every side of the part carries stock allowance, so the machine finishes every face.',
                  },
                ],
              },
            ],
    });
  }

  const place = (container: ProcessTreeNode[], op: ProcessTreeNode) => {
    const last = container[container.length - 1];
    if (
      last &&
      last.kind === 'operation' &&
      op.kind === 'operation' &&
      last.id.startsWith('op_') &&
      op.id.startsWith('op_') &&
      last.label === op.label &&
      last.machine === op.machine
    ) {
      const wholeRows = new Set(
        (last.children ?? []).filter((c) => c.wholePart).map((c) => c.label),
      );
      last.children = [
        ...(last.children ?? []),
        ...(op.children ?? []).filter((c) => !(c.wholePart && wholeRows.has(c.label))),
      ];
      return;
    }
    container.push(op);
  };

  const groups: ProcessTreeNode[] = [];
  operations.forEach((op) => {
    const idx = recs.findIndex((_, i) => op.id === `op_${i}`);
    const line = idx >= 0 ? lineForRec(recs[idx]!, idx) : gapLineByOpId.get(op.id);
    const name = idx >= 0 ? opGroups[idx]! : (line?.processGroup ?? groupLabel);
    let g = groups.find((x) => x.label === name);
    if (!g) {
      g = {
        id: `grp_${groups.length}`,
        kind: 'group',
        label: name,
        factory,
        children: [],
      };
      groups.push(g);
    }
    const route = line?.processRoute;
    if (route && route !== line?.process && name !== groupLabel) {
      let parent = g.children!.find(
        (c) => c.kind === 'operation' && c.label === route && c.id.startsWith('route_'),
      );
      if (!parent) {
        parent = {
          id: `route_${g.id}_${route}`,
          kind: 'operation',
          label: route,
          factory,
          machine: op.machine ?? 'Not set',
          children: [],
        };
        g.children!.push(parent);
      }
      place(parent.children!, op);
      return;
    }
    place(g.children!, op);
  });
  const flat =
    family === 'plastic_molded' && groups.length === 1 && groups[0]?.label === groupLabel;
  const routeSetups = isMachiningFamily
    ? fmtSetups(cost?.setupCount, cost?.setupsByMachine)
    : null;
  return {
    id: 'root',
    kind: 'part',
    label: item.name,
    factory,
    ...(routeSetups
      ? {
          setups: routeSetups,
          setupsWhy:
            "How many times the part is held on the route's machines: a mill's clampings, a lathe's chuckings.",
        }
      : {}),
    children: flat ? (groups[0]?.children ?? []) : groups,
  };
}
