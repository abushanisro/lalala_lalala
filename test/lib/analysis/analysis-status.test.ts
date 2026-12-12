import { describe, expect, it } from 'vitest';

import { analysisActivity, analysisFailure, analysisPhase, analysisProgressText, applyGate, spokenDuration, timeLeft, type AnalysisStatus } from '@/lib/analysis/analysis-status';

const status = (over: Partial<AnalysisStatus> = {}): AnalysisStatus => ({
  cad: 'ready', drawing: 'not_required', casting: 'not_required', ready: true, missing: [], running: false, failure: null, ...over,
});
const needsCad = { cad: 'stale', ready: false, missing: ['cad_features'] } as const;
const needsCasting = { ready: false, missing: ['casting_analysis'] } as const;

// The analysis starts by itself: a run is started only in the `needed` phase, so these phases are what keeps it from never starting and from
// starting again and again.
describe('analysisPhase', () => {
  it('is loading until the backend has answered', () => {
    expect(analysisPhase(undefined)).toBe('loading');
  });

  it('is ready for an analysed part, and none_needed for a part with nothing to analyse', () => {
    expect(analysisPhase(status())).toBe('ready');
    expect(analysisPhase(status({ cad: 'not_required' }))).toBe('none_needed');
  });

  it('is needed when the analysis is missing or out of date and nothing is running: this is when a run starts', () => {
    expect(analysisPhase(status(needsCad))).toBe('needed');
    expect(analysisPhase(status({ ...needsCad, cad: 'none' }))).toBe('needed');
    expect(analysisPhase(status({ ...needsCasting, casting: 'none' }))).toBe('needed');
  });

  it('is running while a run is in progress or the casting worker is working, also when the features are already current (the drawing is being read)', () => {
    expect(analysisPhase(status({ ...needsCad, running: true }))).toBe('running');
    expect(analysisPhase(status({ ...needsCasting, casting: 'running' }))).toBe('running');
    expect(analysisPhase(status({ running: true }))).toBe('running');
  });

  it('is failed, not needed, after a run that could not finish it: nothing starts again until the part changes or the person retries', () => {
    expect(analysisPhase(status({ ...needsCad, failure: 'CAD engine unreachable' }))).toBe('failed');
    expect(analysisPhase(status({ ...needsCasting, casting: 'failed' }))).toBe('failed');
  });

  it('is waiting, not failed, when the failure may pass by itself (the engine was busy or did not answer): it is started again, nobody retries', () => {
    const busy = status({ ...needsCad, failure: 'The CAD engine is not answering.', retryable: true });
    expect(analysisPhase(busy)).toBe('waiting');
    expect(analysisActivity(busy)).toBe('Waiting for the CAD engine…');
    // The part is not ready, so Apply waits; it is not sent to a Retry that is not there.
    expect(applyGate(busy)).toMatchObject({ kind: 'wait' });
    // A failure running again would not change stays failed, whatever else is said.
    expect(analysisPhase(status({ ...needsCad, failure: 'The model has no solid.', retryable: false }))).toBe('failed');
  });

  it('extracts missing features first even when an older casting analysis failed', () => {
    expect(analysisPhase(status({ cad: 'stale', casting: 'failed', ready: false, missing: ['cad_features', 'casting_analysis'] }))).toBe('needed');
  });

  it('reads the answer of a run that was waited for (no running or failure fields) as the stored status says', () => {
    expect(analysisPhase({ cad: 'ready', drawing: 'not_required', casting: 'not_required', ready: true, missing: [] })).toBe('ready');
    expect(analysisPhase({ cad: 'none', drawing: 'not_required', casting: 'not_required', ready: false, missing: ['cad_features'] })).toBe('needed');
  });
});

describe('what the status says is going on', () => {
  it('names the step that is missing', () => {
    expect(analysisActivity(status(needsCad))).toBe('Analysing the model…');
    expect(analysisActivity(status({ ...needsCasting, casting: 'running' }))).toBe('Casting analysis…');
    expect(analysisActivity(status({ running: true }))).toBe('Reading the drawing…');
  });

  it('gives the reason of a failure as the backend said it', () => {
    expect(analysisFailure(status({ ...needsCad, failure: 'CAD engine unreachable' }))).toBe('CAD engine unreachable');
    expect(analysisFailure(status({ ...needsCasting, casting: 'failed' }))).toBe('The casting analysis failed.');
    expect(analysisFailure(status())).toBeNull();
  });
});

