import { useQuery } from '@tanstack/react-query';

import { apiClient } from './client';
import { useAuthEnabledWith } from './hooks/useAuthEnabled';

export type DfmPath = '2d' | '3d';
export type DfmSeverity = 'critical' | 'major' | 'minor';
export interface DfmEvidence {
  source:
    'drawing_reading' | 'drawing_derived' | 'drawing_sheet' | 'cad_geometry' | 'cad_pmi';
  ref: string;
  says: string;
  knowledge: 'verified' | 'inferred';
}
export interface DfmFinding {
  id: string;
  check: string;
  path: DfmPath;
  severity: DfmSeverity;
  title: string;
  limit: string | null;
  reference: string;
  recommendation: string;
  confidence: 'verified' | 'inferred';
  evidence: DfmEvidence[];
  faces: number[];
}
export interface DfmCheck {
  check: string;
  name: string;
  path: DfmPath;
  status: 'passed' | 'failed' | 'not_evaluated' | 'unavailable';
  detail: string;
  needs?: 'model' | 'drawing';
}
export interface DfmMissing {
  what: string;
  why: string;
  path: DfmPath;
  kind: 'missing' | 'conflict' | 'unsure';
  holds: string[];
}
export interface DfmReport {
  version: string;
  process: string | null;
  inputs: { drawing: boolean; model: boolean };
  findings: DfmFinding[];
  checks: DfmCheck[];
  missing: DfmMissing[];
  summary: {
    critical: number;
    major: number;
    minor: number;
    passed: number;
    notEvaluated: number;
    unavailable: number;
  };
}

export function useDfmReport(bomItemId: string | undefined) {
  return useQuery({
    queryKey: ['bom-items', bomItemId, 'dfm-report'],
    queryFn: async () =>
      apiClient.get<DfmReport>(`/bom-items/${bomItemId ?? ''}/dfm-reports`),
    enabled: useAuthEnabledWith(!!bomItemId),
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}
