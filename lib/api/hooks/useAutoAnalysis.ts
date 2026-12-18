import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import {
  analysisFailure,
  analysisPhase,
  type AnalysisPhase,
  type AnalysisStatus,
} from '@/lib/analysis/analysis-status';

import { useAnalysisRun } from './useAnalysisRun';
import { useAnalysisStatus } from './useAnalysisStatus';
import { appliedCostQueryKeys } from './useApplyScenario';

export interface AutoAnalysis {
  phase: AnalysisPhase;
  status: AnalysisStatus | undefined;
  reason: string | null;
  retry: () => void;
}

const START_AGAIN_MS = 30_000;

export function useAutoAnalysis(bomItemId: string | undefined): AutoAnalysis {
  const queryClient = useQueryClient();
  const status = useAnalysisStatus(bomItemId).data;
  const { mutate, isError, error } = useAnalysisRun(bomItemId);
  const phase = analysisPhase(status);

  const startedFor = useRef<string | null>(null);
  useEffect(() => {
    if (phase !== 'needed' || !bomItemId) {
      startedFor.current = null;
      return;
    }
    if (startedFor.current === bomItemId) return;
    startedFor.current = bomItemId;
    mutate();
  }, [phase, bomItemId, mutate]);

  const waiting = phase === 'waiting' || (phase === 'needed' && isError);
  useEffect(() => {
    if (!waiting || !bomItemId) return;
    const timer = setInterval(() => {
      mutate();
    }, START_AGAIN_MS);
    return () => {
      clearInterval(timer);
    };
  }, [waiting, bomItemId, mutate]);

  const running = phase === 'running';
  const ranFor = useRef<string | null>(null);
  useEffect(() => {
    if (!bomItemId) return;
    if (running) {
      ranFor.current = bomItemId;
      return;
    }
    if (ranFor.current !== bomItemId) return;
    ranFor.current = null;
    for (const key of appliedCostQueryKeys(bomItemId))
      void queryClient.invalidateQueries({ queryKey: key });
  }, [running, bomItemId, queryClient]);

  const startFailed = phase === 'needed' && isError;
  return {
    phase: startFailed ? 'waiting' : phase,
    status,
    reason: startFailed
      ? error instanceof Error
        ? error.message
        : 'The analysis could not be started.'
      : analysisFailure(status),
    retry: () => {
      mutate();
    },
  };
}
