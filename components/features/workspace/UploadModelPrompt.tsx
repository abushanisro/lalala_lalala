'use client';

import { EmptyState } from '@/components/ui/empty-state';
import { Box } from '@/components/ui/icons';

import { PART_FILES, PartFileButton, partFileRefusal } from './PartFileUpload';

export const MODEL_FILE_TYPES = PART_FILES.model.types;

export const modelFileRefusal = (file: { name: string; size: number }): string | null =>
  partFileRefusal('model', file);

export function UploadModelPrompt({ itemId }: { itemId: string }) {
  return (
    <EmptyState
      icon={Box}
      title="No 3D model"
      description="This part is costed from its drawing. Upload its 3D model to cost it from the real geometry."
      className="h-full"
    >
      <PartFileButton itemId={itemId} kind="model" has={false} />
    </EmptyState>
  );
}
