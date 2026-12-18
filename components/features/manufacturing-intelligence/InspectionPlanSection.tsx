'use client';

import { useState } from 'react';

import { ApiError } from '@/lib/api/client';
import { useInspectionPlan } from '@/lib/api/hooks/useInspectionPlan';
import {
  checksInOrder,
  featureLabel,
  planSentence,
  requirementLabel,
  verdictLabel,
  type PlannedCheck,
  type VerdictLabel,
} from '@/lib/costing/inspection-plan-view';
import { facesHighlight } from '@/lib/costing/stock-machining-view';
import type { FeatureNodeV2 } from '@/lib/types/manufacturing';
import { cn } from '@/lib/utils';

const TONE_CLASS: Record<VerdictLabel['tone'], string> = {
  good: 'text-emerald-600 dark:text-emerald-400',
  warn: 'text-amber-600 dark:text-amber-400',
  bad: 'text-destructive',
  muted: 'text-muted-foreground',
};
const linkClass =
  'text-left underline decoration-dotted underline-offset-2 hover:text-primary focus-visible:outline-hidden focus-visible:text-primary';

interface Props {
  itemId: string;
  onSelectHighlight?: ((node: FeatureNodeV2 | null) => void) | undefined;
}

export function InspectionPlanSection({ itemId, onSelectHighlight }: Props) {
  const plan = useInspectionPlan(itemId, true);
  const [lit, setLit] = useState<string | null>(null);

  if (plan.isLoading)
    return <p className="text-xs text-muted-foreground">Choosing the instruments…</p>;
  if (plan.error)
    return (
      <p className="text-xs text-destructive">
        {plan.error instanceof ApiError
          ? plan.error.message
          : 'The inspection plan could not be read.'}
      </p>
    );
  const data = plan.data;
  if (!data) return null;
  if (data.missing)
    return (
      <p className="text-xs leading-snug text-amber-600 dark:text-amber-400">
        {data.missing}
      </p>
    );

  const sentence = planSentence(data);
  if (!sentence) {
    return (
      <p className="text-xs leading-snug text-muted-foreground">
        This part has no tolerance on its features yet. Enter them above, or set a
        tolerance policy: each one then gets the instrument that checks it.
      </p>
    );
  }

  const light = (check: PlannedCheck) => {
    if (!onSelectHighlight || check.faceIds.length === 0) return;
    const key = `${check.label}|${check.category}`;
    if (lit === key) {
      setLit(null);
      onSelectHighlight(null);
      return;
    }
    setLit(key);
    onSelectHighlight(
      facesHighlight(`inspection-${check.label}`, 'PlanarFace', check.faceIds),
    );
  };

  return (
    <div className="space-y-1.5 text-xs">
      <p className="leading-snug text-foreground">{sentence}</p>

      {data.instruments.length > 0 && (
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Instruments this part needs
          </p>
          <ul className="mt-0.5 space-y-0.5">
            {data.instruments.map((needed) => (
              <li
                key={needed.instrument}
                className="flex items-baseline justify-between gap-3"
              >
                <span className="min-w-0 break-words font-medium">
                  {needed.instrument}
                </span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {needed.checks} check{needed.checks === 1 ? '' : 's'}
                  {needed.needsStudy > 0 && (
                    <span className="text-amber-600 dark:text-amber-400">
                      {' '}
                      · {needed.needsStudy} with a study
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          Every tolerance
        </p>
        <ul className="mt-0.5 divide-y divide-border/60">
          {checksInOrder(data.checks).map((check) => {
            const key = `${check.label}|${check.category}`;
            const verdict = verdictLabel(check.gauge);
            const canLight = !!onSelectHighlight && check.faceIds.length > 0;
            return (
              <li key={key} className="py-1.5 first:pt-0.5">
                <p>
                  {canLight ? (
                    <button
                      type="button"
                      className={cn(
                        linkClass,
                        'font-medium',
                        lit === key && 'text-primary',
                      )}
                      aria-pressed={lit === key}
                      title={
                        lit === key
                          ? 'Click to clear the highlight'
                          : 'Click to highlight in the 3D view'
                      }
                      onClick={() => {
                        light(check);
                      }}
                    >
                      {featureLabel(check.label)}
                    </button>
                  ) : (
                    <span className="font-medium">{featureLabel(check.label)}</span>
                  )}
                  <span className="text-muted-foreground">
                    {' '}
                    · {requirementLabel(check)}
                  </span>
                </p>
                <p className="mt-0.5">
                  {check.gauge.verdict === 'none' || check.gauge.instrument === null ? (
                    <span className={cn('font-medium', TONE_CLASS[verdict.tone])}>
                      {verdict.text}
                    </span>
                  ) : (
                    <>
                      <span className="font-medium">{check.gauge.instrument}</span>
                      <span
                        className={cn('ml-1.5 tabular-nums', TONE_CLASS[verdict.tone])}
                      >
                        {verdict.text}
                      </span>
                    </>
                  )}
                </p>
                <p className="mt-0.5 break-words text-[11px] leading-snug text-muted-foreground">
                  {check.gauge.reason}
                </p>
                {check.gauge.basis && (
                  <p className="mt-0.5 break-words text-[11px] leading-snug text-muted-foreground/80">
                    Published figure: {check.gauge.basis}
                    {check.gauge.source && (
                      <>
                        {' '}
                        <a
                          href={check.gauge.source}
                          target="_blank"
                          rel="noreferrer noopener"
                          className={linkClass}
                        >
                          Source
                        </a>
                      </>
                    )}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </div>

      {data.rule && (
        <p className="text-[11px] leading-snug text-muted-foreground">
          The rule: {data.rule.basis}. An instrument at {data.rule.review} to 1 or better
          may be used once a gauge study proves it. The accuracies are the makers&apos;
          published figures for a common instrument of each kind: replace them with your
          own instruments&apos; calibration figures.
        </p>
      )}
    </div>
  );
}
