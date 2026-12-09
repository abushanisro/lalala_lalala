import { randomUUID } from 'node:crypto';

import { BadRequestException, Injectable, Logger } from '@nestjs/common';

import { SandCastingService } from '../../sand-casting/sand-casting.service';
import { analysisRunFingerprint, type AnalysisProgress, type AnalysisStatus, type LiveAnalysisStatus } from '../analysis-status';
import { AnalysisStatusService } from './analysis-status.service';
import { AutoFillService, type CadAnalysisProgress } from './auto-fill.service';
import { BOMItemsService } from '../bom-items.service';
import type { BOMItemResponseDto } from '../dto/bom-item-response.dto';
import { BomItemReanalysisService } from './bom-item-reanalysis.service';
import { NcProgramService } from './nc-program.service';
import { runWithRequestAuth } from '../../../common/request-context/request-auth-context';

export interface AnalysisRunInput {
  bomItemId: string;
  userId: string;
  organizationId: string;
  token: string;
}

export interface AnalysisRunResult {
  /** The analyses this call ran, in order. Empty when everything was already current. */
  ran: Array<'cad_features' | 'drawing' | 'casting_analysis' | 'cam_programs'>;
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
  doing: 'model' | 'drawing' | 'casting' | 'cam';
  engine: (CadAnalysisProgress & { at: number }) | null;
}

const DOING: Readonly<Record<Exclude<ActiveRun['doing'], 'model'>, string>> = {
  drawing: 'Reading the drawing',
  casting: 'Starting the casting analysis',
  cam: 'Generating the CAM programs',
};
/** Before the engine has named a step: the model is being fetched and sent, or the engine is finishing another analysis first. */
const STARTING = 'Starting the analysis';

const STILL_MISSING: Readonly<Record<AnalysisStatus['missing'][number], string>> = {
  cad_features: 'The CAD analysis ran, but the part is still not analysed for its process.',
  casting_analysis: 'The casting analysis could not be started: the casting worker may not be running.',
  cam_programs: 'Its CAM programs could not be generated, so its cutting is not costed.',
};

/**
 * Makes an item's analysis current: runs exactly what the analysis status says is missing, and nothing else. It starts by itself: the part's
 * page asks for it (`start`) whenever the status says the analysis is missing or out of date. Apply Scenario and Apply Route refuse a part that
 * is not analysed (RouteApplicationService.requireAnalysis) and never start it.
 *
 * Idempotent: with every analysis current it does no work. Single flight per item: a second call while one is running waits for it and gets the
 * same result, so two tabs cannot run the CAD engine twice. A run that leaves the part unanalysed is remembered with its reason until the part
 * changes or a new run starts, so nothing asks for the same failing run again and again. While a run is going, the status says where it is
 * (`progress`). (One process: all of this is kept in memory. After a restart a lost run reads as out of date, and the next page that opens
 * the part starts it again.)
 */
@Injectable()
export class AnalysisRunService {
  private readonly logger = new Logger(AnalysisRunService.name);
  private readonly inFlight = new Map<string, Promise<AnalysisRunResult>>();
  private readonly failures = new Map<string, { reason: string; fingerprint: string }>();
  private readonly active = new Map<string, ActiveRun>();

  constructor(
    private readonly bomItems: BOMItemsService,
    private readonly statuses: AnalysisStatusService,
    private readonly reanalysis: BomItemReanalysisService,
    private readonly casting: SandCastingService,
    private readonly autoFill: AutoFillService,
    private readonly ncPrograms: NcProgramService,
  ) {}

