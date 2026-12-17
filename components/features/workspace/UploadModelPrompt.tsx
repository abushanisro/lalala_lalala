'use client';

import { EmptyState } from '@/components/ui/empty-state';
import { Box } from '@/components/ui/icons';

import { PART_FILES, PartFileButton, partFileRefusal } from './PartFileUpload';

/** The 3D files a part's model may be. */
export const MODEL_FILE_TYPES = PART_FILES.model.types;

/** Why a chosen file cannot be the part's model, or null when it can. */
export const modelFileRefusal = (file: { name: string; size: number }): string | null => partFileRefusal('model', file);

/**
 * What the 3D view of a part with only a drawing shows: it has no model, none is made from the drawing, and its own model can be
 * uploaded here. Once it is, the part is analysed and costed again from the model by itself (the page's analysis starts on a new file).
 */
export function UploadModelPrompt({ itemId }: { itemId: string }) {
  return (
    <EmptyState icon={Box} title="No 3D model" description="This part is costed from its drawing. Upload its 3D model to cost it from the real geometry." className="h-full">
      <PartFileButton itemId={itemId} kind="model" has={false} />
    </EmptyState>
  );
}
