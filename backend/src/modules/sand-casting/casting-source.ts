export const CASTING_SOURCE_COLUMNS = 'file_3d_path, file_step_path';

export function castingSourcePath(item: {
  file_3d_path?: string | null;
  file_step_path?: string | null;
}): string | null {
  return item.file_step_path || item.file_3d_path || null;
}