  /** Runs what is missing and answers when it is done. */
  ensureCurrent(input: AnalysisRunInput): Promise<AnalysisRunResult> {
    // Resolved by OrganizationContextGuard on the route: the casting analysis the run may start is stored under it.
    if (!input.organizationId) return Promise.reject(new BadRequestException('No organization context: the analysis cannot be started for the part.'));
    const running = this.inFlight.get(input.bomItemId);
    if (running) return running;
    this.failures.delete(input.bomItemId);
    const active: ActiveRun = { runId: randomUUID(), startedAt: Date.now(), doing: 'model', engine: null };
    this.active.set(input.bomItemId, active);
    const run = this.run(input, active).finally(() => {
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
    if (!status.ready) void this.ensureCurrent(input).catch(() => undefined);
    return { ran: [], status: await this.live(item, status) };
  }

  /** The item's analysis status, with whether a run is in progress and why the last one failed. */
  async liveStatus(item: BOMItemResponseDto, token: string): Promise<LiveAnalysisStatus> {
    return this.live(item, await this.statuses.forItem(item, token));
  }

  private async live(item: BOMItemResponseDto, status: AnalysisStatus): Promise<LiveAnalysisStatus> {
    const failure = this.failures.get(item.id);
    return {
      ...status,
      running: this.inFlight.has(item.id),
      progress: await this.progress(item.id),
      failure: failure && !status.ready && failure.fingerprint === analysisRunFingerprint(item) ? failure.reason : null,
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

  private async run(input: AnalysisRunInput, active: ActiveRun): Promise<AnalysisRunResult> {
    const { bomItemId, userId, token } = input;
    const ran: AnalysisRunResult['ran'] = [];
    let item = await this.bomItems.findOne(bomItemId, userId, token);
    let status = await this.statuses.forItem(item, token);
    const given = analysisRunFingerprint(item);
    const fail = (reason: string) => this.failures.set(bomItemId, { reason, fingerprint: analysisRunFingerprint(item) });

    // 1. The CAD features come first: they decide the part family, and the casting analysis depends on the family.
    if (status.missing.includes('cad_features')) {
      // A failure here is the run's failure: nothing after it means anything without the features, and the caller must see why (engine down, no file).
      try {
        await this.reanalysis.reanalyze(bomItemId, userId, token, active.runId);
      } catch (e: unknown) {
        fail(e instanceof Error ? e.message : String(e));
        throw e;
      }
      ran.push('cad_features');
      item = await this.bomItems.findOne(bomItemId, userId, token);
      status = await this.statuses.forItem(item, token);
    }

    // 2. The drawing is read when there is a PDF that has not been read, or when the features were just redone. It is optional: a drawing that
    // cannot be read never undoes the geometry analysis.
    if (item.file2dPath?.toLowerCase().endsWith('.pdf') && (status.drawing === 'none' || ran.includes('cad_features'))) {
      active.doing = 'drawing';
      try {
        await this.reanalysis.analyzeDrawing(bomItemId, userId, token);
        ran.push('drawing');
      } catch (e: unknown) {
        this.logger.warn(`Drawing analysis of ${bomItemId} failed and was skipped: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    // 3. Whether the part also needs its casting analysis is the family's call, now that the features have decided the family.
    if (status.missing.includes('casting_analysis') && (status.casting === 'none' || status.casting === 'failed')) {
      active.doing = 'casting';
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
    let camFailure: string | null = null;
    if (status.missing.includes('cam_programs') && !status.missing.includes('cad_features')) {
      active.doing = 'cam';
      try {
        await runWithRequestAuth({ accessToken: token, userId, organizationId: input.organizationId }, () =>
          this.ncPrograms.generate({ id: bomItemId, userId, organizationId: input.organizationId, token }));
        ran.push('cam_programs');
      } catch (e: unknown) {
        camFailure = `Its CAM programs could not be generated (${e instanceof Error ? e.message : String(e)}), so its cutting is not costed.`;
        this.logger.warn(`CAM of ${bomItemId} was not generated: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    item = await this.bomItems.findOne(bomItemId, userId, token);
    status = await this.statuses.forItem(item, token);
    // The run is over and the part is still not analysed, with nothing left running that will finish it: running again would do the same.
    // Unless the part changed while the run was going (another process chosen, a new file): then the run analysed what the part was, and
    // what it is now is simply not analysed yet. That is no failure: the status says so, and the next run is started for it.
    if (!status.ready && status.casting !== 'running' && analysisRunFingerprint(item) === given) {
      const first = status.missing[0];
      fail(first === 'cam_programs' && camFailure ? camFailure : STILL_MISSING[first ?? 'cad_features']);
    }
    return { ran, status };
  }
}
