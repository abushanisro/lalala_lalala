'use client';

import { Badge } from '@/components/ui/badge';
import { AlertTriangle, CheckCircle2, Loader2 } from '@/components/ui/icons';
import { Progress } from '@/components/ui/progress';
import { useAnalysisStatusCue } from '@/lib/analysis/analysis-cue';
import { WAITING_FOR_ENGINE, analysisActivity, analysisProgressText } from '@/lib/analysis/analysis-status';
import { useAutoAnalysis } from '@/lib/api/hooks/useAutoAnalysis';
import { cn } from '@/lib/utils';

const CHIP = 'gap-1.5 rounded px-2 py-0.5 text-[11px] font-normal shrink-0';

/**
 * Where the part's analysis stands (CAD features, the drawing and, for a sand casting, the casting analysis). Nobody starts it: it starts by
 * itself when it is missing or out of date (useAutoAnalysis, mounted here, once per part page). While it runs, the step it is at, a bar with
 * the percent done, the time taken and the time left are shown beside it, outside the announced status so a screen reader hears each step
 * once and not every number. A run that failed because the engine was busy or did not answer is started again by itself: the chip says it
 * waits. Only an analysis that running again would not change offers something to press: Retry, with the reason. A blocked Apply points
 * here (the cue).
 */
export function AnalysisStatusChip({ itemId }: { itemId: string }) {
  const { phase, status, reason, retry } = useAutoAnalysis(itemId);
  const cued = useAnalysisStatusCue();
  if (phase === 'loading') return null;

  const failed = phase === 'failed';
  const waiting = phase === 'waiting';
  const busy = phase === 'running' || phase === 'needed' || waiting;
  const progress = busy ? status?.progress : null;
  return (
    <>
      <Badge
        variant="outline"
        role="status"
        aria-live="polite"
        data-testid="analysis-status"
        data-phase={phase}
        title={failed || waiting ? (reason ?? undefined) : busy ? 'The analysis starts by itself; Apply is available when it finishes' : undefined}
        className={cn(
          CHIP,
          failed ? 'border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-400' : 'border-transparent text-muted-foreground',
          cued && 'ring-2 ring-amber-500 ring-offset-1 animate-pulse',
        )}
      >
        {failed ? (
          <>
            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
            Could not analyse
            <button type="button" data-testid="analysis-retry" onClick={retry} className="font-medium underline underline-offset-2 hover:text-foreground">
              Retry
            </button>
          </>
        ) : busy ? (
          <>
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            {waiting ? WAITING_FOR_ENGINE : analysisActivity(status)}
          </>
        ) : phase === 'ready' ? (
          <>
            <CheckCircle2 className="h-3 w-3 text-success" aria-hidden="true" />
            Analysed
          </>
        ) : (
          'No model to analyse'
        )}
      </Badge>
      {progress && (
        <span data-testid="analysis-progress" className="flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums text-muted-foreground">
          {progress.percent !== null && <Progress value={progress.percent} aria-label="Analysis progress" className="h-1 w-16" />}
          {analysisProgressText(progress)}
        </span>
      )}
    </>
  );
}
