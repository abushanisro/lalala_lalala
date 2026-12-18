'use client';

import { useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ChevronDown, ChevronRight, Loader2, Trash2 } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError } from '@/lib/api/client';
import {
  useItemTimeActuals,
  useRecordTimeActual,
  useRemoveTimeActual,
  useTimeAccuracy,
} from '@/lib/api/hooks/useTimeActuals';
import {
  TIME_SOURCES,
  TIME_SOURCE_LABELS,
  accuracySentence,
  deviationLabel,
  fmtCycle,
  machineClassLabel,
  readMeasuredTime,
  todayIso,
  type DeviationLabel,
  type LineTimes,
  type MeasuredTime,
  type TimeAccuracyGroup,
  type TimeSource,
  type TimeUnit,
} from '@/lib/costing/time-actuals-view';
import { cn } from '@/lib/utils';

const message = (error: unknown, fallback: string) =>
  error instanceof ApiError ? error.message : fallback;
const selectClass =
  'h-8 rounded-md border border-input bg-background px-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary/40';
const BAND_CLASS: Record<DeviationLabel['band'], string> = {
  close: 'text-emerald-600 dark:text-emerald-400',
  near: 'text-amber-600 dark:text-amber-400',
  far: 'text-destructive',
};

function Deviation({ pct }: { pct: number | null | undefined }) {
  const label = deviationLabel(pct);
  if (!label) return null;
  return (
    <span
      className={cn('font-medium tabular-nums', BAND_CLASS[label.band])}
      title={label.meaning}
    >
      {label.text}
    </span>
  );
}

