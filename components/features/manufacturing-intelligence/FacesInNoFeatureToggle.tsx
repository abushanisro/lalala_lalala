'use client';

import { Checkbox } from '@/components/ui/checkbox';
import {
  FACES_IN_NO_FEATURE_COLOR,
  facesInNoFeatureShare,
  type FacesInNoFeature,
} from '@/lib/features/faces-in-no-feature';
import { cn } from '@/lib/utils';

export const FACES_IN_NO_FEATURE_HINT =
  'On a milled part these faces are made by the bulk milling of the stock around the part and by facing, on a turned part by turning and facing; a face that is none of these is not costed.';

export function FacesInNoFeatureToggle({
  faces,
  checked,
  onCheckedChange,
}: {
  faces: FacesInNoFeature;
  checked: boolean;
  onCheckedChange: (on: boolean) => void;
}) {
  const none = faces.count === 0;
  return (
    <label
      data-testid="faces-in-no-feature-toggle"
      title={
        none
          ? 'Every face of the model belongs to an extracted feature.'
          : FACES_IN_NO_FEATURE_HINT
      }
      className={cn(
        'flex min-w-0 items-center gap-1.5',
        none ? 'cursor-not-allowed' : 'cursor-pointer',
      )}
    >
      <Checkbox
        checked={checked && !none}
        disabled={none}
        onCheckedChange={(value) => {
          onCheckedChange(value === true);
        }}
      />
      <span
        className={cn(
          'truncate text-[11px] font-medium text-muted-foreground',
          none && 'opacity-70',
        )}
      >
        {none
          ? 'Every face is in a feature'
          : `Faces in no feature (${faces.count} of ${faces.total})`}
      </span>
    </label>
  );
}

export function FacesInNoFeatureHint({ faces }: { faces: FacesInNoFeature }) {
  return (
    <div
      data-testid="faces-in-no-feature-hint"
      className="flex shrink-0 items-start gap-2 border-b bg-background/60 px-3 py-1.5"
    >
      <span
        className="mt-0.5 h-2.5 w-2.5 shrink-0 rounded-sm"
        style={{ background: FACES_IN_NO_FEATURE_COLOR }}
      />
      <p className="text-[10px] leading-snug text-muted-foreground">
        <span className="font-medium tabular-nums text-foreground">
          {facesInNoFeatureShare(faces)} of the faces.
        </span>{' '}
        {FACES_IN_NO_FEATURE_HINT}
      </p>
    </div>
  );
}
