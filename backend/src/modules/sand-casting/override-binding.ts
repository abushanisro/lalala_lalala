import { compareGeometry, type GeometryFingerprint } from './geometry-fingerprint';

export type OverrideBinding =
  | { state: 'in_force'; basis: 'same_file' | 'same_geometry'; notice: null }
  | { state: 'pending'; notice: string }
  | { state: 'needs_confirmation'; notice: string };

export function overrideBinding(input: {
  override: { sourcePath: string | null; geometry: GeometryFingerprint | null };
  currentPath: string | null;
  current: GeometryFingerprint | null;
}): OverrideBinding {
  const { override, currentPath, current } = input;
  if (currentPath == null || override.sourcePath === currentPath)
    return { state: 'in_force', basis: 'same_file', notice: null };
  if (override.geometry == null) {
    return {
      state: 'needs_confirmation',
      notice:
        'The 3D file was replaced, and the geometry this draw direction was chosen on was not recorded, so it cannot be checked against the new file. Confirm it for the new file or remove it.',
    };
  }
  if (current == null) {
    return {
      state: 'pending',
      notice:
        'The 3D file was replaced: the draw direction applies again if the new file is the same geometry, which is checked when its analysis is done.',
    };
  }
  const { same, differences } = compareGeometry(override.geometry, current);
  return same
    ? { state: 'in_force', basis: 'same_geometry', notice: null }
    : {
        state: 'needs_confirmation',
        notice: `The 3D file was replaced by a different geometry (${differences.join('; ')}): the draw direction is not applied. Confirm it for the new file or remove it.`,
      };
}