// Apply never starts an analysis. It runs on an analysed part, waits while the part is analysed, and after a failed analysis points at the status.
describe('applyGate', () => {
  it('lets Apply run on an analysed part, and while the status is still loading (the backend refuses an unanalysed part anyway)', () => {
    expect(applyGate(status())).toEqual({ kind: 'ok' });
    expect(applyGate(undefined)).toEqual({ kind: 'ok' });
    // The features are current and only the drawing is still being read: nothing Apply needs is missing.
    expect(applyGate(status({ running: true }))).toEqual({ kind: 'ok' });
  });

  it('waits while the part is analysed: about to start, running, or the casting analysis running', () => {
    for (const s of [status(needsCad), status({ ...needsCad, running: true }), status({ ...needsCasting, casting: 'running' })]) {
      expect(applyGate(s)).toMatchObject({ kind: 'wait', reason: expect.stringMatching(/being analysed/) as string });
    }
  });

  it('is blocked after a failed analysis, with the reason and where to retry, and never names a button that is gone', () => {
    const g = applyGate(status({ ...needsCad, failure: 'The CAD engine is not running.' }));
    expect(g).toMatchObject({ kind: 'blocked', reason: expect.stringMatching(/The CAD engine is not running\. Retry at the top/) as string });
    const c = applyGate(status({ ...needsCasting, casting: 'failed' }));
    expect(c).toMatchObject({ kind: 'blocked', reason: expect.stringMatching(/casting analysis failed/) as string });
    expect(JSON.stringify([g, c])).not.toMatch(/Refresh analysis/);
  });
});

// While a run is going the chip says how far it is. The percent and the time left are the engine's estimate and may be absent (the first
// analysis of a kind has nothing to estimate from): then only what is known is said.
describe('the progress of a run', () => {
  const progress = { step: 'Measuring the geometry', percent: 40, elapsedSeconds: 35, remainingSeconds: 52 };

  it('names the step the run is at in place of the general wording', () => {
    expect(analysisActivity(status({ ...needsCad, running: true, progress }))).toBe('Measuring the geometry…');
    expect(analysisActivity(status({ ...needsCad, running: true, progress: null }))).toBe('Analysing the model…');
  });

  it('says a length of time as seconds, then minutes and seconds', () => {
    expect(spokenDuration(0)).toBe('0 s');
    expect(spokenDuration(45.4)).toBe('45 s');
    expect(spokenDuration(60)).toBe('1 min');
    expect(spokenDuration(80)).toBe('1 min 20 s');
  });

  it('says the time left as roughly as it is known: to 5 s under a minute, to the half minute above', () => {
    expect(timeLeft(3)).toBe('almost done');
    expect(timeLeft(12)).toBe('about 15 s left');
    expect(timeLeft(58)).toBe('about 1 min left');
    expect(timeLeft(100)).toBe('about 1 min 30 s left');
    expect(timeLeft(170)).toBe('about 3 min left');
  });

  it('gives the percent, the time taken and the time left; without an estimate, only the time taken', () => {
    expect(analysisProgressText(progress)).toBe('40% · 35 s so far · about 55 s left');
    expect(analysisProgressText({ ...progress, percent: null, remainingSeconds: null })).toBe('35 s so far');
  });
});

describe('a machined part\'s CAM programs (user decisions 2026-12-09)', () => {
  const needsCam = { cam: 'none', ready: false, missing: ['cam_programs'] } as const;

  it('are said while they are generated', () => {
    expect(analysisActivity(status({ ...needsCam, running: true }))).toBe('Generating the CAM programs…');
  });

  it('never hold Apply back once their run has ended: Apply generates them itself, or costs the part without its cutting', () => {
    expect(applyGate(status(needsCam))).toEqual({ kind: 'ok' });
    expect(applyGate(status({ ...needsCam, failure: 'Its CAM programs could not be generated (no overall size), so its cutting is not costed.' }))).toEqual({ kind: 'ok' });
    // While they are being generated, Apply waits for them, so the quote is of them.
    expect(applyGate(status({ ...needsCam, running: true }))).toMatchObject({ kind: 'wait' });
  });
});

