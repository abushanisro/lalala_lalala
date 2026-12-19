import { z } from 'zod';

import type {
  RouteResultDto,
  ProcessLineCost,
  ProcessIncompatibility,
} from '@/lib/api/hooks/useBOMItems';

export interface RouteNode {
  id: string;
  label: string;
  kind: 'required' | 'optional' | 'repeated';
  processFamily: 'cutting' | 'forming';
  selectable: boolean;
  selectionNote: string | null;
  toolingVolumeNote: string | null;
  feasible: boolean;
  infeasibleReason: string | null;
  processIncompatibilities: ProcessIncompatibility[];
  incompatible: boolean;
  compatibilityWarnings: string[];
  cost: number | null;
  cycleTimeMin: number | null;
  setupCount?: number | null;
  machines?: readonly { label: string; setups: number }[];
  machineName: string | null;
  hourlyRate: number | null;
  machineClass: string | null;
  badges: { lowestCost: boolean; fastest: boolean; bestQuality: boolean };
  children: RouteNode[];
}

const processLineSchema = z.object({
  process: z.string(),
  machineClass: z.string(),
  machineName: z.string().nullable().optional(),
  hourlyRate: z.number(),
  totalCost: z.number(),
  cycleTimeMin: z.number(),
});

const routeResultSchema = z.object({
  routeId: z.string(),
  routeLabel: z.string(),
  processFamily: z.enum(['cutting', 'forming']),
  toolingVolumeNote: z.string().nullable(),
  processLines: z.array(processLineSchema),
  totalCost: z.number().nullable(),
  isFeasible: z.boolean(),
  cycleTimes: z.object({ totalMin: z.number() }),
  badges: z.object({
    lowestCost: z.boolean(),
    fastest: z.boolean(),
    bestQuality: z.boolean(),
  }),
  capability: z.object({ warnings: z.array(z.string()) }).passthrough(),
  compatibility: z
    .object({
      status: z.enum(['compatible', 'incompatible']),
      warnings: z.array(z.string()),
    })
    .nullable()
    .optional(),
  featureRecognition: z
    .object({
      incompatibilities: z.array(
        z.object({
          featureType: z.string(),
          variant: z.string(),
          count: z.number(),
          featureIds: z.array(z.string()),
          kind: z.enum(['not_in_process_vocabulary', 'no_operation_can_make']),
          reason: z.string(),
        }),
      ),
    })
    .nullable()
    .optional(),
});

export class RouteTreeValidationError extends Error {
  constructor(
    message: string,
    public readonly issues: z.ZodIssue[],
  ) {
    super(message);
    this.name = 'RouteTreeValidationError';
  }
}

function leafNode(routeId: string, line: ProcessLineCost, index: number): RouteNode {
  return {
    id: `${routeId}:${String(index)}`,
    label: line.process,
    kind: 'required',
    processFamily: 'cutting',
    selectable: false,
    selectionNote: null,
    toolingVolumeNote: null,
    feasible: true,
    infeasibleReason: null,
    processIncompatibilities: [],
    incompatible: false,
    compatibilityWarnings: [],
    cost: line.totalCost,
    cycleTimeMin: line.cycleTimeMin,
    machineName: line.machineName ?? null,
    hourlyRate: line.hourlyRate,
    machineClass: line.machineClass,
    badges: { lowestCost: false, fastest: false, bestQuality: false },
    children: [],
  };
}

export function adaptRoutesToTree(routes: RouteResultDto[]): RouteNode[] {
  const parsed = z.array(routeResultSchema).safeParse(routes);
  if (!parsed.success) {
    throw new RouteTreeValidationError(
      `adaptRoutesToTree: received a malformed route-comparison result (${String(parsed.error.issues.length)} issue(s))`,
      parsed.error.issues,
    );
  }

  return routes.map((route) => routeNode(route));
}

function routeNode(route: RouteResultDto): RouteNode {
  const main =
    route.processLines.find((line) => line.formsPartFeatures) ?? route.processLines[0];
  return {
    id: route.routeId,
    label: route.routeLabel,
    kind: 'required',
    processFamily: route.processFamily,
    selectable: route.processFamily === 'cutting' || route.processFamily === 'forming',
    selectionNote: null,
    toolingVolumeNote: route.toolingVolumeNote,
    feasible: route.isFeasible,
    infeasibleReason: route.isFeasible
      ? null
      : route.capability.warnings.join('; ') || 'Not capable for this part',
    processIncompatibilities: route.featureRecognition?.incompatibilities ?? [],
    incompatible: route.compatibility?.status === 'incompatible',
    compatibilityWarnings: route.compatibility?.warnings ?? [],
    cost: route.totalCost,
    cycleTimeMin: route.processLines.length > 0 ? route.cycleTimes.totalMin : null,
    setupCount: route.setupCount ?? null,
    machines: (route.setupsByMachine ?? []).map(({ label, setups }) => ({
      label,
      setups,
    })),
    machineName: main?.machineName ?? null,
    hourlyRate: main?.hourlyRate ?? null,
    machineClass: main?.machineClass ?? null,
    badges: { ...route.badges },
    children: route.processLines.map((line, i) => leafNode(route.routeId, line, i)),
  };
}
