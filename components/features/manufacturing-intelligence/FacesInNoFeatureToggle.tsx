'use client';

import { Checkbox } from '@/components/ui/checkbox';
import { FACES_IN_NO_FEATURE_COLOR, facesInNoFeatureShare, type FacesInNoFeature } from '@/lib/features/faces-in-no-feature';
import { cn } from '@/lib/utils';

/** What makes a face that is in no feature, and when such a face is not in the cost: the one sentence shown with the toggle. */
export const FACES_IN_NO_FEATURE_HINT =
  'On a milled part these faces are made by the bulk milling of the stock around the part and by facing, on a turned part by turning and facing; a face that is none of these is not costed.';

/**
 * The viewer's toggle that colours every face no extracted feature owns, so a costing engineer sees them on the model instead of finding
 * them one click at a time. It only says how many there are and asks for them to be shown: the page feeds the faces to the viewer's own
 * highlight. With no such face it says so and cannot be turned on.
 */
export function FacesInNoFeatureToggle({ faces, checked, onCheckedChange, blockedBy }: {
  faces: FacesInNoFeature;
  checked: boolean;
  onCheckedChange: (on: boolean) => void;
  /** Why the faces cannot be coloured just now (the heatmap paints the whole model): the toggle is disabled and says this instead. */
  blockedBy?: string | undefined;
}) {
  const none = faces.count === 0;
  const disabled = none || blockedBy !== undefined;
  return (
    <label
      data-testid="faces-in-no-feature-toggle"
      title={none ? 'Every face of the model belongs to an extracted feature.' : (blockedBy ?? FACES_IN_NO_FEATURE_HINT)}
      className={cn('flex min-w-0 items-center gap-1.5', disabled ? 'cursor-not-allowed' : 'cursor-pointer')}
    >
      <Checkbox
        checked={checked && !disabled}
        disabled={disabled}
        onCheckedChange={(value) => { onCheckedChange(value === true); }}
      />
      <span className={cn('truncate text-[11px] font-medium text-muted-foreground', disabled && 'opacity-70')}>
        {none ? 'Every face is in a feature' : `Faces in no feature (${faces.count} of ${faces.total})`}
      </span>
    </label>
  );
}

/** Shown under the viewer's header while the faces are coloured: the colour they are painted in, their share of the model, and the hint. */
export function FacesInNoFeatureHint({ faces }: { faces: FacesInNoFeature }) {
  return (
    <div data-testid="faces-in-no-feature-hint" className="flex shrink-0 items-start gap-2 border-b bg-background/60 px-3 py-1.5">
      <span className="mt-0.5 h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: FACES_IN_NO_FEATURE_COLOR }} />
      <p className="text-[10px] leading-snug text-muted-foreground">
        <span className="font-medium tabular-nums text-foreground">{facesInNoFeatureShare(faces)} of the faces.</span>{' '}
        {FACES_IN_NO_FEATURE_HINT}
      </p>
    </div>
  );
}
