import type { PlasticPullDirection, PullAxis } from '@/lib/api/plastic-pull-direction';

export const PULL_AXES: readonly PullAxis[] = ['x', 'y', 'z'];
export const REASON_MIN = 3;
export const REASON_MAX = 500;

export function pullDirectionError(
  input: { axis: string; reason: string },
  current: PullAxis | null,
): string | null {
  if (!PULL_AXES.includes(input.axis as PullAxis))
    return 'Choose the axis the mold opens along: X, Y or Z.';
  if (input.axis === current)
    return `The pull direction is already ${input.axis.toUpperCase()}.`;
  const reason = input.reason.trim();
  if (reason.length < REASON_MIN)
    return `Say why the automatic choice is overridden (at least ${REASON_MIN} characters).`;
  if (reason.length > REASON_MAX)
    return `The reason is too long (at most ${REASON_MAX} characters).`;
  return null;
}

export function heldBack(
  d: PlasticPullDirection | undefined,
): { axis: PullAxis; notice: string } | null {
  if (!d?.declaredAxis || d.status !== 'needs_confirmation') return null;
  return {
    axis: d.declaredAxis,
    notice: d.notice ?? 'The pull direction is not applied.',
  };
}

export function describePullDirection(d: PlasticPullDirection | undefined): string {
  if (d?.axis) return `Fixed to ${d.axis.toUpperCase()} by an engineer`;
  const held = heldBack(d);
  if (held)
    return `Automatic for now: the pull direction ${held.axis.toUpperCase()} is held back`;
  return 'Automatic: the CAD engine chooses (fewest undercut faces, then the largest projected area)';
}
