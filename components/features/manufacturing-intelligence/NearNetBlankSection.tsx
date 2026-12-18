'use client';

import { Fragment, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  ChevronDown,
  ChevronRight,
  Loader2,
  Trash2,
  Upload,
} from '@/components/ui/icons';
import { ApiError } from '@/lib/api/client';
import {
  useAttachBlankModel,
  useBlankCostComparison,
  useBlankModel,
  useRemoveBlankModel,
} from '@/lib/api/hooks/useBlankModel';
import {
  BLANK_MODEL_ACCEPT,
  blankYieldPct,
  cm3,
  comparisonRows,
  faceGroups,
  isBlankModelFile,
  metalLine,
  savingLine,
  stockFaces,
  type BlankComparison,
  type BlankCostComparison,
} from '@/lib/costing/near-net-blank-view';
import { facesHighlight } from '@/lib/costing/stock-machining-view';
import type { FeatureNodeV2 } from '@/lib/types/manufacturing';
import { cn } from '@/lib/utils';

interface Props {
  itemId: string;
  hasStepModel: boolean;
  batchSize: number | undefined;
  factory: string;
  onSelectHighlight?: ((node: FeatureNodeV2 | null) => void) | undefined;
}

const rowClass = 'flex items-start gap-2 py-0.5';
const labelClass = 'text-xs text-muted-foreground w-24 shrink-0';
const linkClass =
  'text-left underline decoration-dotted underline-offset-2 hover:text-primary focus-visible:outline-hidden focus-visible:text-primary';
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const message = (error: unknown, fallback: string) =>
  error instanceof ApiError ? error.message : fallback;

function Field({
  label,
  title,
  children,
}: {
  label: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <div className={rowClass} title={title}>
      <span className={labelClass}>{label}</span>
      <span className="min-w-0 flex-1 tabular-nums">{children}</span>
    </div>
  );
}

