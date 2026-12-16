import { randomUUID } from 'node:crypto';

import { BadRequestException, HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';

import { SandCastingService } from '../../sand-casting/sand-casting.service';
import { analysisRunFingerprint, type AnalysisProgress, type AnalysisStatus, type LiveAnalysisStatus, type MissingAnalysis } from '../analysis-status';
import { AnalysisStatusService } from './analysis-status.service';
import { AutoFillService, type CadAnalysisProgress } from './auto-fill.service';
import { BOMItemsService } from '../bom-items.service';
import type { BOMItemResponseDto } from '../dto/bom-item-response.dto';
import { BomItemReanalysisService } from './bom-item-reanalysis.service';
import { NcProgramService } from './nc-program.service';
import { ScenarioApplicationService } from './scenario-application.service';
import { runWithRequestAuth } from '../../../common/request-context/request-auth-context';

export interface AnalysisRunInput {
  bomItemId: string;
  userId: string;
  organizationId: string;
  token: string;
  /**
   * The caller applies the part itself right after the run (the chat's change of process): the run leaves the saved cost to that apply
   * instead of applying the saved scenario again first.
   */
  leaveCostToCaller?: boolean;
}

export interface AnalysisRunResult {
  /** What this call ran, in order. Empty when everything was already current. */
  ran: Array<'cad_features' | 'drawing' | 'casting_analysis' | 'cam_programs' | 'applied_cost'>;
  /** The status after the run: the same answer GET /analysis-status gives. */
  status: AnalysisStatus;
}

/** What `start` answers: nothing has run yet, and the status says a run is in progress. */
export interface AnalysisRunStarted {
  ran: [];
  status: LiveAnalysisStatus;
}

/** A run in progress: what it is doing now, and the CAD engine's last account of its analysis (with when it was given). */
interface ActiveRun {
  runId: string;
  startedAt: number;
  doing: 'model' | 'drawing' | 'casting' | 'cam' | 'cost' | 'waiting';
  engine: (CadAnalysisProgress & { at: number }) | null;
  /** Each stage the run has entered, with when: what its time went on is said when it ends (runAccount). */
  stages: { doing: ActiveRun['doing']; at: number }[];
}

/** The run moves to another stage. */
function enter(run: ActiveRun, doing: ActiveRun['doing'], now: number = Date.now()): void {
  run.doing = doing;
  run.stages.push({ doing, at: now });
}

/**
 * Where a run's time went, stage by stage, as one log line: "ready in 175.2 s: model 12.1 s, cam 142.3 s, cost 20.8 s". A run that
 * took minutes is answered from this line (the engine's analysis, its CAM planning, a wait for an engine that did not answer) instead
 * of from guesses: a 12-minute run of 2026-12-14 was three ten-minute waits on a dead engine, and nothing said so in one place.
 */
export function runAccount(run: Pick<ActiveRun, 'startedAt' | 'stages'>, outcome: string, endedAt: number): string {
  const spent = new Map<string, number>();
  run.stages.forEach((stage, i) => {
    const until = run.stages[i + 1]?.at ?? endedAt;
    spent.set(stage.doing, (spent.get(stage.doing) ?? 0) + (until - stage.at));
  });
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  const stages = [...spent].filter(([, ms]) => ms >= 50).map(([doing, ms]) => `${doing} ${seconds(ms)}`).join(', ');
  const tries = run.stages.filter((stage) => stage.doing === 'waiting').length + 1;
  return `${outcome} in ${seconds(endedAt - run.startedAt)}${stages ? `: ${stages}` : ''}${tries > 1 ? ` (${tries} tries)` : ''}`;
}

const DOING: Readonly<Record<Exclude<ActiveRun['doing'], 'model'>, string>> = {
  drawing: 'Reading the drawing',
  casting: 'Starting the casting analysis',
  cam: 'Generating the CAM programs',
  cost: 'Working out the cost again',
  waiting: 'Waiting for the CAD engine',
};
/** Before the engine has named a step: the model is being fetched and sent, or the engine is finishing another analysis first. */
const STARTING = 'Starting the analysis';

const STILL_MISSING: Readonly<Record<AnalysisStatus['missing'][number], string>> = {
  cad_features: 'The CAD analysis ran, but the part is still not analysed for its process.',
  casting_analysis: 'The casting analysis could not be started: the casting worker may not be running.',
  cam_programs: 'Its CAM programs could not be generated, so its cutting is not costed.',
  applied_cost: 'Its saved cost could not be worked out again from its current analysis.',
};

/** The answers of a service that is busy, restarting or not answering: asked again later, the same request may well succeed. */
const PASSING: ReadonlySet<number> = new Set([HttpStatus.TOO_MANY_REQUESTS, HttpStatus.BAD_GATEWAY, HttpStatus.SERVICE_UNAVAILABLE, HttpStatus.GATEWAY_TIMEOUT]);

/** Whether a failure may pass by itself: the engine (or the worker) did not answer or was busy. One it answered with (a model it cannot read) will not. */
export const mayPass = (error: unknown): boolean => error instanceof HttpException && PASSING.has(error.getStatus());

/**
 * The waits before a run is tried again by itself after a failure that may pass. Together they outlast the engine's busy answer (it asks
 * for 15 s), its circuit staying open (30 s) and its restart; the engine gives a long piece of work it has already begun or finished to
 * the next request for it (kept_results.once), so a try that follows a timeout takes up that work and does not begin it again.
 */
export const RUN_AGAIN_AFTER_MS: readonly number[] = [15_000, 30_000, 60_000, 120_000];

/**
 * Makes an item's analysis current, and the saved cost worked out from it: runs exactly what the analysis status says is missing, and
 * nothing else. The last step applies the part's saved scenario again when the analysis or the CAM programs it was costed from changed
 * (ScenarioApplicationService.reapply), so a new analysis or new CAM programs never leave a saved cost of the old ones behind. It starts by itself: the part's
 * page asks for it (`start`) whenever the status says the analysis is missing or out of date. Apply Scenario and Apply Route refuse a part that
 * is not analysed (RouteApplicationService.requireAnalysis) and never start it.
 *
 * Idempotent: with every analysis current it does no work. Single flight per item: a second call while one is running waits for it and gets the
 * same result, so two tabs cannot run the CAD engine twice. A run that fails because the engine was busy or did not answer is tried again
 * by itself (RUN_AGAIN_AFTER_MS): nobody is asked to. A run that still leaves the part unanalysed is remembered with its reason until the part
 * changes or a new run starts, so nothing asks for the same failing run again and again. While a run is going, the status says where it is
 * (`progress`). (One process: all of this is kept in memory. After a restart a lost run reads as out of date, and the next page that opens
 * the part starts it again.)
 */
@Injectable()
export class AnalysisRunService {
  private readonly logger = new Logger(AnalysisRunService.name);
  private readonly inFlight = new Map<string, Promise<AnalysisRunResult>>();
  private readonly failures = new Map<string, { reason: string; fingerprint: string; retryable: boolean }>();
  private readonly active = new Map<string, ActiveRun>();
  /** The wait between two tries of a run; a field so a test does not sit through it. */
  private pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

  constructor(
    private readonly bomItems: BOMItemsService,
    private readonly statuses: AnalysisStatusService,
    private readonly reanalysis: BomItemReanalysisService,
    private readonly casting: SandCastingService,
    private readonly autoFill: AutoFillService,
    private readonly ncPrograms: NcProgramService,
    private readonly scenarios: ScenarioApplicationService,
  ) {}

  /** Runs what is missing and answers when it is done. */
  async ensureCurrent(input: AnalysisRunInput): Promise<AnalysisRunResult> {
    if (!input.organizationId) throw new BadRequestException('No organization context: the analysis cannot be started for the part.');
    // Read first: a part the caller may not see is refused here, before the shared per-item run state is touched.
    await this.bomItems.findOne(input.bomItemId, input.userId, input.token);
    return this.launch(input);
  }

  private launch(input: AnalysisRunInput): Promise<AnalysisRunResult> {
    // Resolved by OrganizationContextGuard on the route: the casting analysis the run may start is stored under it.
    if (!input.organizationId) return Promise.reject(new BadRequestException('No organization context: the analysis cannot be started for the part.'));
    const running = this.inFlight.get(input.bomItemId);
    if (running) return running;
    this.failures.delete(input.bomItemId);
    const startedAt = Date.now();
    const active: ActiveRun = { runId: randomUUID(), startedAt, doing: 'model', engine: null, stages: [{ doing: 'model', at: startedAt }] };
    this.active.set(input.bomItemId, active);
    const said = (outcome: string) => `Analysis run ${active.runId} of ${input.bomItemId}: ${runAccount(active, outcome, Date.now())}`;
    const run = this.settled(input, active).then(
      (result) => {
        const ran = result.ran.length > 0 ? result.ran.join(' + ') : 'nothing to run';
        this.logger.log(said(result.status.ready ? `ready (${ran})` : `still missing ${result.status.missing.join(', ')} (${ran})`));
        return result;
      },
      (error: unknown) => {
        this.logger.warn(said(`failed (${error instanceof Error ? error.message : String(error)})`));
        throw error;
      },
    ).finally(() => {
      this.inFlight.delete(input.bomItemId);
      this.active.delete(input.bomItemId);
    });
    this.inFlight.set(input.bomItemId, run);
    return run;
  }

  /**
   * Starts what is missing and answers at once: the run goes on after the response, and `liveStatus` says when it has ended and how. Nothing
   * is started for a part whose analysis is current.
   */
  async start(input: AnalysisRunInput): Promise<AnalysisRunStarted> {
    if (!input.organizationId) throw new BadRequestException('No organization context: the analysis cannot be started for the part.');
    // Read first: a part the caller may not see is refused here, before anything runs.
    const item = await this.bomItems.findOne(input.bomItemId, input.userId, input.token);
    const status = await this.statuses.forItem(item, input.token);
    // The run's failure is kept for liveStatus (see run), so nothing is lost by not waiting for it.
    if (!status.ready) void this.launch(input).catch(() => undefined);
    return { ran: [], status: await this.live(item, status) };
  }

  /** The item's analysis status, with whether a run is in progress and why the last one failed. */
  async liveStatus(item: BOMItemResponseDto, token: string): Promise<LiveAnalysisStatus> {
    return this.live(item, await this.statuses.forItem(item, token));
  }

  private async live(item: BOMItemResponseDto, status: AnalysisStatus): Promise<LiveAnalysisStatus> {
    const kept = this.failures.get(item.id);
    const failure = kept && !status.ready && kept.fingerprint === analysisRunFingerprint(item) ? kept : null;
    return {
      ...status,
      running: this.inFlight.has(item.id),
      progress: await this.progress(item.id),
      failure: failure?.reason ?? null,
      retryable: failure?.retryable ?? false,
    };
  }

  /**
   * Where the item's run is. The time it has taken is this server's own; the step, the percent done and the time left of the CAD analysis are
   * the engine's. When the engine does not answer one read (it is inside a long geometry call), its last account stands, its time left
   * counted down by the time since; once that has run out, how long is left is not known and is not said.
   */
  private async progress(itemId: string): Promise<AnalysisProgress | null> {
    const run = this.active.get(itemId);
    if (!run) return null;
    const elapsedSeconds = Math.round((Date.now() - run.startedAt) / 1000);
    if (run.doing !== 'model') return { step: DOING[run.doing], percent: null, elapsedSeconds, remainingSeconds: null };
    const read = await this.autoFill.cadAnalysisProgress(run.runId);
    if (read) run.engine = { ...read, at: Date.now() };
    const engine = run.engine;
    if (!engine) return { step: STARTING, percent: null, elapsedSeconds, remainingSeconds: null };
    const left = engine.remainingSeconds === null ? null : engine.remainingSeconds - Math.round((Date.now() - engine.at) / 1000);
    return { step: engine.step, percent: engine.percent, elapsedSeconds, remainingSeconds: left !== null && left > 0 ? left : null };
  }

  /** The run, and again after a wait each time it fails for a reason that may pass by itself, until it ends otherwise or the waits are used up. */
  private async settled(input: AnalysisRunInput, active: ActiveRun): Promise<AnalysisRunResult> {
    const ran: AnalysisRunResult['ran'] = [];
    for (let tries = 0; ; tries++) {
      const outcome = await this.run(input, active).then((result) => ({ result }), (error: unknown) => ({ error }));
      if ('result' in outcome) ran.push(...outcome.result.ran);
      const wait = RUN_AGAIN_AFTER_MS[tries];
      if (wait === undefined || !this.failures.get(input.bomItemId)?.retryable) {
        if ('error' in outcome) throw outcome.error;
        return { ran, status: outcome.result.status };
      }
      this.logger.warn(`Analysis run of ${input.bomItemId} is tried again in ${wait / 1000} s: ${this.failures.get(input.bomItemId)?.reason}`);
      this.failures.delete(input.bomItemId);
      enter(active, 'waiting');
      await this.pause(wait);
      enter(active, 'model');
      active.engine = null;
    }
  }

  private async run(input: AnalysisRunInput, active: ActiveRun): Promise<AnalysisRunResult> {
    const { bomItemId, userId, token } = input;
    const ran: AnalysisRunResult['ran'] = [];
    let item = await this.bomItems.findOne(bomItemId, userId, token);
    let status = await this.statuses.forItem(item, token);
    const given = analysisRunFingerprint(item);
    const familyGiven = item.familyClassification ?? null;
    const fail = (reason: string, retryable: boolean) => this.failures.set(bomItemId, { reason, fingerprint: analysisRunFingerprint(item), retryable });

    // 1. The CAD features come first: they decide the part family, and the casting analysis depends on the family.
    if (status.missing.includes('cad_features')) {
      // A failure here is the run's failure: nothing after it means anything without the features, and the caller must see why (engine down, no file).
      try {
        await this.reanalysis.reanalyze(bomItemId, userId, token, active.runId);
      } catch (e: unknown) {
        fail(e instanceof Error ? e.message : String(e), mayPass(e));
        throw e;
      }
      ran.push('cad_features');
      item = await this.bomItems.findOne(bomItemId, userId, token);
      status = await this.statuses.forItem(item, token);
    }

    // 2. The drawing is read when there is a PDF that has not been read, or when the features were just redone. It is optional: a drawing that
    // cannot be read never undoes the geometry analysis.
    if (item.file2dPath?.toLowerCase().endsWith('.pdf') && (status.drawing === 'none' || ran.includes('cad_features'))) {
      enter(active, 'drawing');
      try {
        await this.reanalysis.analyzeDrawing(bomItemId, userId, token);
        ran.push('drawing');
      } catch (e: unknown) {
        this.logger.warn(`Drawing analysis of ${bomItemId} failed and was skipped: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    // 3. Whether the part also needs its casting analysis is the family's call, now that the features have decided the family.
    if (status.missing.includes('casting_analysis') && (status.casting === 'none' || status.casting === 'failed')) {
      enter(active, 'casting');
      try {
        await this.casting.request(input);
        ran.push('casting_analysis');
      } catch (e: unknown) {
        // Refused (no worker, no file): the status below says it is still missing, and why is in the log; the geometry analysis stands.
        this.logger.warn(`Casting analysis of ${bomItemId} was not started: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    // 4. A machined part's CAM programs, from its model or its drawing's measurement, once the features are current: its cutting is timed
    // from them and from nothing else (user decision 2026-12-09). They are generated again whenever what they were planned from changed.
    item = await this.bomItems.findOne(bomItemId, userId, token);
    status = await this.statuses.forItem(item, token);
    let camFailure: { reason: string; retryable: boolean } | null = null;
    // A part whose family the features have just changed (a part costed from its drawing as turned, then given a solid the analysis
    // mills) still holds the cost lines and the route of the family it was. Its programs are planned on the machine of the route
    // recommended for the family it now is, and its saved scenario is applied on that route (steps 4 and 5): lathe programs under a
    // milling cost, or a milled part kept on its lathe route, left every cutting line "no CAM program" with the run ended ready
    // (2026-12-14).
    const familyChanged = ran.includes('cad_features') && (item.familyClassification ?? null) !== familyGiven;
    if (status.missing.includes('cam_programs') && !status.missing.includes('cad_features')) {
      enter(active, 'cam');
      const part = { id: bomItemId, userId, organizationId: input.organizationId, token };
      try {
        await runWithRequestAuth({ accessToken: token, userId, organizationId: input.organizationId }, () =>
          (familyChanged ? this.ncPrograms.generateOnNewRoute(part) : this.ncPrograms.generate(part)));
        ran.push('cam_programs');
      } catch (e: unknown) {
        camFailure = { reason: `Its CAM programs could not be generated (${e instanceof Error ? e.message : String(e)}), so its cutting is not costed.`, retryable: mayPass(e) };
        this.logger.warn(`CAM of ${bomItemId} was not generated: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    // 5. The saved cost, once everything it is worked out from is current: the part's saved scenario is applied again, as it stands. Not
    // while anything before it is still missing (a casting analysis still running, CAM that could not be generated): the saved cost is
    // then kept as it is rather than replaced by one of an unfinished analysis.
    item = await this.bomItems.findOne(bomItemId, userId, token);
    status = await this.statuses.forItem(item, token);
    let costFailure: { reason: string; retryable: boolean } | null = null;
    if (!input.leaveCostToCaller && status.missing.length === 1 && status.missing[0] === 'applied_cost') {
      enter(active, 'cost');
      try {
        await runWithRequestAuth({ accessToken: token, userId, organizationId: input.organizationId }, () =>
          this.scenarios.reapply({ bomItemId, userId, organizationId: input.organizationId, token, ...(familyChanged ? { familyChanged } : {}) }));
        ran.push('applied_cost');
      } catch (e: unknown) {
        costFailure = { reason: `Its saved cost could not be worked out again (${e instanceof Error ? e.message : String(e)}).`, retryable: mayPass(e) };
        this.logger.warn(`The saved cost of ${bomItemId} was not applied again: ${e instanceof Error ? e.message : String(e)}`);
      }
      item = await this.bomItems.findOne(bomItemId, userId, token);
      status = await this.statuses.forItem(item, token);
    }

    // The run is over and the part is still not current, with nothing left running that will finish it: running again would do the same.
    // Unless the part changed while the run was going (another process chosen, a new file): then the run analysed what the part was, and
    // what it is now is simply not analysed yet. That is no failure: the status says so, and the next run is started for it.
    const left: MissingAnalysis[] = input.leaveCostToCaller ? status.missing.filter((m) => m !== 'applied_cost') : status.missing;
    if (left.length > 0 && status.casting !== 'running' && analysisRunFingerprint(item) === given) {
      const first = left[0];
      const own = first === 'cam_programs' ? camFailure : first === 'applied_cost' ? costFailure : null;
      fail(own?.reason ?? STILL_MISSING[first], own?.retryable ?? false);
    }
    return { ran, status };
  }
}
