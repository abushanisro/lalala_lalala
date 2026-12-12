import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { analysisFailure, analysisPhase, type AnalysisPhase, type AnalysisStatus } from '@/lib/analysis/analysis-status';

import { useAnalysisRun } from './useAnalysisRun';
import { useAnalysisStatus } from './useAnalysisStatus';
import { appliedCostQueryKeys } from './useApplyScenario';

export interface AutoAnalysis {
  phase: AnalysisPhase;
  status: AnalysisStatus | undefined;
  /** Why the analysis failed, when `phase` is `failed`; why it waits, when it is `waiting`. */
  reason: string | null;
  /** Ask for the analysis again after a failure that running again may change only by the person's doing (a new file is the usual way). */
  retry: () => void;
}

/** How long a run that failed for a passing reason is left before it is started again. The server has by then tried several times itself. */
const START_AGAIN_MS = 30_000;

/**
 * Keeps the part's analysis current without anyone asking: whenever the backend's status says it is missing or out of date (the part is
 * opened, its process changes, a file is saved), a run is started, followed to its end, and everything computed from the analysis is read again.
 * The one place a page starts an analysis; mount it once per part page (AnalysisStatusChip does).
 */
export function useAutoAnalysis(bomItemId: string | undefined): AutoAnalysis {
  const queryClient = useQueryClient();
  const status = useAnalysisStatus(bomItemId).data;
  const { mutate, isError, error } = useAnalysisRun(bomItemId);
  const phase = analysisPhase(status);

  // Start once per need. A start the server did not take (network) is not repeated on every render. Once the need is answered (running,
  // ready or failed) the next one starts a run of its own; the backend remembers a failed run, so that is never a loop.
  const startedFor = useRef<string | null>(null);
  useEffect(() => {
    if (phase !== 'needed' || !bomItemId) { startedFor.current = null; return; }
    if (startedFor.current === bomItemId) return;
    startedFor.current = bomItemId;
    mutate();
  }, [phase, bomItemId, mutate]);

  // A run that failed because the engine was busy or did not answer, and a start the server did not take, are started again after a wait:
  // nobody is asked to press anything for something that passes by itself.
  const waiting = phase === 'waiting' || (phase === 'needed' && isError);
  useEffect(() => {
    if (!waiting || !bomItemId) return;
    const timer = setInterval(() => { mutate(); }, START_AGAIN_MS);
    return () => { clearInterval(timer); };
  }, [waiting, bomItemId, mutate]);

  // A run that ends has rewritten the analysis (feature graph, drawing, casting, CAM) and may have applied the saved scenario again on it: the
  // item, its saved cost and everything computed from them are read again, once.
  const running = phase === 'running';
  const ranFor = useRef<string | null>(null);
  useEffect(() => {
    if (!bomItemId) return;
    if (running) { ranFor.current = bomItemId; return; }
    if (ranFor.current !== bomItemId) return;
    ranFor.current = null;
    for (const key of appliedCostQueryKeys(bomItemId)) void queryClient.invalidateQueries({ queryKey: key });
  }, [running, bomItemId, queryClient]);

  const startFailed = phase === 'needed' && isError;
  return {
    phase: startFailed ? 'waiting' : phase,
    status,
    reason: startFailed ? (error instanceof Error ? error.message : 'The analysis could not be started.') : analysisFailure(status),
    retry: () => { mutate(); },
  };
}