export function NearNetBlankSection({
  itemId,
  hasStepModel,
  batchSize,
  factory,
  onSelectHighlight,
}: Props) {
  const blank = useBlankModel(itemId);
  const attach = useAttachBlankModel(itemId);
  const remove = useRemoveBlankModel(itemId);
  const picker = useRef<HTMLInputElement>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [lit, setLit] = useState<string | null>(null);

  const view = blank.data;
  const comparison = view?.comparison ?? null;
  const usable = !!comparison?.aligned;
  const cost = useBlankCostComparison(itemId, batchSize, factory, usable);
  const busy = attach.isPending || remove.isPending;

  const light = (key: string, faceIds: readonly number[]) => {
    if (!onSelectHighlight) return;
    if (lit === key) {
      setLit(null);
      onSelectHighlight(null);
      return;
    }
    setLit(key);
    onSelectHighlight(facesHighlight(`near-net-${key}`, 'PlanarFace', faceIds));
  };

  const upload = (file: File | undefined) => {
    if (!file) return;
    if (!isBlankModelFile(file.name)) {
      toast.error('A blank is a STEP file (.step or .stp).');
      return;
    }
    setLit(null);
    onSelectHighlight?.(null);
    attach.mutate(file, {
      onSuccess: (kept) => {
        if (kept.comparison?.aligned)
          toast.success('Blank compared with the part: the part is now costed from it');
        else
          toast.warning(
            'The blank is kept, but it is not in the same position as the part',
          );
      },
      onError: (err) => {
        toast.error(message(err, 'The blank could not be compared with the part'));
      },
    });
  };

  const picked = (
    <input
      ref={picker}
      type="file"
      accept={BLANK_MODEL_ACCEPT}
      className="hidden"
      aria-label="Blank model file"
      onChange={(e) => {
        upload(e.target.files?.[0]);
        e.target.value = '';
      }}
    />
  );

  if (blank.isLoading)
    return <p className="text-xs text-muted-foreground">Reading the blank…</p>;
  if (blank.error)
    return (
      <p className="text-xs text-destructive">
        {message(blank.error, "The part's blank could not be read.")}
      </p>
    );

  if (!view?.fileName) {
    return (
      <div className="space-y-1.5 text-xs">
        {picked}
        <p className="leading-snug text-muted-foreground">
          Upload the model of the forging or casting this part is machined from: a STEP
          file exported in the same position as the part. The part is then costed from it,
          beside the same part from bar.
        </p>
        {!hasStepModel && (
          <p className="leading-snug text-amber-600 dark:text-amber-400">
            This part has no STEP model of its own yet. The blank is compared with it
            solid against solid, so upload the part&apos;s STEP file first.
          </p>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 px-2 text-xs"
          disabled={!hasStepModel || busy}
          onClick={() => picker.current?.click()}
        >
          {attach.isPending ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Upload className="h-3 w-3" />
          )}
          {attach.isPending ? 'Comparing with the part…' : 'Upload blank model'}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-1 text-xs">
      {picked}
      <Field
        label="Blank"
        title="The STEP model kept as this part's blank, and when the CAD engine compared it with the part's own model."
      >
        <span className="block break-all font-medium">{view.fileName}</span>
        {view.comparedAt && (
          <span className="block text-muted-foreground">
            Compared {new Date(view.comparedAt).toLocaleString()}
          </span>
        )}
        <span className="mt-1 flex flex-wrap gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 gap-1 px-2 text-[11px]"
            disabled={busy}
            onClick={() => picker.current?.click()}
          >
            {attach.isPending ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Upload className="h-3 w-3" />
            )}
            {attach.isPending ? 'Comparing…' : 'Replace'}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 gap-1 px-2 text-[11px]"
            disabled={busy}
            onClick={() => {
              setConfirmRemove(true);
            }}
          >
            {remove.isPending ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Trash2 className="h-3 w-3" />
            )}
            Remove
          </Button>
        </span>
      </Field>

      {comparison && !comparison.aligned && (
        <p role="alert" className="leading-snug text-amber-600 dark:text-amber-400">
          {comparison.misalignment ?? 'The blank could not be compared with the part.'}{' '}
          The part is costed from stock until a blank in the same position is uploaded.
        </p>
      )}

      {comparison && usable && (
        <>
          <BlankMetal comparison={comparison} />
          <BlankFaces
            comparison={comparison}
            lit={lit}
            onLight={onSelectHighlight ? light : undefined}
          />
          <BlankAgainstStock
            cost={cost.data}
            loading={cost.isLoading}
            error={cost.error}
          />
        </>
      )}

      <AlertDialog
        open={confirmRemove}
        onOpenChange={(open) => {
          if (!busy) setConfirmRemove(open);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this part&apos;s blank?</AlertDialogTitle>
            <AlertDialogDescription>
              {view.fileName} and its comparison with the part are deleted. The part is
              costed from stock again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Keep it</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={() => {
                setLit(null);
                onSelectHighlight?.(null);
                remove.mutate(undefined, {
                  onSuccess: () => {
                    toast.success('Blank removed: the part is costed from stock');
                  },
                  onError: (err) => {
                    toast.error(message(err, 'The blank could not be removed'));
                  },
                });
              }}
            >
              Remove the blank
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function BlankMetal({ comparison }: { comparison: BlankComparison }) {
  const yieldPct = blankYieldPct(comparison);
  const removed = comparison.removed_volume_mm3;
  return (
    <Field
      label="Metal"
      title="The blank's volume and the part's, from their own models. What is machined off is the difference, exactly."
    >
      {Number.isFinite(comparison.source_volume_mm3) &&
      Number.isFinite(comparison.target_volume_mm3)
        ? `${cm3(comparison.source_volume_mm3)} blank · ${cm3(comparison.target_volume_mm3)} part`
        : "The blank's and the part's volume were not read"}
      <span className="block text-muted-foreground">
        {typeof removed === 'number' && Number.isFinite(removed)
          ? `${cm3(removed)} machined off`
          : 'Machined-off volume not read'}
        {yieldPct != null ? ` · ${yieldPct}% of the blank ends in the part` : ''}
      </span>
    </Field>
  );
}

function BlankFaces({
  comparison,
  lit,
  onLight,
}: {
  comparison: BlankComparison;
  lit: string | null;
  onLight: ((key: string, faceIds: readonly number[]) => void) | undefined;
}) {
  const groups = faceGroups(comparison);
  const faces = stockFaces(comparison);
  const [open, setOpen] = useState(false);
  const entry = (key: string, faceIds: readonly number[], text: string) =>
    onLight ? (
      <button
        type="button"
        className={cn(linkClass, lit === key && 'font-semibold text-primary')}
        aria-pressed={lit === key}
        title={
          lit === key
            ? 'Click to clear the highlight'
            : 'Click to highlight in the 3D view'
        }
        onClick={() => {
          onLight(key, faceIds);
        }}
      >
        {text}
      </button>
    ) : (
      <span>{text}</span>
    );

  return (
    <>
      <Field
        label="Faces"
        title="Every face of the part, by what the blank leaves in front of it along the face's outward direction."
      >
        {groups.length === 0 && (
          <span className="text-muted-foreground">
            No face was read from the comparison.
          </span>
        )}
        {groups.map((group) => (
          <span
            key={group.state}
            className={cn(
              'block',
              group.state === 'not_read' && 'text-amber-600 dark:text-amber-400',
            )}
          >
            {group.label}:{' '}
            {entry(group.state, group.faceIds, plural(group.count, 'face'))}
            {group.detail && (
              <span className="text-muted-foreground"> · {group.detail}</span>
            )}
          </span>
        ))}
      </Field>

      {faces.length > 0 && (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger className="flex w-full items-center gap-1 py-0.5 text-left text-xs text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:text-foreground">
            {open ? (
              <ChevronDown className="h-3 w-3 shrink-0" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0" />
            )}
            Stock on each face ({faces.length}), the deepest first
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="space-y-0.5 pb-1 pl-4">
              {faces.map((face) => (
                <li
                  key={face.faceId}
                  className="flex items-baseline justify-between gap-3"
                >
                  <span className="min-w-0">
                    {entry(`face-${face.faceId}`, [face.faceId], face.label)}
                  </span>
                  <span className="shrink-0 tabular-nums">{face.stock}</span>
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}
    </>
  );
}

function BlankAgainstStock({
  cost,
  loading,
  error,
}: {
  cost: BlankCostComparison | undefined;
  loading: boolean;
  error: unknown;
}) {
  if (loading) {
    return (
      <p className="flex items-center gap-1.5 py-1 text-muted-foreground">
        <Loader2 className="h-3 w-3 animate-spin" /> Costing the part from the blank and
        from stock…
      </p>
    );
  }
  if (error)
    return (
      <p className="py-1 text-destructive">
        {message(error, 'The part could not be costed both ways.')}
      </p>
    );
  const rows = comparisonRows(cost);
  const saving = savingLine(cost);
  const metal = metalLine(cost);
  if (!cost || rows.length === 0) return null;

  return (
    <section
      aria-label="From the blank against from stock"
      className="mt-1.5 rounded-md border border-border bg-muted/20 px-2.5 pb-2 pt-1.5"
    >
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1.1fr)] gap-x-2 gap-y-0.5">
        <span />
        <span className="text-right text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          From stock
        </span>
        <span className="text-right text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          From blank
        </span>
        {rows.map((row) => {
          const total = row.total && 'mt-0.5 border-t border-border pt-1 font-semibold';
          return (
            <Fragment key={row.label}>
              <span
                className={cn(
                  row.total ? 'text-foreground' : 'text-muted-foreground',
                  total,
                )}
              >
                {row.label}
              </span>
              <span className={cn('break-words text-right tabular-nums', total)}>
                {row.fromStock}
              </span>
              <span className={cn('break-words text-right tabular-nums', total)}>
                {row.fromBlank}
              </span>
            </Fragment>
          );
        })}
      </div>
      {saving && (
        <p
          className={cn(
            'mt-1.5 font-medium leading-snug',
            saving.tone === 'saves'
              ? 'text-emerald-600 dark:text-emerald-400'
              : saving.tone === 'costs'
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-foreground',
          )}
        >
          {saving.text}
        </p>
      )}
      {metal && <p className="mt-0.5 leading-snug text-foreground">{metal}</p>}
      <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
        Both columns are this part&apos;s own quote at the page&apos;s batch and factory.{' '}
        {cost.blank?.priceBasis ?? ''}
      </p>
    </section>
  );
}
