import { randomUUID } from 'node:crypto';

import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';

import { SandCastingService } from '../../sand-casting/sand-casting.service';
import {
  analysisRunFingerprint,
  type AnalysisProgress,
  type AnalysisStatus,
  type LiveAnalysisStatus,
  type MissingAnalysis,
} from '../analysis-status';
import { AnalysisStatusService } from './analysis-status.service';
import { AutoFillService, type CadAnalysisProgress } from './auto-fill.service';
import { ProductAnalyticsService } from '../../../common/analytics/product-analytics.service';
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
  leaveCostToCaller?: boolean;
}

export interface AnalysisRunResult {
  ran: Array<
    'cad_features' | 'drawing' | 'casting_analysis' | 'cam_programs' | 'applied_cost'
  >;
  status: AnalysisStatus;
}

export interface AnalysisRunStarted {
  ran: [];
  status: LiveAnalysisStatus;
}

interface ActiveRun {
  runId: string;
  startedAt: number;
  doing: 'model' | 'drawing' | 'casting' | 'cam' | 'cost' | 'waiting';
  engine: (CadAnalysisProgress & { at: number }) | null;
  stages: { doing: ActiveRun['doing']; at: number }[];
}

function enter(
  run: ActiveRun,
  doing: ActiveRun['doing'],
  now: number = Date.now(),
): void {
  run.doing = doing;
  run.stages.push({ doing, at: now });
}

