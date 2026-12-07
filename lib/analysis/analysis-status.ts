// The part's analysis status as the backend derives it (backend bom-items/analysis-status.ts). The backend is the authority: it says whether the
// analysis is current, whether a run is in progress and why the last one failed, and it refuses an apply on a part that is not analysed. The
// analysis starts by itself (useAutoAnalysis); this only words what the backend answered.

export type AnalysisKindStatus = 'none' | 'running' | 'ready' | 'stale' | 'failed' | 'not_required';
export type MissingAnalysis = 'cad_features' | 'casting_analysis';

/** GET /bom-items/:id/analysis-status. */
export interface AnalysisStatus {
  cad: AnalysisKindStatus;
  drawing: AnalysisKindStatus;
  casting: AnalysisKindStatus;
  ready: boolean;
  missing: MissingAnalysis[];
  /** A run is in progress for the part (any tab, any person). Absent on the answer of a run that was waited for. */
  running?: boolean;
  /** Why the last run could not make the analysis current; null once the part has changed or a new run has started. */
  failure?: string | null;
}

/** POST /bom-items/:id/analysis-runs: what the run did, in order, and the status after it (with wait=false: nothing yet, and a run in progress). */
export interface AnalysisRunResult {
  ran: ('cad_features' | 'drawing' | 'casting_analysis')[];
  status: AnalysisStatus;
}

/**
 * Where the part's analysis stands. `needed`: missing or out of date with nothing running, so a run is started. `failed`: the last run could not
 * finish it, so nothing is started again until the part changes or the person retries. `none_needed`: the part has nothing to analyse.
 */
export type AnalysisPhase = 'loading' | 'none_needed' | 'ready' | 'needed' | 'running' | 'failed';

export function analysisPhase(status: AnalysisStatus | undefined): AnalysisPhase {
  if (!status) return 'loading';
  if (status.running || status.casting === 'running') return 'running';
  if (status.ready) return status.cad === 'not_required' ? 'none_needed' : 'ready';
  // A casting analysis that failed is asked for again only by a retry; features that are missing as well are extracted first.
  if (status.failure || (status.casting === 'failed' && !status.missing.includes('cad_features'))) return 'failed';
  return 'needed';
}

/** Why the analysis failed, as the backend said it. */
export function analysisFailure(status: AnalysisStatus | undefined): string | null {
  if (status?.failure) return status.failure;
  return status?.casting === 'failed' ? 'The casting analysis failed.' : null;
}

/** What is being done while the analysis is `needed` or `running`. */
export function analysisActivity(status: AnalysisStatus | undefined): string {
  if (status?.missing.includes('cad_features')) return 'Analysing the model…';
  if (status?.missing.includes('casting_analysis')) return 'Casting analysis…';
  return 'Reading the drawing…';
}

/**
 * Whether Apply (Scenario or Route) may run. Apply never starts an analysis: it waits while the part is analysed (that starts by itself), and on a
 * part whose analysis failed it points at the status at the top of the page, where the reason and Retry are.
 */
export type ApplyGate = { kind: 'ok' } | { kind: 'wait'; reason: string } | { kind: 'blocked'; reason: string };

export function applyGate(status: AnalysisStatus | undefined): ApplyGate {
  // Still loading: let it through; the backend refuses an unanalysed part (409 analysis_not_ready) and says why.
  if (!status || status.ready) return { kind: 'ok' };
  if (analysisPhase(status) === 'failed') {
    return { kind: 'blocked', reason: `This part could not be analysed: ${analysisFailure(status) ?? 'the analysis did not finish'} Retry at the top of the page.` };
  }
  return { kind: 'wait', reason: 'The part is being analysed: Apply is available when it finishes.' };
}
