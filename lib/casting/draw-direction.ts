import type {
  CastingAnalysisSummary,
  CastingDrawDirection,
  DrawAxis,
  DrawDirection,
} from "@/lib/api/casting-analyses";

export const DRAW_AXES: readonly DrawAxis[] = ["x", "y", "z"];
export const REASON_MIN = 3;
export const REASON_MAX = 500;

export function analysesForDirection<
  T extends Pick<CastingAnalysisSummary, "drawDirection">,
>(list: readonly T[], direction: DrawDirection): T[] {
  return list.filter((a) => a.drawDirection === direction);
}

export const directionOf = (d: CastingDrawDirection | undefined): DrawDirection =>
  d?.axis ?? "auto";

export function drawDirectionError(
  input: { axis: string; reason: string },
  current: DrawAxis | null,
): string | null {
  if (!DRAW_AXES.includes(input.axis as DrawAxis))
    return "Choose the axis the mould opens along: X, Y or Z.";
  if (input.axis === current)
    return `The draw direction is already ${input.axis.toUpperCase()}.`;
  const reason = input.reason.trim();
  if (reason.length < REASON_MIN)
    return `Say why the automatic choice is overridden (at least ${REASON_MIN} characters).`;
  if (reason.length > REASON_MAX)
    return `The reason is too long (at most ${REASON_MAX} characters).`;
  return null;
}

export function heldBack(
  d: CastingDrawDirection | undefined,
): { axis: DrawAxis; notice: string; pending: boolean } | null {
  if (!d?.declaredAxis || !d.status || d.status === "in_force") return null;
  return {
    axis: d.declaredAxis,
    notice: d.notice ?? "The draw direction is not applied.",
    pending: d.status === "pending",
  };
}

export function describeDrawDirection(
  d: CastingDrawDirection | undefined,
  autoAxis: DrawAxis | null,
): string {
  if (d?.axis) return `Fixed to ${d.axis.toUpperCase()} by an engineer`;
  const held = heldBack(d);
  if (held)
    return `Automatic for now: the draw direction ${held.axis.toUpperCase()} is held back`;
  return autoAxis
    ? `Automatic: the worker chose ${autoAxis.toUpperCase()} (fewest hidden regions, then shallowest)`
    : "Automatic: the worker chooses (fewest hidden regions, then shallowest)";
}