export function TimeActualsSection({ itemId }: { itemId: string }) {
  const times = useItemTimeActuals(itemId);
  const remove = useRemoveTimeActual(itemId);
  const [recording, setRecording] = useState<LineTimes | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [companyOpen, setCompanyOpen] = useState(false);
  const company = useTimeAccuracy(companyOpen);

  if (times.isLoading)
    return <p className="text-xs text-muted-foreground">Reading the measured times…</p>;
  if (times.error)
    return (
      <p className="text-xs text-destructive">
        {message(times.error, 'The measured times could not be read.')}
      </p>
    );
  const data = times.data;
  if (!data) return null;

  const partSentence = accuracySentence(data.accuracy);
  return (
    <div className="space-y-1.5 text-xs">
      {data.lines.length === 0 ? (
        <p className="leading-snug text-muted-foreground">
          This part has no applied cost line with a cycle time yet. Apply a scenario
          first: a measured time is compared with the applied estimate.
        </p>
      ) : (
        <ul className="divide-y divide-border/60">
          {data.lines.map((line) => (
            <li
              key={`${line.operation}|${line.machineClass ?? ''}`}
              className="py-1.5 first:pt-0"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="min-w-0">
                  <span className="block font-medium">{line.operation}</span>
                  {line.machineName && (
                    <span className="block break-words text-[11px] text-muted-foreground">
                      {line.machineName}
                    </span>
                  )}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-6 shrink-0 px-2 text-[11px]"
                  onClick={() => {
                    setRecording(line);
                  }}
                >
                  Record a time
                </Button>
              </div>
              <p className="mt-0.5 tabular-nums text-muted-foreground">
                Estimated{' '}
                <span className="text-foreground">{fmtCycle(line.estimatedSec)}</span>
                {line.measured ? (
                  <>
                    {' · '}measured{' '}
                    <span className="text-foreground">
                      {fmtCycle(line.measured.actualSec)}
                    </span>
                    {' · '}
                    <Deviation pct={line.deviationPct} />
                    {line.measurements > 1 && (
                      <span> · latest of {line.measurements}</span>
                    )}
                  </>
                ) : (
                  ' · not measured yet'
                )}
              </p>
            </li>
          ))}
        </ul>
      )}

      {partSentence && (
        <p className="leading-snug text-foreground">This part: {partSentence}</p>
      )}

      {data.measurements.length > 0 && (
        <Collapsible open={historyOpen} onOpenChange={setHistoryOpen}>
          <CollapsibleTrigger className="flex w-full items-center gap-1 py-0.5 text-left text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:text-foreground">
            {historyOpen ? (
              <ChevronDown className="h-3 w-3 shrink-0" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0" />
            )}
            Every measurement of this part ({data.measurements.length})
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="space-y-1.5 pb-1 pl-4 pt-1">
              {data.measurements.map((measured) => (
                <MeasurementRow
                  key={measured.id}
                  measured={measured}
                  removing={remove.isPending && remove.variables === measured.id}
                  onRemove={() => {
                    remove.mutate(measured.id, {
                      onSuccess: () => {
                        toast.success('Measured time removed');
                      },
                      onError: (err) => {
                        toast.error(
                          message(err, 'The measured time could not be removed'),
                        );
                      },
                    });
                  }}
                />
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}

      <Collapsible open={companyOpen} onOpenChange={setCompanyOpen}>
        <CollapsibleTrigger className="flex w-full items-center gap-1 py-0.5 text-left text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:text-foreground">
          {companyOpen ? (
            <ChevronDown className="h-3 w-3 shrink-0" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0" />
          )}
          Estimates against measurements, all your company&apos;s parts
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="space-y-1.5 pb-1 pl-4 pt-1">
            {company.isLoading && (
              <p className="text-muted-foreground">Reading every measurement…</p>
            )}
            {company.error ? (
              <p className="text-destructive">
                {message(company.error, 'The measurements could not be read.')}
              </p>
            ) : null}
            {company.data &&
              (company.data.overall ? (
                <>
                  <p className="leading-snug text-foreground">
                    {accuracySentence(company.data.overall, company.data.parts)}
                  </p>
                  <AccuracyGroups
                    title="By machine"
                    groups={company.data.byMachineClass}
                    labelOf={machineClassLabel}
                  />
                  <AccuracyGroups
                    title="By operation"
                    groups={company.data.byOperation}
                    labelOf={(key) => key}
                  />
                  <p className="text-[11px] leading-snug text-muted-foreground">
                    Each estimate is compared as it stood on the day its time was
                    measured. These figures are what was recorded, not a promise for parts
                    nobody has measured.
                  </p>
                </>
              ) : (
                <p className="leading-snug text-muted-foreground">
                  No time has been measured yet, so nothing can be said of how close the
                  estimates are.
                </p>
              ))}
          </div>
        </CollapsibleContent>
      </Collapsible>

      {recording && (
        <RecordDialog
          itemId={itemId}
          line={recording}
          onClose={() => {
            setRecording(null);
          }}
        />
      )}
    </div>
  );
}

function MeasurementRow({
  measured,
  removing,
  onRemove,
}: {
  measured: MeasuredTime;
  removing: boolean;
  onRemove: () => void;
}) {
  const details = [
    TIME_SOURCE_LABELS[measured.source],
    measured.partsMeasured
      ? `mean of ${String(measured.partsMeasured)} part${measured.partsMeasured === 1 ? '' : 's'}`
      : null,
    measured.shopMachine,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <li className="flex items-start justify-between gap-2">
      <span className="min-w-0">
        <span className="block">
          <span className="font-medium">{measured.operation}</span> ·{' '}
          {measured.measuredOn}
        </span>
        <span className="block tabular-nums text-muted-foreground">
          Measured <span className="text-foreground">{fmtCycle(measured.actualSec)}</span>{' '}
          against {fmtCycle(measured.estimatedSec)} estimated ·{' '}
          <Deviation pct={measured.deviationPct} />
        </span>
        <span className="block break-words text-[11px] text-muted-foreground">
          {details}
        </span>
        {measured.note && (
          <span className="block break-words text-[11px] text-muted-foreground">
            {measured.note}
          </span>
        )}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-6 w-6 shrink-0 p-0 text-muted-foreground hover:text-destructive"
        disabled={removing}
        aria-label={`Remove the ${measured.operation} time measured on ${measured.measuredOn}`}
        title="Remove this measurement"
        onClick={onRemove}
      >
        {removing ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <Trash2 className="h-3 w-3" />
        )}
      </Button>
    </li>
  );
}

function AccuracyGroups({
  title,
  groups,
  labelOf,
}: {
  title: string;
  groups: readonly TimeAccuracyGroup[];
  labelOf: (key: string) => string;
}) {
  if (groups.length === 0) return null;
  return (
    <div>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] gap-x-3 gap-y-0.5 tabular-nums">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          {title}
        </span>
        <span
          className="text-right text-[10px] font-semibold uppercase tracking-wider text-muted-foreground"
          title="How many times were measured"
        >
          Times
        </span>
        <span
          className="text-right text-[10px] font-semibold uppercase tracking-wider text-muted-foreground"
          title="The mean difference with its sign: above zero the estimates run long"
        >
          Lean
        </span>
        <span
          className="text-right text-[10px] font-semibold uppercase tracking-wider text-muted-foreground"
          title="How far a single estimate is from its measurement, on average"
        >
          Off by
        </span>
        {groups.map((group) => (
          <GroupRow key={group.key} label={labelOf(group.key)} group={group} />
        ))}
      </div>
    </div>
  );
}

function GroupRow({ label, group }: { label: string; group: TimeAccuracyGroup }) {
  return (
    <>
      <span className="min-w-0 break-words">{label}</span>
      <span className="text-right">{group.measurements}</span>
      <span className="text-right">
        <Deviation pct={group.meanDeviationPct} />
      </span>
      <span className="text-right">
        {Math.round(group.meanAbsDeviationPct * 10) / 10}%
      </span>
    </>
  );
}

function RecordDialog({
  itemId,
  line,
  onClose,
}: {
  itemId: string;
  line: LineTimes;
  onClose: () => void;
}) {
  const record = useRecordTimeActual(itemId);
  const [time, setTime] = useState('');
  const [unit, setUnit] = useState<TimeUnit>(line.estimatedSec >= 120 ? 'min' : 's');
  const [source, setSource] = useState<TimeSource>('time_study');
  const [measuredOn, setMeasuredOn] = useState(todayIso);
  const [parts, setParts] = useState('');
  const [shopMachine, setShopMachine] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const read = time.trim() === '' ? null : readMeasuredTime(time, unit);
  const seconds = read && 'seconds' in read ? read.seconds : null;
  const preview =
    seconds === null ? null : ((line.estimatedSec - seconds) / seconds) * 100;

  const save = () => {
    const measured = readMeasuredTime(time, unit);
    if ('error' in measured) {
      setProblem(measured.error);
      return;
    }
    const partsMeasured = parts.trim() === '' ? undefined : Number(parts);
    if (
      partsMeasured !== undefined &&
      (!Number.isInteger(partsMeasured) || partsMeasured < 1)
    ) {
      setProblem('Parts measured is a whole number of at least 1.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(measuredOn)) {
      setProblem('Pick the day the time was measured.');
      return;
    }
    setProblem(null);
    record.mutate(
      {
        operation: line.operation,
        ...(line.machineClass ? { machineClass: line.machineClass } : {}),
        actualCycleSec: measured.seconds,
        source,
        measuredOn,
        ...(partsMeasured !== undefined ? { partsMeasured } : {}),
        ...(shopMachine.trim() ? { shopMachine: shopMachine.trim() } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      },
      {
        onSuccess: () => {
          toast.success(`Measured ${line.operation} time recorded`);
          onClose();
        },
        onError: (err) => {
          setProblem(message(err, 'The measured time could not be recorded.'));
        },
      },
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !record.isPending) onClose();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Measured time: {line.operation}</DialogTitle>
          <DialogDescription>
            The time one part really took for this operation. It is kept beside the
            estimate of {fmtCycle(line.estimatedSec)}
            {line.machineName ? ` (${line.machineName})` : ''}, and never changes the
            part&apos;s cost.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div>
            <Label htmlFor="measured-time" className="text-xs">
              Measured time for one part
            </Label>
            <div className="mt-1 flex items-center gap-2">
              <Input
                id="measured-time"
                inputMode="decimal"
                autoFocus
                value={time}
                className="h-8 w-28 text-right tabular-nums"
                onChange={(e) => {
                  setTime(e.target.value);
                  setProblem(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !record.isPending) save();
                }}
              />
              <select
                aria-label="Unit of the measured time"
                className={selectClass}
                value={unit}
                onChange={(e) => {
                  setUnit(e.target.value === 'min' ? 'min' : 's');
                }}
              >
                <option value="s">seconds</option>
                <option value="min">minutes</option>
              </select>
              {preview !== null && (
                <span className="text-xs text-muted-foreground">
                  estimate <Deviation pct={preview} />
                </span>
              )}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="measured-source" className="text-xs">
                How it was measured
              </Label>
              <select
                id="measured-source"
                className={cn(selectClass, 'mt-1 w-full')}
                value={source}
                onChange={(e) => {
                  setSource(
                    TIME_SOURCES.find((s) => s === e.target.value) ?? 'time_study',
                  );
                }}
              >
                {TIME_SOURCES.map((s) => (
                  <option key={s} value={s}>
                    {TIME_SOURCE_LABELS[s]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="measured-on" className="text-xs">
                Measured on
              </Label>
              <Input
                id="measured-on"
                type="date"
                max={todayIso()}
                value={measuredOn}
                className="mt-1 h-8 text-xs"
                onChange={(e) => {
                  setMeasuredOn(e.target.value);
                  setProblem(null);
                }}
              />
            </div>
            <div>
              <Label htmlFor="measured-parts" className="text-xs">
                Parts measured{' '}
                <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Input
                id="measured-parts"
                inputMode="numeric"
                value={parts}
                className="mt-1 h-8 text-xs tabular-nums"
                onChange={(e) => {
                  setParts(e.target.value);
                  setProblem(null);
                }}
              />
            </div>
            <div>
              <Label htmlFor="measured-machine" className="text-xs">
                Your machine{' '}
                <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Input
                id="measured-machine"
                maxLength={200}
                value={shopMachine}
                className="mt-1 h-8 text-xs"
                onChange={(e) => {
                  setShopMachine(e.target.value);
                }}
              />
            </div>
          </div>
          <div>
            <Label htmlFor="measured-note" className="text-xs">
              Note <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input
              id="measured-note"
              maxLength={1000}
              value={note}
              className="mt-1 h-8 text-xs"
              onChange={(e) => {
                setNote(e.target.value);
              }}
            />
          </div>
          {problem && (
            <p role="alert" className="text-xs text-destructive">
              {problem}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={record.isPending}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button type="button" size="sm" disabled={record.isPending} onClick={save}>
            {record.isPending && <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />}
            Record
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
