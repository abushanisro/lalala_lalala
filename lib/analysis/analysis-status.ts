// The part's analysis status as the backend derives it (backend bom-items/analysis-status.ts). The backend is the authority: it says whether the
// analysis is current, whether a run is in progress and why the last one failed, and it refuses an apply on a part that is not analysed. The
// analysis starts by itself (useAutoAnalysis); this only words what the backend answered.

export type AnalysisKindStatus = 'none' | 'running' | 'ready' | 'stale' | 'failed' | 'not_required';
export type MissingAnalysis = 'cad_features' | 'casting_analysis' | 'cam_programs' | 'applied_cost';

/**
 * What an Apply may not go ahead without (backend blocksApply). A machined part's CAM programs are not among them: one whose CAM could not
 * be generated is applied with its cutting not costed (user decisions 2026-12-09). Nor is an out-of-date saved cost: Apply brings it up to date.
 */
export function blocksApply(missing: readonly MissingAnalysis[]): MissingAnalysis[] {
  return missing.filter((m) => m !== 'cam_programs' && m !== 'applied_cost');
}

/**
 * Where a run in progress is. The step is named by whoever is doing it; `percent` and `remainingSeconds` are the CAD engine's estimate from
 * what an analysis of the same kind took last time, and null until it has timed one (nothing is made up meanwhile).
 */
export interface AnalysisProgress {
  step: string;
  percent: number | null;
  elapsedSeconds: number;
  remainingSeconds: number | null;
}

/** GET /bom-items/:id/analysis-status. */
export interface AnalysisStatus {
  cad: AnalysisKindStatus;
  drawing: AnalysisKindStatus;
  casting: AnalysisKindStatus;
  /** A machined part's CAM programs, generated from its model or drawing: its cutting is timed from them. Absent from an older server. */
  cam?: AnalysisKindStatus;
  /**
   * The saved cost against the analysis and CAM programs it was worked out from: stale when they changed, and the run applies the saved
   * scenario again by itself. Absent from an older server.
   */
  cost?: AnalysisKindStatus;
  ready: boolean;
  missing: MissingAnalysis[];
  /** A run is in progress for the part (any tab, any person). Absent on the answer of a run that was waited for. */
  running?: boolean;
  /** Where that run is; null when nothing runs. */
  progress?: AnalysisProgress | null;
  /** Why the last run could not make the analysis current; null once the part has changed or a new run has started. */
  failure?: string | null;
  /** That failure may pass by itself (the CAD engine was busy or did not answer): the run is started again without anyone asking. */
  retryable?: boolean;
}

/** POST /bom-items/:id/analysis-runs: what the run did, in order, and the status after it (with wait=false: nothing yet, and a run in progress). */
export interface AnalysisRunResult {
  ran: ('cad_features' | 'drawing' | 'casting_analysis' | 'cam_programs' | 'applied_cost')[];
  status: AnalysisStatus;
}

/**
 * Where the part's analysis stands. `needed`: missing or out of date with nothing running, so a run is started. `waiting`: the last run
 * failed for a reason that may pass by itself (the CAD engine was busy or did not answer), so a run is started again after a wait, by
 * itself. `failed`: the last run could not finish it for a reason running again does not change, so nothing is started again until the
 * part changes or the person retries. `none_needed`: the part has nothing to analyse.
 */
export type AnalysisPhase = 'loading' | 'none_needed' | 'ready' | 'needed' | 'running' | 'waiting' | 'failed';

/** What is said while the analysis waits to be started again. */
export const WAITING_FOR_ENGINE = 'Waiting for the CAD engine…';

export function analysisPhase(status: AnalysisStatus | undefined): AnalysisPhase {
  if (!status) return 'loading';
  if (status.running || status.casting === 'running') return 'running';
  if (status.ready) return status.cad === 'not_required' ? 'none_needed' : 'ready';
  if (status.failure && status.retryable) return 'waiting';
  // A casting analysis that failed is asked for again only by a retry; features that are missing as well are extracted first.
  if (status.failure || (status.casting === 'failed' && !status.missing.includes('cad_features'))) return 'failed';
  return 'needed';
}

/** Why the analysis failed, as the backend said it. */
export function analysisFailure(status: AnalysisStatus | undefined): string | null {
  if (status?.failure) return status.failure;
  return status?.casting === 'failed' ? 'The casting analysis failed.' : null;
}

/** What is being done while the analysis is `needed`, `running` or `waiting`. */
export function analysisActivity(status: AnalysisStatus | undefined): string {
  if (status?.progress) return `${status.progress.step}…`;
  if (analysisPhase(status) === 'waiting') return WAITING_FOR_ENGINE;
  if (status?.missing.includes('cad_features')) return 'Analysing the model…';
  if (status?.missing.includes('casting_analysis')) return 'Casting analysis…';
  if (status?.missing.includes('cam_programs')) return 'Generating the CAM programs…';
  if (status?.missing.includes('applied_cost')) return 'Working out the cost again…';
  return 'Reading the drawing…';
}

/** A length of time as it is said: 45 s, 2 min, 1 min 20 s. */
export function spokenDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  if (!minutes) return `${rest} s`;
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
}

/** The time left, as rough as the estimate it is: to 5 s under a minute, to the half minute above. */
export function timeLeft(seconds: number): string {
  if (seconds <= 5) return 'almost done';
  return `about ${spokenDuration(seconds < 60 ? Math.ceil(seconds / 5) * 5 : Math.round(seconds / 30) * 30)} left`;
}

/** A run's numbers in one line: the percent done and the time left when the engine can estimate them, the time taken always. */
export function analysisProgressText(progress: AnalysisProgress): string {
  return [
    progress.percent === null ? null : `${progress.percent}%`,
    `${spokenDuration(progress.elapsedSeconds)} so far`,
    progress.remainingSeconds === null ? null : timeLeft(progress.remainingSeconds),
  ].filter(Boolean).join(' · ');
}

/**
 * Whether Apply (Scenario or Route) may run. Apply never starts an analysis: it waits while the part is analysed (that starts by itself), and on a
 * part whose analysis failed it points at the status at the top of the page, where the reason and Retry are.
 */
export type ApplyGate = { kind: 'ok' } | { kind: 'wait'; reason: string } | { kind: 'blocked'; reason: string };

export function applyGate(status: AnalysisStatus | undefined): ApplyGate {
  // Still loading: let it through; the backend refuses an unanalysed part (409 analysis_not_ready) and says why.
  if (!status || status.ready) return { kind: 'ok' };
  // Only the CAM programs are missing and their run has ended: Apply goes ahead, the cutting not costed (the backend says why).
  if (blocksApply(status.missing).length === 0 && analysisPhase(status) !== 'running') return { kind: 'ok' };
  if (analysisPhase(status) === 'failed') {
    return { kind: 'blocked', reason: `This part could not be analysed: ${analysisFailure(status) ?? 'the analysis did not finish'} Retry at the top of the page.` };
  }
  return { kind: 'wait', reason: 'The part is being analysed: Apply is available when it finishes.' };
}
