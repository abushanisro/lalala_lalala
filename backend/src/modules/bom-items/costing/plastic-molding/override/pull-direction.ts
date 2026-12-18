export type PullAxis = 'x' | 'y' | 'z';

export const PULL_AXES: readonly PullAxis[] = ['x', 'y', 'z'];

export const isPullAxis = (v: unknown): v is PullAxis =>
  typeof v === 'string' && (PULL_AXES as readonly string[]).includes(v);

export interface PullDirectionView {
  axis: PullAxis | null;
  declaredAxis: PullAxis | null;
  reason: string | null;
  setBy: string | null;
  setAt: string | null;
  status: 'automatic' | 'in_force' | 'needs_confirmation';
  notice: string | null;
}

export const AUTOMATIC_PULL_DIRECTION: PullDirectionView = {
  axis: null,
  declaredAxis: null,
  reason: null,
  setBy: null,
  setAt: null,
  status: 'automatic',
  notice: null,
};

export function pullDirectionView(
  row: {
    axis: unknown;
    reason: string;
    set_by: string;
    set_at: string;
    source_path: string | null;
  } | null,
  currentPath: string | null,
): PullDirectionView {
  if (!row || !isPullAxis(row.axis)) return AUTOMATIC_PULL_DIRECTION;
  const base = {
    declaredAxis: row.axis,
    reason: row.reason,
    setBy: row.set_by,
    setAt: row.set_at,
  };
  if (currentPath == null || row.source_path === currentPath)
    return { ...base, axis: row.axis, status: 'in_force', notice: null };
  return {
    ...base,
    axis: null,
    status: 'needs_confirmation',
    notice:
      'The 3D file was replaced, so the pull direction chosen on the earlier file is not applied. Confirm it for the new file or remove it.',
  };
}
