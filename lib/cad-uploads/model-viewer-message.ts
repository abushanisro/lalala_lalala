import type { BOMItem } from '@/lib/api/hooks/useBOMItems';

export function modelViewerMessage(
  item: Pick<BOMItem, 'itemType' | 'file3dPath'>,
  urlError: string | null,
): string {
  if (!item.file3dPath) {
    if (item.itemType === 'specification')
      return 'This is a specification listed in the assembly (a document, such as an anodizing or coating spec): it has no 3D body.';
    return item.itemType === 'child_part'
      ? 'No 3D model attached'
      : 'This is an assembly: it has no 3D model of its own. Open one of its parts from the BOM to see its model.';
  }
  return urlError ?? 'Loading 3D model…';
}