export function runAccount(
  run: Pick<ActiveRun, 'startedAt' | 'stages'>,
  outcome: string,
  endedAt: number,
): string {
  const spent = new Map<string, number>();
  run.stages.forEach((stage, i) => {
    const until = run.stages[i + 1]?.at ?? endedAt;
    spent.set(stage.doing, (spent.get(stage.doing) ?? 0) + (until - stage.at));
  });
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  const stages = [...spent]
    .filter(([, ms]) => ms >= 50)
    .map(([doing, ms]) => `${doing} ${seconds(ms)}`)
    .join(', ');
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
const STARTING = 'Starting the analysis';

const STILL_MISSING: Readonly<Record<AnalysisStatus['missing'][number], string>> = {
  cad_features:
    'The CAD analysis ran, but the part is still not analysed for its process.',
  casting_analysis:
    'The casting analysis could not be started: the casting worker may not be running.',
  cam_programs: 'Its CAM programs could not be generated, so its cutting is not costed.',
  applied_cost: 'Its saved cost could not be worked out again from its current analysis.',
};

const PASSING: ReadonlySet<number> = new Set([
  HttpStatus.TOO_MANY_REQUESTS,
  HttpStatus.BAD_GATEWAY,
  HttpStatus.SERVICE_UNAVAILABLE,
  HttpStatus.GATEWAY_TIMEOUT,
]);

export const mayPass = (error: unknown): boolean =>
  error instanceof HttpException && PASSING.has(error.getStatus());

export const RUN_AGAIN_AFTER_MS: readonly number[] = [15_000, 30_000, 60_000, 120_000];

@Injectable()
export class AnalysisRunService {
  private readonly logger = new Logger(AnalysisRunService.name);
  private readonly inFlight = new Map<string, Promise<AnalysisRunResult>>();
  private readonly failures = new Map<
    string,
    { reason: string; fingerprint: string; retryable: boolean }
  >();
  private readonly active = new Map<string, ActiveRun>();
  private pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    });

  constructor(
    private readonly bomItems: BOMItemsService,
    private readonly statuses: AnalysisStatusService,
    private readonly reanalysis: BomItemReanalysisService,
    private readonly casting: SandCastingService,
    private readonly autoFill: AutoFillService,
    private readonly ncPrograms: NcProgramService,
    private readonly scenarios: ScenarioApplicationService,
    @Optional() private readonly analytics?: ProductAnalyticsService,
  ) {}

  async ensureCurrent(input: AnalysisRunInput): Promise<AnalysisRunResult> {
    if (!input.organizationId)
      throw new BadRequestException(
        'No organization context: the analysis cannot be started for the part.',
      );
    await this.bomItems.findOne(input.bomItemId, input.userId, input.token);
    return this.launch(input);
  }

  private launch(input: AnalysisRunInput): Promise<AnalysisRunResult> {
    if (!input.organizationId)
      return Promise.reject(
        new BadRequestException(
          'No organization context: the analysis cannot be started for the part.',
        ),
      );
    const running = this.inFlight.get(input.bomItemId);
    if (running) return running;
    this.failures.delete(input.bomItemId);
    const startedAt = Date.now();
    const active: ActiveRun = {
      runId: randomUUID(),
      startedAt,
      doing: 'model',
      engine: null,
      stages: [{ doing: 'model', at: startedAt }],
    };
    this.active.set(input.bomItemId, active);
    const said = (outcome: string) =>
      `Analysis run ${active.runId} of ${input.bomItemId}: ${runAccount(active, outcome, Date.now())}`;
    const run = this.settled(input, active)
      .then(
        (result) => {
          const ran = result.ran.length > 0 ? result.ran.join(' + ') : 'nothing to run';
          if (result.ran.length > 0)
            this.analytics?.capture(
              'part_analysed',
              {
                bom_item_id: input.bomItemId,
                ready: result.status.ready,
                cad_features: result.ran.includes('cad_features'),
                drawing: result.ran.includes('drawing'),
                casting_analysis: result.ran.includes('casting_analysis'),
                cam_programs: result.ran.includes('cam_programs'),
                applied_cost: result.ran.includes('applied_cost'),
              },
              { userId: input.userId, organizationId: input.organizationId },
            );
          this.logger.log(
            said(
              result.status.ready
                ? `ready (${ran})`
                : `still missing ${result.status.missing.join(', ')} (${ran})`,
            ),
          );
          return result;
        },
        (error: unknown) => {
          this.logger.warn(
            said(`failed (${error instanceof Error ? error.message : String(error)})`),
          );
          throw error;
        },
      )
      .finally(() => {
        this.inFlight.delete(input.bomItemId);
        this.active.delete(input.bomItemId);
      });
    this.inFlight.set(input.bomItemId, run);
    return run;
  }

  async start(input: AnalysisRunInput): Promise<AnalysisRunStarted> {
    if (!input.organizationId)
      throw new BadRequestException(
        'No organization context: the analysis cannot be started for the part.',
      );
    const item = await this.bomItems.findOne(input.bomItemId, input.userId, input.token);
    const status = await this.statuses.forItem(item, input.token);
    if (!status.ready) void this.launch(input).catch(() => undefined);
    return { ran: [], status: await this.live(item, status) };
  }

  async liveStatus(item: BOMItemResponseDto, token: string): Promise<LiveAnalysisStatus> {
    return this.live(item, await this.statuses.forItem(item, token));
  }

  private async live(
    item: BOMItemResponseDto,
    status: AnalysisStatus,
  ): Promise<LiveAnalysisStatus> {
    const kept = this.failures.get(item.id);
    const failure =
      kept && !status.ready && kept.fingerprint === analysisRunFingerprint(item)
        ? kept
        : null;
    return {
      ...status,
      running: this.inFlight.has(item.id),
      progress: await this.progress(item.id),
      failure: failure?.reason ?? null,
      retryable: failure?.retryable ?? false,
    };
  }

  private async progress(itemId: string): Promise<AnalysisProgress | null> {
    const run = this.active.get(itemId);
    if (!run) return null;
    const elapsedSeconds = Math.round((Date.now() - run.startedAt) / 1000);
    if (run.doing !== 'model')
      return {
        step: DOING[run.doing],
        percent: null,
        elapsedSeconds,
        remainingSeconds: null,
      };
    const read = await this.autoFill.cadAnalysisProgress(run.runId);
    if (read) run.engine = { ...read, at: Date.now() };
    const engine = run.engine;
    if (!engine)
      return { step: STARTING, percent: null, elapsedSeconds, remainingSeconds: null };
    const left =
      engine.remainingSeconds === null
        ? null
        : engine.remainingSeconds - Math.round((Date.now() - engine.at) / 1000);
    return {
      step: engine.step,
      percent: engine.percent,
      elapsedSeconds,
      remainingSeconds: left !== null && left > 0 ? left : null,
    };
  }

  private async settled(
    input: AnalysisRunInput,
    active: ActiveRun,
  ): Promise<AnalysisRunResult> {
    const ran: AnalysisRunResult['ran'] = [];
    for (let tries = 0; ; tries++) {
      const outcome = await this.run(input, active).then(
        (result) => ({ result }),
        (error: unknown) => ({ error }),
      );
      if ('result' in outcome) ran.push(...outcome.result.ran);
      const wait = RUN_AGAIN_AFTER_MS[tries];
      if (wait === undefined || !this.failures.get(input.bomItemId)?.retryable) {
        if ('error' in outcome) throw outcome.error;
        return { ran, status: outcome.result.status };
      }
      this.logger.warn(
        `Analysis run of ${input.bomItemId} is tried again in ${wait / 1000} s: ${this.failures.get(input.bomItemId)?.reason}`,
      );
      this.failures.delete(input.bomItemId);
      enter(active, 'waiting');
      await this.pause(wait);
      enter(active, 'model');
      active.engine = null;
    }
  }

  private async run(
    input: AnalysisRunInput,
    active: ActiveRun,
  ): Promise<AnalysisRunResult> {
    const { bomItemId, userId, token } = input;
    const ran: AnalysisRunResult['ran'] = [];
    let item = await this.bomItems.findOne(bomItemId, userId, token);
    let status = await this.statuses.forItem(item, token);
    const given = analysisRunFingerprint(item);
    const familyGiven = item.familyClassification ?? null;
    const fail = (reason: string, retryable: boolean) =>
      this.failures.set(bomItemId, {
        reason,
        fingerprint: analysisRunFingerprint(item),
        retryable,
      });

    if (status.missing.includes('cad_features')) {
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

    if (
      item.file2dPath?.toLowerCase().endsWith('.pdf') &&
      (status.drawing === 'none' || ran.includes('cad_features'))
    ) {
      enter(active, 'drawing');
      try {
        await this.reanalysis.analyzeDrawing(bomItemId, userId, token);
        ran.push('drawing');
      } catch (e: unknown) {
        this.logger.warn(
          `Drawing analysis of ${bomItemId} failed and was skipped: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }

    if (
      status.missing.includes('casting_analysis') &&
      (status.casting === 'none' || status.casting === 'failed')
    ) {
      enter(active, 'casting');
      try {
        await this.casting.request(input);
        ran.push('casting_analysis');
      } catch (e: unknown) {
        this.logger.warn(
          `Casting analysis of ${bomItemId} was not started: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }

    item = await this.bomItems.findOne(bomItemId, userId, token);
    status = await this.statuses.forItem(item, token);
    let camFailure: { reason: string; retryable: boolean } | null = null;
    const familyChanged =
      ran.includes('cad_features') && (item.familyClassification ?? null) !== familyGiven;
    if (
      status.missing.includes('cam_programs') &&
      !status.missing.includes('cad_features')
    ) {
      enter(active, 'cam');
      const part = { id: bomItemId, userId, organizationId: input.organizationId, token };
      try {
        await runWithRequestAuth(
          { accessToken: token, userId, organizationId: input.organizationId },
          () =>
            familyChanged
              ? this.ncPrograms.generateOnNewRoute(part)
              : this.ncPrograms.generate(part),
        );
        ran.push('cam_programs');
      } catch (e: unknown) {
        camFailure = {
          reason: `Its CAM programs could not be generated (${e instanceof Error ? e.message : String(e)}), so its cutting is not costed.`,
          retryable: mayPass(e),
        };
        this.logger.warn(
          `CAM of ${bomItemId} was not generated: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }

    item = await this.bomItems.findOne(bomItemId, userId, token);
    status = await this.statuses.forItem(item, token);
    let costFailure: { reason: string; retryable: boolean } | null = null;
    if (
      !input.leaveCostToCaller &&
      status.missing.length === 1 &&
      status.missing[0] === 'applied_cost'
    ) {
      enter(active, 'cost');
      try {
        await runWithRequestAuth(
          { accessToken: token, userId, organizationId: input.organizationId },
          () =>
            this.scenarios.reapply({
              bomItemId,
              userId,
              organizationId: input.organizationId,
              token,
              ...(familyChanged ? { familyChanged } : {}),
            }),
        );
        ran.push('applied_cost');
      } catch (e: unknown) {
        costFailure = {
          reason: `Its saved cost could not be worked out again (${e instanceof Error ? e.message : String(e)}).`,
          retryable: mayPass(e),
        };
        this.logger.warn(
          `The saved cost of ${bomItemId} was not applied again: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
      item = await this.bomItems.findOne(bomItemId, userId, token);
      status = await this.statuses.forItem(item, token);
    }

    const left: MissingAnalysis[] = input.leaveCostToCaller
      ? status.missing.filter((m) => m !== 'applied_cost')
      : status.missing;
    if (
      left.length > 0 &&
      status.casting !== 'running' &&
      analysisRunFingerprint(item) === given
    ) {
      const first = left[0];
      const own =
        first === 'cam_programs'
          ? camFailure
          : first === 'applied_cost'
            ? costFailure
            : null;
      fail(own?.reason ?? STILL_MISSING[first], own?.retryable ?? false);
    }
    return { ran, status };
  }
}
