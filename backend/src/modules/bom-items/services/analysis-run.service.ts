import { BadRequestException, Injectable, Logger } from '@nestjs/common';

import { SandCastingService } from '../../sand-casting/sand-casting.service';
import { analysisRunFingerprint, type AnalysisStatus, type LiveAnalysisStatus } from '../analysis-status';
import { AnalysisStatusService } from './analysis-status.service';
import { BOMItemsService } from '../bom-items.service';
import type { BOMItemResponseDto } from '../dto/bom-item-response.dto';
import { BomItemReanalysisService } from './bom-item-reanalysis.service';

export interface AnalysisRunInput {
  bomItemId: string;
  userId: string;
  organizationId: string;
  token: string;
}

export interface AnalysisRunResult {
  /** The analyses this call ran, in order. Empty when everything was already current. */
  ran: Array<'cad_features' | 'drawing' | 'casting_analysis'>;
  /** The status after the run: the same answer GET /analysis-status gives. */
  status: AnalysisStatus;
}

/** What `start` answers: nothing has run yet, and the status says a run is in progress. */
export interface AnalysisRunStarted {
  ran: [];
  status: LiveAnalysisStatus;
}

const STILL_MISSING: Readonly<Record<AnalysisStatus['missing'][number], string>> = {
  cad_features: 'The CAD analysis ran, but the part is still not analysed for its process.',
  casting_analysis: 'The casting analysis could not be started: the casting worker may not be running.',
};

/**
 * Makes an item's analysis current: runs exactly what the analysis status says is missing, and nothing else. It starts by itself: the part's
 * page asks for it (`start`) whenever the status says the analysis is missing or out of date. Apply Scenario and Apply Route refuse a part that
 * is not analysed (RouteApplicationService.requireAnalysis) and never start it.
 *
 * Idempotent: with every analysis current it does no work. Single flight per item: a second call while one is running waits for it and gets the
 * same result, so two tabs cannot run the CAD engine twice. A run that leaves the part unanalysed is remembered with its reason until the part
 * changes or a new run starts, so nothing asks for the same failing run again and again. (One process: both are kept in memory. After a
 * restart a lost run reads as out of date, and the next page that opens the part starts it again.)
 */
@Injectable()
export class AnalysisRunService {
  private readonly logger = new Logger(AnalysisRunService.name);
  private readonly inFlight = new Map<string, Promise<AnalysisRunResult>>();
  private readonly failures = new Map<string, { reason: string; fingerprint: string }>();

  constructor(
    private readonly bomItems: BOMItemsService,
    private readonly statuses: AnalysisStatusService,
    private readonly reanalysis: BomItemReanalysisService,
    private readonly casting: SandCastingService,
  ) {}

  /** Runs what is missing and answers when it is done. */
  ensureCurrent(input: AnalysisRunInput): Promise<AnalysisRunResult> {
    // Resolved by OrganizationContextGuard on the route: the casting analysis the run may start is stored under it.
    if (!input.organizationId) return Promise.reject(new BadRequestException('No organization context: the analysis cannot be started for the part.'));
    const running = this.inFlight.get(input.bomItemId);
    if (running) return running;
    this.failures.delete(input.bomItemId);
    const run = this.run(input).finally(() => this.inFlight.delete(input.bomItemId));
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
    return { ran: [], status: this.live(item, status) };
  }

  /** The item's analysis status, with whether a run is in progress and why the last one failed. */
  async liveStatus(item: BOMItemResponseDto, token: string): Promise<LiveAnalysisStatus> {
    return this.live(item, await this.statuses.forItem(item, token));
  }

  private live(item: BOMItemResponseDto, status: AnalysisStatus): LiveAnalysisStatus {
    const failure = this.failures.get(item.id);
    return {
      ...status,
      running: this.inFlight.has(item.id),
      failure: failure && !status.ready && failure.fingerprint === analysisRunFingerprint(item) ? failure.reason : null,
    };
  }

  private async run(input: AnalysisRunInput): Promise<AnalysisRunResult> {
    const { bomItemId, userId, token } = input;
    const ran: AnalysisRunResult['ran'] = [];
    let item = await this.bomItems.findOne(bomItemId, userId, token);
    let status = await this.statuses.forItem(item, token);
    const fail = (reason: string) => this.failures.set(bomItemId, { reason, fingerprint: analysisRunFingerprint(item) });

    // 1. The CAD features come first: they decide the part family, and the casting analysis depends on the family.
    if (status.missing.includes('cad_features')) {
      // A failure here is the run's failure: nothing after it means anything without the features, and the caller must see why (engine down, no file).
      try {
        await this.reanalysis.reanalyze(bomItemId, userId, token);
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
      try {
        await this.reanalysis.analyzeDrawing(bomItemId, userId, token);
        ran.push('drawing');
      } catch (e: unknown) {
        this.logger.warn(`Drawing analysis of ${bomItemId} failed and was skipped: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    // 3. Whether the part also needs its casting analysis is the family's call, now that the features have decided the family.
    if (status.missing.includes('casting_analysis') && (status.casting === 'none' || status.casting === 'failed')) {
      try {
        await this.casting.request(input);
        ran.push('casting_analysis');
      } catch (e: unknown) {
        // Refused (no worker, no file): the status below says it is still missing, and why is in the log; the geometry analysis stands.
        this.logger.warn(`Casting analysis of ${bomItemId} was not started: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    item = await this.bomItems.findOne(bomItemId, userId, token);
    status = await this.statuses.forItem(item, token);
    // The run is over and the part is still not analysed, with nothing left running that will finish it: running again would do the same.
    if (!status.ready && status.casting !== 'running') fail(STILL_MISSING[status.missing[0]]);
    return { ran, status };
  }
}
