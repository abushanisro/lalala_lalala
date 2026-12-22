import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';

import { FileStorageService } from './file-storage.service';
import { DatabaseService } from '../../../common/database/database.service';
import { DEFAULT_CAD_ENGINE_URL } from '../../../common/engine-urls';
import {
  cadEngineHttp,
  engineMayAnswerLater,
} from '../../../common/resilience/engine-http';
import type { BomItemCostingService } from '../bom-item-costing.service';
import { BOMItemsService } from '../bom-items.service';
import {
  camFingerprint,
  compositeRouterOf,
  plannedFromCadFeatures,
} from '../analysis-status';
import {
  camThreadsOf,
  type CamRouteWork,
  type CamThread,
} from '../costing/cam/cam-threads';
import { camPrecisionOf, type CamPrecision } from '../costing/cam/cam-precision';
import {
  camSetupGroups,
  camSetupsOn,
  millAxesOf,
  plannedSides,
  setupResultOf,
  sideTimings,
  workPlaneOf,
  type EngineSetupTimes,
  type MillSetupAxes,
  type PlannedSides,
} from '../costing/cam/cam-setups';
import {
  GENERATED_PREFIX,
  isGeneratedProgram,
  keptOperation,
  type MachineTiming,
  type StoredNcProgram,
} from '../costing/cam/cam-time';
import {
  cuttingGroupMatch,
  maxSpindleRpm,
  spindlePowerKw,
} from '../costing/cam/cutting-group';
import {
  NC_PROGRAM_EXTENSIONS,
  ncKindOf,
  ncMachineFingerprint,
  ncMachineOf,
  ncWireMachineOf,
  type NcKind,
  type NcMachine,
  type ProgramKind,
} from '../costing/cam/nc-machine';
import { WIRE_PREFIX, isWireProgram } from '../costing/cam/wire-program';
import { setupAngleToleranceDeg } from '../costing/machining/setup-axis-rule';

import type { ReferenceCutting } from '../costing/cam/reference-cutting';
import type { CompositeRouterGeometry } from '../costing/composites/composites-route';

const ENGINE_TIMEOUT_MS = 180_000;
export const NC_PROGRAM_MAX_BYTES = 50 * 1024 * 1024;
export const NC_TIMES_MAX_PROGRAMS = 24;
const NC_TIMES_MAX_BYTES = 4 * NC_PROGRAM_MAX_BYTES;
const NC_TIMES_MAX_MACHINES = 16;
export const NC_SETUP_MAX_SIDES = 96;

const GENERATE_TIMEOUT_MS = 300_000;
export { GENERATED_PREFIX };
interface ToolpathRow {
  id: string;
  file_name: string;
  storage_path: string;
  kind: ProgramKind;
  machine: NcMachine;
  result: { generated?: { setupIndex?: number } | null } | null;
}

const ASSUMED_MAX_RPM = 12_000;

interface EngineGeneration {
  version: string;
  material_group: string;
  cutting_sources?: {
    value: string;
    figure: string;
    basis: string;
    source: string;
    check?: boolean;
  }[];
  tools: unknown[];
  programs: {
    name: string;
    frame: string;
    axis?: number[] | null;
    gcode: string;
    operations?: { operation?: string | null; faces?: number[] | null }[] | null;
  }[];
  stock_mm: number[];
  volumes_mm3: Record<string, number>;
  unreached_pct: number;
  holes: Record<string, number>;
  assumptions: string[];
  warnings: string[];
  not_generated?: string[];
  estimated?: {
    what: string;
    minutes: number;
    process: 'mill' | 'edm';
    basis: string;
    face_ids?: number[];
    wire?: {
      cuts: { path_mm: number; thickness_mm: number; count: number }[];
      starts: number;
    };
  }[];
  source?: string;
}

export interface NcProgramView {
  id: string;
  fileName: string;
  kind: 'mill' | 'lathe';
  machine: Omit<NcMachine, 'limits'> & { limits: NcMachine['limits'] };
  result: Record<string, unknown>;
  totalSeconds: number;
  createdAt: string;
}

interface NcProgramRow {
  id: string;
  file_name: string;
  kind: 'mill' | 'lathe';
  machine: NcMachine;
  result: Record<string, unknown>;
  total_s: number | string;
  created_at: string;
}

export interface NcSetupView extends NcProgramView {
  number: number;
  of: number;
  sides: { programId: string; fileName: string; name: string }[];
}

export interface NcSetupsView {
  machine: { id: string; name: string; machineClass: string } | null;
  setups: NcSetupView[];
}

type KeptRow = StoredNcProgram & { id: string; storage_path: string };
interface TimedMachine {
  id: string;
  machine: NcMachine;
  axes: MillSetupAxes;
}
type MachineRecord = {
  id: string;
  machine_name: string | null;
  machine_class: string | null;
  location: string | null;
  specs: Record<string, unknown> | null;
};

const COLUMNS = 'id, file_name, kind, machine, result, total_s, created_at';
const view = (r: NcProgramRow): NcProgramView => {
  const { byMachine: _kept, ...result } = r.result;
  return {
    id: r.id,
    fileName: r.file_name,
    kind: r.kind,
    machine: r.machine,
    result,
    totalSeconds: Number(r.total_s),
    createdAt: r.created_at,
  };
};

const setting = (value: string | undefined, fallback: string): string =>
  value === undefined || value === '' ? fallback : value;

export function ownMachineLine<
  L extends { machine_class: string | null; notes?: string | null },
>(lines: readonly L[]): L | null {
  const route = lines
    .map((l) => /^auto_fill_from_route:(.+)$/.exec(l.notes ?? '')?.[1])
    .find((r) => !!r);
  return lines.find((l) => l.machine_class === route) ?? lines[0] ?? null;
}

@Injectable()
export class NcProgramService {
  private readonly logger = new Logger(NcProgramService.name);
  private readonly generating = new Map<string, Promise<NcProgramView[]>>();
  private readonly cadEngineUrl = setting(
    process.env.CAD_ENGINE_URL,
    DEFAULT_CAD_ENGINE_URL,
  );
  private readonly cadEngineApiKey = setting(process.env.CAD_ENGINE_API_KEY, '');

  constructor(
    private readonly bomItems: BOMItemsService,
    private readonly files: FileStorageService,
    private readonly database: DatabaseService,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  async list(id: string, userId: string, token: string): Promise<NcProgramView[]> {
    await this.bomItems.findOne(id, userId, token);
    const { data, error } = await this.database
      .getUserClient(token)
      .from('bom_item_nc_programs')
      .select(COLUMNS)
      .eq('bom_item_id', id)
      .order('created_at', { ascending: false });
    if (error)
      throw new InternalServerErrorException(
        `The part's NC programs could not be read: ${error.message}`,
      );
    const made = (row: NcProgramRow): number =>
      Number(
        (row.result.generated as { setupIndex?: unknown } | undefined)?.setupIndex,
      ) || 0;
    const rows = data as NcProgramRow[];
    return [
      ...rows.filter((r) => made(r) === 0),
      ...rows.filter((r) => made(r) > 0).sort((a, b) => made(a) - made(b)),
    ].map(view);
  }

  async add(
    input: { id: string; userId: string; organizationId: string; token: string },
    file: Express.Multer.File,
    machineId?: string,
  ): Promise<NcProgramView> {
    const { id, userId, organizationId, token } = input;
    const item = await this.bomItems.findOne(id, userId, token);
    const ext = `.${file.originalname.split('.').pop()?.toLowerCase() ?? ''}`;
    if (!NC_PROGRAM_EXTENSIONS.includes(ext)) {
      throw new BadRequestException(
        `Send the NC program as text: ${NC_PROGRAM_EXTENSIONS.join(', ')}`,
      );
    }
    if (file.size > NC_PROGRAM_MAX_BYTES)
      throw new BadRequestException(
        `The NC program is larger than ${NC_PROGRAM_MAX_BYTES / (1024 * 1024)} MB`,
      );

    const record = await this.machineRecord(input, machineId);
    const machine = this.machineOf(record);
    const kind = ncKindOf(machine.machineClass)!;
    const result = await this.time(file, machine, kind);
    return this.keep(
      { id, userId, organizationId, token, bomId: item.bomId },
      file,
      machine,
      kind,
      result,
    );
  }

  async generate(
    input: { id: string; userId: string; organizationId: string; token: string },
    machineId?: string,
  ): Promise<NcProgramView[]> {
    await this.bomItems.findOne(input.id, input.userId, input.token);
    const key = `${input.id}:${machineId ?? ''}`;
    const under = this.generating.get(key);
    if (under) return under;
    const run = this.generateNow(input, machineId)
      .then(async (programs) => {
        await this.generateWire(input).catch((e: unknown) => {
          this.logger.warn(
            `The wire EDM program of ${input.id} was not written: ${e instanceof Error ? e.message : String(e)}`,
          );
        });
        return programs;
      })
      .finally(() => {
        this.generating.delete(key);
      });
    this.generating.set(key, run);
    return run;
  }

  async generateOnNewRoute(input: {
    id: string;
    userId: string;
    organizationId: string;
    token: string;
  }): Promise<NcProgramView[]> {
    return this.generate(input, (await this.routeMachine(input)) ?? undefined);
  }

  private async keepGeneration(
    input: { id: string; userId: string; organizationId: string; token: string },
    item: Awaited<ReturnType<BOMItemsService['findOne']>>,
    generation: EngineGeneration,
    assumptions: string[],
    statedRpm: number | null,
    machine: ReturnType<NcProgramService['machineOf']>,
    kind: NcKind,
  ): Promise<NcProgramView[]> {
    const spindle =
      statedRpm == null
        ? {
            value: 'Top spindle speed',
            figure: `${ASSUMED_MAX_RPM.toLocaleString('en-US')} rpm`,
            basis: 'assumption',
            source: `${machine.name}'s record states no top spindle speed.`,
          }
        : {
            value: 'Top spindle speed',
            figure: `${statedRpm.toLocaleString('en-US')} rpm`,
            basis: 'machine_data',
            source: `Machine record: ${machine.name} (spindle_speed_rpm)`,
          };

    const files = generation.programs.map((program, i) =>
      this.programFile(program, i, GENERATED_PREFIX),
    );
    const times = await this.timeMany(
      files.map((f) => ({ name: f.originalname, bytes: f.buffer })),
      [{ key: 'own', machine }],
      kind,
    );
    const timed: { file: Express.Multer.File; result: Record<string, unknown> }[] = [];
    for (const [i, program] of generation.programs.entries()) {
      const file = files[i] as Express.Multer.File;
      const result = times[i]?.own;
      if (!result)
        throw new ServiceUnavailableException(
          `The CAD engine did not time ${file.originalname}.`,
        );
      result.generated = {
        version: generation.version,
        setup: program.name,
        frame: program.frame,
        axis: program.axis ?? null,
        setupIndex: i + 1,
        setups: generation.programs.length,
        materialGroup: generation.material_group,
        tools: generation.tools,
        stockMm: generation.stock_mm,
        volumesMm3: generation.volumes_mm3,
        cuttingSources: generation.cutting_sources
          ? [spindle, ...generation.cutting_sources]
          : [],
        unreachedPct: generation.unreached_pct,
        holes: generation.holes,
        assumptions,
        warnings: generation.warnings,
        notGenerated: generation.not_generated ?? [],
        estimated: generation.estimated ?? [],
        operations: program.operations ?? null,
        fingerprint: camFingerprint(item),
      };
      timed.push({ file, result });
    }
    return this.replaceGenerated({ ...input, bomId: item.bomId }, timed, machine, kind);
  }

  private async generateFromFeatures(
    input: { id: string; userId: string; organizationId: string; token: string },
    item: Awaited<ReturnType<BOMItemsService['findOne']>>,
    router: CompositeRouterGeometry,
    machineId?: string,
  ): Promise<NcProgramView[]> {
    const record = await this.machineRecord(input, machineId, 'mill');
    const machine = this.machineOf(record);
    const statedRpm = maxSpindleRpm(record.specs);
    const generation = await this.featuresOnEngine(
      router,
      statedRpm ?? ASSUMED_MAX_RPM,
      machine.limits.max_feed_mm_min,
    );
    const assumptions = [
      ...generation.assumptions,
      statedRpm == null
        ? `${machine.name}'s record states no top spindle speed: ${ASSUMED_MAX_RPM.toLocaleString('en-US')} rpm assumed`
        : `spindle held to ${machine.name}'s ${statedRpm.toLocaleString('en-US')} rpm (machine record: spindle_speed_rpm)`,
    ];
    return this.keepGeneration(
      input,
      item,
      generation,
      assumptions,
      statedRpm,
      machine,
      'mill',
    );
  }

  private async featuresOnEngine(
    router: CompositeRouterGeometry,
    maxRpm: number,
    maxFeed: number,
  ): Promise<EngineGeneration> {
    try {
      const response = await cadEngineHttp.post<EngineGeneration>(
        `${this.cadEngineUrl}/cam/generate-features`,
        {
          frame: router.frame,
          outline: router.outline,
          holes: router.holes,
          cutouts: router.cutouts,
          trim_face_ids: router.trim_face_ids,
          material: 'composite',
          max_rpm: Math.min(100_000, Math.max(100, maxRpm)),
          max_feed_mm_min: Math.min(200_000, Math.max(100, maxFeed)),
        },
        {
          headers: this.cadEngineApiKey ? { 'X-API-Key': this.cadEngineApiKey } : {},
          timeout: GENERATE_TIMEOUT_MS,
        },
      );
      return response.data;
    } catch (e: unknown) {
      const failure = e as {
        response?: { data?: { detail?: unknown } };
        message?: string;
      };
      const detail =
        typeof failure.response?.data?.detail === 'string'
          ? failure.response.data.detail
          : (failure.message ?? 'no answer');
      if (engineMayAnswerLater(e))
        throw new ServiceUnavailableException(
          `The CAD engine did not answer, so no router program was planned (${detail}).`,
        );
      throw new UnprocessableEntityException(
        `The router program could not be planned from the CAD features: ${detail}`,
      );
    }
  }

  private async generateNow(
    input: { id: string; userId: string; organizationId: string; token: string },
    machineId?: string,
  ): Promise<NcProgramView[]> {
    const { id, userId, token } = input;
    const item = await this.bomItems.findOne(id, userId, token);
    const modelPath = item.fileStepPath ?? item.file3dPath;
    if (plannedFromCadFeatures(item)) {
      const router = compositeRouterOf(item);
      if (!router)
        throw new UnprocessableEntityException({
          code: 'no_laminate_outline',
          message:
            "A composite part's router program is planned from its CAD features (holes, cut-outs and the outline), never by machining the whole shape: this part's analysis has not measured its laminate outline yet, so no program was planned.",
        });
      return this.generateFromFeatures(input, item, router, machineId);
    }
    if (!modelPath)
      throw new BadRequestException({
        code: 'no_model_to_program',
        message:
          'This part has only a drawing: its cycle time comes from the calculators. CAM programs are planned from a 3D model.',
      });

    const record = await this.machineRecord(input, machineId);
    const machine = this.machineOf(record);
    const kind = ncKindOf(machine.machineClass)!;
    const { group, recognised } = cuttingGroupMatch(item.materialGrade, item.material);
    const statedRpm = maxSpindleRpm(record.specs);
    const called = camThreadsOf(item.drawingIntelligence, item.featureGraph);
    const kw = kind === 'mill' ? spindlePowerKw(record.specs) : null;
    const stock = await this.boughtStock(input, kind);
    const routeWork = await this.fromCosting(input, 'route work', (costing) =>
      costing.camRouteWorkOf(input.id, input.userId, input.token, kind),
    );
    const precision =
      kind === 'mill'
        ? camPrecisionOf(
            item,
            (item.tightestToleranceMm ?? 0) > 0 ? await this.jigBoreLimitMm() : null,
          )
        : null;
    const reference =
      kind === 'mill'
        ? await this.fromCosting(input, 'reference cutting data', (costing) =>
            costing.camReferenceCuttingOf(input.id, input.userId, input.token),
          )
        : null;
    const model = await this.download(modelPath, "the part's 3D model");
    const generation = await this.generateOnEngine(
      model,
      modelPath.split('/').pop() ?? 'model.step',
      group,
      statedRpm ?? ASSUMED_MAX_RPM,
      machine.limits.max_feed_mm_min,
      kind,
      called?.threads ?? null,
      kw,
      stock ?? null,
      precision,
      routeWork,
      reference,
      !recognised,
      machine.liveToolLimitRpm,
    );
    const assumptions = [
      ...generation.assumptions,
      statedRpm == null
        ? `${machine.name}'s record states no top spindle speed: ${ASSUMED_MAX_RPM.toLocaleString('en-US')} rpm assumed`
        : `spindle held to ${machine.name}'s ${statedRpm.toLocaleString('en-US')} rpm (machine record: spindle_speed_rpm)`,
      ...(kind === 'lathe' && machine.liveToolLimitRpm != null
        ? [
            `live tools held to ${machine.name}'s ${machine.liveToolLimitRpm.toLocaleString('en-US')} rpm (machine record: live_tooling_speed_rpm)`,
          ]
        : []),
      ...(called?.unread.length
        ? [
            `threads whose size could not be read, not tapped: ${called.unread.join(', ')}`,
          ]
        : []),
    ];

    return this.keepGeneration(
      input,
      item,
      generation,
      assumptions,
      statedRpm,
      machine,
      kind,
    );
  }

  async generateWire(input: {
    id: string;
    userId: string;
    organizationId: string;
    token: string;
  }): Promise<NcProgramView[]> {
    const { id, userId, organizationId, token } = input;
    const item = await this.bomItems.findOne(id, userId, token);
    const work = await this.fromCosting(input, 'wire EDM work', (costing) =>
      costing.camWireWorkOf(id, userId, token),
    );
    const { data: earlier } = await this.database
      .getUserClient(token)
      .from('bom_item_nc_programs')
      .select('id, file_name')
      .eq('bom_item_id', id);
    const old = ((earlier ?? []) as { id: string; file_name: string }[]).filter((row) =>
      isWireProgram(row.file_name),
    );
    const modelPath = item.fileStepPath ?? item.file3dPath;
    if (!work || work.slots.length === 0 || !work.machineId || !modelPath) {
      for (const row of old) await this.remove({ id, userId, token }, row.id);
      return [];
    }
    const { data: record } = await this.database
      .getUserClient(token)
      .from('mhr_records')
      .select('id, machine_name, machine_class, location, max_z_mm, specs')
      .eq('id', work.machineId)
      .maybeSingle();
    const machine = record ? ncWireMachineOf(record) : null;
    if (!machine)
      throw new UnprocessableEntityException(
        "The route's wire EDM has no technology table on its record (HR Rates, wire_edm_tech): a wire program cannot be timed on it.",
      );
    const model = await this.download(modelPath, "the part's 3D model");
    const generation = await this.wireOnEngine(
      model,
      modelPath.split('/').pop() ?? 'model.step',
      work.slots,
      work.wireMm,
    );
    const notGenerated = generation.not_generated.map((n) => ({
      slot: n.slot,
      label: n.label,
      reason: n.reason,
    }));
    const programs =
      generation.programs.length > 0
        ? generation.programs
        : notGenerated.length > 0
          ? [
              {
                name: 'not-written',
                gcode: `%\n(WIRE EDM: NO PATH WRITTEN)\n${notGenerated.map((n) => `(${`${n.label}: ${n.reason}`.toUpperCase().replace(/[()]/g, ' ').slice(0, 200)})`).join('\n')}\nM30\n%\n`,
                axis: null,
                operations: [],
              },
            ]
          : [];
    const files = programs.map((program, i) => this.programFile(program, i, WIRE_PREFIX));
    const times =
      files.length > 0
        ? await this.timeMany(
            files.map((f) => ({ name: f.originalname, bytes: f.buffer })),
            [{ key: 'own', machine }],
            'wire',
          )
        : [];
    const timed = programs.map((program, i) => {
      const file = this.programFile(program, i, WIRE_PREFIX);
      const result = times.at(i)?.own;
      if (!result)
        throw new ServiceUnavailableException(
          `The CAD engine did not time ${file.originalname}.`,
        );
      result.generated = {
        version: generation.version,
        setup: program.name,
        axis: program.axis ?? null,
        setupIndex: i + 1,
        setups: programs.length,
        assumptions: generation.assumptions,
        warnings: [],
        wire: {
          operations: program.operations,
          notGenerated: i === 0 ? notGenerated : [],
          machineName: machine.name,
          wire: work.wire,
          threadingS: work.threadingS,
        },
        fingerprint: camFingerprint(item),
      };
      return { file, result };
    });
    for (const row of old) await this.remove({ id, userId, token }, row.id);
    const kept: NcProgramView[] = [];
    for (const { file, result } of timed)
      kept.push(
        await this.keep(
          { id, userId, organizationId, token, bomId: item.bomId },
          file,
          machine,
          'wire',
          result,
        ),
      );
    return kept;
  }

  private async wireOnEngine(
    model: Buffer,
    fileName: string,
    slots: readonly {
      key: string;
      label: string;
      faces: readonly number[];
      thicknessMm: number;
      passes: readonly { name: string; feedMmMin: number }[];
    }[],
    wireMm: number | null,
  ): Promise<{
    version: string;
    assumptions: string[];
    programs: {
      name: string;
      gcode: string;
      axis: number[] | null;
      operations: Record<string, unknown>[];
    }[];
    not_generated: { slot: string; label: string; reason: string }[];
  }> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const FormData = require('form-data') as new () => {
      append(name: string, value: unknown, options?: unknown): void;
      getHeaders(): Record<string, string>;
    };
    const form = new FormData();
    form.append('file', model, {
      filename: fileName,
      contentType: 'application/octet-stream',
    });
    form.append(
      'slots',
      JSON.stringify(
        slots.map((s) => ({
          key: s.key,
          label: s.label,
          faces: s.faces,
          thickness_mm: s.thicknessMm,
          passes: s.passes.map((p) => ({ name: p.name, feed_mm_min: p.feedMmMin })),
        })),
      ),
    );
    if (wireMm != null) form.append('wire_mm', String(wireMm));
    try {
      const response = await cadEngineHttp.post<
        Awaited<ReturnType<NcProgramService['wireOnEngine']>>
      >(`${this.cadEngineUrl}/cam/generate-wire`, form, {
        headers: {
          ...form.getHeaders(),
          ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }),
        },
        timeout: ENGINE_TIMEOUT_MS,
        maxContentLength: 50 * 1024 * 1024,
        maxBodyLength: 200 * 1024 * 1024,
      });
      return response.data;
    } catch (e: unknown) {
      const failure = e as {
        response?: { status?: number; data?: { detail?: unknown } };
        message?: string;
      };
      const status = failure.response?.status;
      const detail =
        typeof failure.response?.data?.detail === 'string'
          ? failure.response.data.detail
          : (failure.message ?? 'no answer');
      if (!status || status === 429 || status >= 500)
        throw new ServiceUnavailableException(
          `The CAD engine did not answer, so the wire EDM program was not written (${detail}).`,
        );
      throw new UnprocessableEntityException(
        `The CAD engine could not write the wire EDM program: ${detail}`,
      );
    }
  }

  private async boughtStock(
    input: { id: string; userId: string; token: string },
    kind: NcKind,
  ): Promise<{ sizesMm: [number, number, number]; boreMm?: number } | null> {
    return this.fromCosting(input, 'bought stock', (costing) =>
      costing.camStockOf(input.id, input.userId, input.token, kind),
    );
  }

  private async routeMachine(
    input: { id: string; userId: string; token: string },
    wanted?: NcKind,
  ): Promise<string | null> {
    return this.fromCosting(input, 'route machine', (costing) =>
      costing.camMachineOf(input.id, input.userId, input.token, wanted),
    );
  }

  private async fromCosting<T>(
    input: { id: string },
    what: string,
    ask: (costing: BomItemCostingService) => Promise<T | null>,
  ): Promise<T | null> {
    if (!this.moduleRef) return null;
    try {
      const { BomItemCostingService } = await import('../bom-item-costing.service');
      return await ask(this.moduleRef.get(BomItemCostingService, { strict: false }));
    } catch (e: unknown) {
      this.logger.warn(
        `The ${what} of ${input.id} could not be read for its CAM programs: ${e instanceof Error ? e.message : String(e)}`,
      );
      return null;
    }
  }

  private async jigBoreLimitMm(): Promise<number | null> {
    if (!this.moduleRef) return null;
    const { MachiningLookupService } =
      await import('../costing/machining/lookup/machining-lookup.service');
    const lookup = this.moduleRef.get(MachiningLookupService, { strict: false });
    return (await lookup.getCapabilityRules()).rules?.jigBorePositionToleranceMm ?? null;
  }

  private programFile(
    program: { name: string; gcode: string },
    i: number,
    prefix: string,
  ): Express.Multer.File {
    const buffer = Buffer.from(program.gcode, 'utf8');
    const slug = program.name
      .toLowerCase()
      .replace(/^setup \d+ - /, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const name = `${prefix}${i + 1}-${slug || 'part'}.nc`;
    return {
      fieldname: 'file',
      originalname: name,
      encoding: '7bit',
      mimetype: 'text/plain',
      size: buffer.length,
      buffer,
    } as Express.Multer.File;
  }

  private async replaceGenerated(
    ctx: {
      id: string;
      userId: string;
      organizationId: string;
      token: string;
      bomId: string;
    },
    timed: readonly { file: Express.Multer.File; result: Record<string, unknown> }[],
    machine: NcMachine,
    kind: 'mill' | 'lathe',
  ): Promise<NcProgramView[]> {
    const { id, userId, token } = ctx;
    const { data: earlier } = await this.database
      .getUserClient(token)
      .from('bom_item_nc_programs')
      .select('id, file_name')
      .eq('bom_item_id', id);
    for (const row of (earlier ?? []) as { id: string; file_name: string }[]) {
      if (isGeneratedProgram(row.file_name))
        await this.remove({ id, userId, token }, row.id);
    }
    const kept: NcProgramView[] = [];
    for (const { file, result } of timed)
      kept.push(await this.keep(ctx, file, machine, kind, result));
    return kept;
  }

  async timeOn(
    bomItemId: string,
    token: string,
    machineIds: readonly string[],
    kind: 'mill' | 'lathe' = 'mill',
  ): Promise<StoredNcProgram[]> {
    const rows = await this.kept(bomItemId, token);
    const ofKind = rows.filter(
      (r) => r.kind === kind && r.result && Number(r.result.total_s) > 0,
    );
    const ids = [...new Set(machineIds)];
    if (ofKind.length === 0 || ids.length === 0) return rows;
    const machines = await this.machinesOf(token, ids);
    const sides = kind === 'mill' ? plannedSides(rows) : null;
    if (sides) await this.timeInSetups(bomItemId, sides, machines);
    else await this.timeEach(bomItemId, ofKind, machines, kind);
    return rows;
  }

  private async kept(bomItemId: string, token: string): Promise<KeptRow[]> {
    const { data, error } = await this.database
      .getUserClient(token)
      .from('bom_item_nc_programs')
      .select('id, file_name, kind, result, machine, created_at, storage_path')
      .eq('bom_item_id', bomItemId);
    if (error)
      throw new InternalServerErrorException(
        `The part's NC programs could not be read: ${error.message}`,
      );
    return data as KeptRow[];
  }

  private async machinesOf(
    token: string,
    ids: readonly string[],
  ): Promise<TimedMachine[]> {
    const { data } = await this.database
      .getUserClient(token)
      .from('mhr_records')
      .select('id, machine_name, machine_class, location, max_z_mm, specs')
      .in('id', [...ids]);
    return ((data ?? []) as MachineRecord[])
      .map((r) => ({ id: r.id, machine: ncMachineOf(r), axes: millAxesOf(r) }))
      .filter((m): m is TimedMachine => m.machine != null);
  }

  private async setupToleranceDeg(): Promise<number> {
    if (!this.moduleRef) return 0;
    const { MachiningLookupService } =
      await import('../costing/machining/lookup/machining-lookup.service');
    const rule = (
      await this.moduleRef
        .get(MachiningLookupService, { strict: false })
        .getSetupAxisRule()
    ).rule;
    return rule ? setupAngleToleranceDeg(rule) : 0;
  }

  private async inSetups<M extends TimedMachine>(
    sides: PlannedSides<KeptRow>,
    machines: readonly M[],
  ): Promise<(M & { setups: number[][]; fingerprint: string })[]> {
    const toleranceDeg = await this.setupToleranceDeg();
    return machines.map((m) => {
      const setups = camSetupGroups(sides.approaches, m.axes, toleranceDeg);
      return { ...m, setups, fingerprint: ncMachineFingerprint(m.machine, setups) };
    });
  }

  private async sideFiles(
    sides: PlannedSides<KeptRow>,
  ): Promise<{ name: string; bytes: Buffer; stated: unknown }[] | null> {
    if (sides.rows.length > NC_SETUP_MAX_SIDES) {
      this.logger.warn(
        `A part of ${String(sides.rows.length)} planned sides is more than one setup call takes (${String(NC_SETUP_MAX_SIDES)}): its setups are not timed.`,
      );
      return null;
    }
    const files: { name: string; bytes: Buffer; stated: unknown }[] = [];
    let total = 0;
    for (const row of sides.rows) {
      let bytes: Buffer | null = null;
      try {
        bytes = await this.files.download(row.storage_path);
      } catch (err: unknown) {
        this.logger.warn(
          `NC program ${row.file_name} not read for its setup: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      if (!bytes) return null;
      total += bytes.length;
      files.push({
        name: row.file_name,
        bytes,
        stated: row.result?.generated?.operations ?? null,
      });
    }
    if (total > NC_TIMES_MAX_BYTES) {
      this.logger.warn(
        `The planned sides are larger together than one setup call takes (${String(NC_TIMES_MAX_BYTES / (1024 * 1024))} MB): their setups are not timed.`,
      );
      return null;
    }
    return files;
  }

  private async timeInSetups(
    bomItemId: string,
    sides: PlannedSides<KeptRow>,
    machines: readonly TimedMachine[],
  ): Promise<void> {
    const on = await this.inSetups(sides, machines);
    const stale = on.filter((m) =>
      sides.rows.some(
        (row) => row.result?.byMachine?.[m.id]?.fingerprint !== m.fingerprint,
      ),
    );
    if (stale.length === 0) return;
    const files = await this.sideFiles(sides);
    if (!files) return;
    const counted = sides.rows.map((row) => ({
      fileName: row.file_name,
      operations: row.result?.operations?.length ?? 0,
    }));
    const timings = new Map<string, MachineTiming[]>();
    try {
      for (let at = 0; at < stale.length; at += NC_TIMES_MAX_MACHINES) {
        const batch = stale.slice(at, at + NC_TIMES_MAX_MACHINES);
        const answer = await this.sidesOnEngine<{
          machines: Record<string, EngineSetupTimes | undefined>;
        }>(
          '/cam/setup-times',
          files,
          {
            machines: batch.map((m) => ({
              key: m.id,
              limits: m.machine.limits,
              spindle_limit_rpm: m.machine.spindleLimitRpm,
              setups: m.setups,
            })),
          },
          'time the setups of',
        );
        for (const m of batch) {
          const timed = answer.machines[m.id];
          const each = timed
            ? sideTimings(counted, timed, {
                fingerprint: m.fingerprint,
                name: m.machine.name,
              })
            : null;
          if (each) timings.set(m.id, each);
          else
            this.logger.warn(
              `The setups of ${bomItemId} on ${m.machine.name} were not timed: the engine's answer does not hold every operation once.`,
            );
        }
      }
    } catch (err: unknown) {
      this.logger.warn(
        `The setups of ${bomItemId} were not timed on the route machines: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (timings.size === 0) return;
    for (const [at, row] of sides.rows.entries()) {
      const byMachine: Partial<Record<string, MachineTiming>> = {
        ...(row.result?.byMachine ?? {}),
      };
      for (const [id, each] of timings) byMachine[id] = each[at];
      row.result = { ...row.result, byMachine };
      const { error: kept } = await this.writer()
        .from('bom_item_nc_programs')
        .update({ result: row.result })
        .eq('id', row.id)
        .eq('bom_item_id', bomItemId);
      if (kept)
        this.logger.warn(
          `NC program ${row.file_name}: its times in the machines' setups were not kept (${kept.message}).`,
        );
    }
  }

  private async timeEach(
    bomItemId: string,
    programs: readonly KeptRow[],
    machines: readonly TimedMachine[],
    kind: 'mill' | 'lathe',
  ): Promise<void> {
    const stale = (row: KeptRow) =>
      machines.filter(
        ({ id, machine }) =>
          row.result?.byMachine?.[id]?.fingerprint !== ncMachineFingerprint(machine),
      );
    const todo = programs.filter((row) => stale(row).length > 0);
    if (todo.length === 0) return;
    const on = machines.filter(({ id }) =>
      todo.some((row) => stale(row).some((m) => m.id === id)),
    );
    const read: { row: KeptRow; bytes: Buffer }[] = [];
    for (const row of todo) {
      try {
        const bytes = await this.files.download(row.storage_path);
        if (bytes) read.push({ row, bytes });
      } catch (err: unknown) {
        this.logger.warn(
          `NC program ${row.file_name} not read for re-timing: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (read.length === 0) return;
    let times: Record<string, Record<string, unknown>>[];
    try {
      times = await this.timeMany(
        read.map(({ row, bytes }) => ({ name: row.file_name, bytes })),
        on.map(({ id, machine }) => ({ key: id, machine })),
        kind,
      );
    } catch (err: unknown) {
      this.logger.warn(
        `NC programs of ${bomItemId} not timed on the route machines: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
    for (const [i, { row }] of read.entries()) {
      const byMachine: Partial<Record<string, MachineTiming>> = {
        ...(row.result?.byMachine ?? {}),
      };
      for (const { id, machine } of on) {
        const timed = times[i]?.[id];
        if (!timed) continue;
        const warnings = Array.isArray(timed.warnings)
          ? (timed.warnings as { code?: string }[])
          : [];
        byMachine[id] = {
          fingerprint: ncMachineFingerprint(machine),
          machineName: machine.name,
          total_s: Number(timed.total_s) || 0,
          complete: timed.complete !== false,
          spindleHeld: warnings.some((w) => w.code === 'spindle_limit'),
          operations: (Array.isArray(timed.operations)
            ? (timed.operations as MachineTiming['operations'])
            : []
          ).map((o) => keptOperation(o)),
        };
      }
      row.result = { ...row.result, byMachine };
      const { error: kept } = await this.writer()
        .from('bom_item_nc_programs')
        .update({ result: row.result })
        .eq('id', row.id)
        .eq('bom_item_id', bomItemId);
      if (kept)
        this.logger.warn(
          `NC program ${row.file_name}: its times on other machines were not kept (${kept.message}).`,
        );
    }
  }

  async setups(
    input: { id: string; userId: string; token: string },
    machineId?: string,
  ): Promise<NcSetupsView> {
    const found = await this.sidesOnMachine(input, machineId);
    if (!found) return { machine: null, setups: [] };
    const { sides, on, rows } = found;
    await this.timeInSetups(input.id, sides, [on]);
    const machine = {
      id: on.id,
      name: on.machine.name,
      machineClass: on.machine.machineClass,
    };
    const setups = camSetupsOn(rows, on.id, () => on.fingerprint) ?? [];
    return {
      machine,
      setups: setups.map((setup): NcSetupView => {
        const result = setupResultOf(setup);
        const kept = setup.sides as KeptRow[];
        return {
          id: `setup-${String(setup.number)}`,
          number: setup.number,
          of: setup.of,
          fileName: `setup-${String(setup.number)}-of-${String(setup.of)}.nc`,
          kind: 'mill',
          machine: on.machine,
          result,
          totalSeconds: Number(result.total_s) || 0,
          createdAt:
            kept
              .map((row) => row.created_at ?? '')
              .sort()
              .pop() ?? '',
          sides: kept.map((row) => ({
            programId: row.id,
            fileName: row.file_name,
            name: workPlaneOf(row),
          })),
        };
      }),
    };
  }

  async setupToolpaths(
    input: { id: string; userId: string; token: string },
    machineId?: string,
  ): Promise<{ toolpaths: { programId: string; toolpath: Record<string, unknown> }[] }> {
    const found = await this.sidesOnMachine(input, machineId);
    if (!found) return { toolpaths: [] };
    const files = await this.sideFiles(found.sides);
    if (!files)
      throw new ServiceUnavailableException(
        "The part's planned programs could not be read from file storage. Try again in a moment.",
      );
    const answer = await this.sidesOnEngine<{ toolpaths: Record<string, unknown>[] }>(
      '/cam/setup-toolpaths',
      files,
      {
        setups: found.on.setups,
        machine: found.on.machine.limits,
      },
      'read the toolpaths of the setups of',
    );
    if (answer.toolpaths.length !== found.on.setups.length)
      throw new ServiceUnavailableException(
        'The CAD engine answered for another number of setups: try again.',
      );
    return {
      toolpaths: answer.toolpaths.map((toolpath, at) => ({
        programId: `setup-${String(at + 1)}`,
        toolpath,
      })),
    };
  }

  async setupProgram(
    input: { id: string; userId: string; token: string },
    number: number,
    machineId?: string,
  ): Promise<{ fileName: string; gcode: string }> {
    const found = await this.sidesOnMachine(input, machineId);
    if (!found || number < 1 || number > found.on.setups.length)
      throw new NotFoundException('The part has no such setup on its machine');
    const files = await this.sideFiles(found.sides);
    if (!files)
      throw new ServiceUnavailableException(
        "The part's planned programs could not be read from file storage. Try again in a moment.",
      );
    const answer = await this.sidesOnEngine<{ setups: { gcode?: string }[] }>(
      '/cam/setup-programs',
      files,
      { setups: found.on.setups },
      'write the setup programs of',
    );
    const gcode = answer.setups[number - 1]?.gcode;
    if (!gcode)
      throw new ServiceUnavailableException(
        'The CAD engine did not write the setup program: try again.',
      );
    return {
      fileName: `setup-${String(number)}-of-${String(found.on.setups.length)}.nc`,
      gcode,
    };
  }

  private async sidesOnMachine(
    input: { id: string; userId: string; token: string },
    machineId?: string,
  ): Promise<{
    rows: KeptRow[];
    sides: PlannedSides<KeptRow>;
    on: TimedMachine & { setups: number[][]; fingerprint: string };
  } | null> {
    await this.bomItems.findOne(input.id, input.userId, input.token);
    const rows = await this.kept(input.id, input.token);
    const sides = plannedSides(rows);
    if (!sides) return null;
    let record: MachineRecord;
    try {
      record = await this.machineRecord(input, machineId, 'mill');
    } catch (err: unknown) {
      if (!machineId && err instanceof BadRequestException) return null;
      throw err;
    }
    const machine = ncMachineOf(record);
    if (!machine) return null;
    const [on] = await this.inSetups(sides, [
      { id: record.id, machine, axes: millAxesOf(record) },
    ]);
    return on ? { rows, sides, on } : null;
  }

  private async sidesOnEngine<T>(
    path: string,
    files: readonly { name: string; bytes: Buffer; stated: unknown }[],
    fields: Record<string, unknown>,
    what: string,
  ): Promise<T> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const FormData = require('form-data') as new () => {
      append(name: string, value: unknown, options?: unknown): void;
      getHeaders(): Record<string, string>;
    };
    const form = new FormData();
    for (const f of files)
      form.append('programs', f.bytes, { filename: f.name, contentType: 'text/plain' });
    form.append('stated', JSON.stringify(files.map((f) => f.stated)));
    for (const [name, value] of Object.entries(fields))
      form.append(name, JSON.stringify(value));
    try {
      const response = await cadEngineHttp.post<T>(`${this.cadEngineUrl}${path}`, form, {
        headers: {
          ...form.getHeaders(),
          ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }),
        },
        timeout: ENGINE_TIMEOUT_MS,
        maxContentLength: 200 * 1024 * 1024,
        maxBodyLength: NC_TIMES_MAX_BYTES,
      });
      return response.data;
    } catch (e: unknown) {
      const failure = e as {
        response?: { status?: number; data?: { detail?: unknown } };
        message?: string;
      };
      const status = failure.response?.status;
      const detail =
        typeof failure.response?.data?.detail === 'string'
          ? failure.response.data.detail
          : (failure.message ?? 'no answer');
      if (!status || status === 429 || status >= 500) {
        this.logger.warn(`NC setups: the engine did not ${what} the part: ${detail}`);
        throw new ServiceUnavailableException(
          `The CAD engine is busy and did not ${what} the part: try again in a minute.`,
        );
      }
      this.logger.warn(`NC setups: the engine could not ${what} the part: ${detail}`);
      throw new UnprocessableEntityException(
        `The CAD engine could not ${what} the part: ${detail}`,
      );
    }
  }

  async toolpaths(input: {
    id: string;
    userId: string;
    token: string;
  }): Promise<{ toolpaths: { programId: string; toolpath: Record<string, unknown> }[] }> {
    await this.bomItems.findOne(input.id, input.userId, input.token);
    const { data, error } = await this.database
      .getUserClient(input.token)
      .from('bom_item_nc_programs')
      .select('id, file_name, storage_path, kind, machine, result')
      .eq('bom_item_id', input.id);
    if (error)
      throw new InternalServerErrorException(
        `The part's NC programs could not be read: ${error.message}`,
      );
    const bySetup = (a: ToolpathRow, b: ToolpathRow) =>
      (a.result?.generated?.setupIndex ?? 0) - (b.result?.generated?.setupIndex ?? 0);
    const kept = data as ToolpathRow[];
    const mill = kept
      .filter(
        (r) =>
          r.kind === 'mill' && isGeneratedProgram(r.file_name) && r.result?.generated,
      )
      .sort(bySetup);
    const wire = kept
      .filter(
        (r) =>
          r.kind === 'wire' &&
          isWireProgram(r.file_name) &&
          Number((r.result as { total_s?: unknown } | null)?.total_s) > 0,
      )
      .sort(bySetup);
    const out: { programId: string; toolpath: Record<string, unknown> }[] = [];
    for (const [kind, rows] of [
      ['mill', mill],
      ['wire', wire],
    ] as const) {
      const read: { row: ToolpathRow; bytes: Buffer }[] = [];
      for (const row of rows)
        read.push({
          row,
          bytes: await this.download(row.storage_path, 'the NC program'),
        });
      let batch: typeof read = [];
      let bytes = 0;
      const flush = async () => {
        if (batch.length === 0) return;
        const paths = await this.toolpathBatch(
          batch.map(({ row, bytes: b }) => ({
            name: row.file_name,
            bytes: b,
            machine: row.machine,
          })),
          kind,
        );
        out.push(
          ...batch.map(({ row }, i) => ({ programId: row.id, toolpath: paths[i] })),
        );
        batch = [];
        bytes = 0;
      };
      for (const r of read) {
        if (
          batch.length >= NC_TIMES_MAX_PROGRAMS ||
          bytes + r.bytes.length > NC_TIMES_MAX_BYTES
        )
          await flush();
        batch.push(r);
        bytes += r.bytes.length;
      }
      await flush();
    }
    return { toolpaths: out };
  }

  private async toolpathBatch(
    programs: readonly { name: string; bytes: Buffer; machine: NcMachine }[],
    kind: ProgramKind = 'mill',
  ): Promise<Record<string, unknown>[]> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const FormData = require('form-data') as new () => {
      append(name: string, value: unknown, options?: unknown): void;
      getHeaders(): Record<string, string>;
    };
    const form = new FormData();
    for (const p of programs)
      form.append('programs', p.bytes, { filename: p.name, contentType: 'text/plain' });
    form.append('machines', JSON.stringify(programs.map((p) => p.machine.limits)));
    form.append('kind', kind);
    try {
      const response = await cadEngineHttp.post<{ toolpaths: Record<string, unknown>[] }>(
        `${this.cadEngineUrl}/cam/nc-toolpaths`,
        form,
        {
          headers: {
            ...form.getHeaders(),
            ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }),
          },
          timeout: ENGINE_TIMEOUT_MS,
          maxContentLength: 200 * 1024 * 1024,
          maxBodyLength: 4 * NC_PROGRAM_MAX_BYTES,
        },
      );
      if (response.data.toolpaths.length !== programs.length)
        throw new Error('the engine answered for another number of programs');
      return response.data.toolpaths;
    } catch (e: unknown) {
      const failure = e as {
        response?: { status?: number; data?: { detail?: unknown } };
        message?: string;
      };
      const status = failure.response?.status;
      const detail =
        typeof failure.response?.data?.detail === 'string'
          ? failure.response.data.detail
          : (failure.message ?? 'no answer');
      if (!status || status === 429 || status >= 500) {
        this.logger.warn(
          `NC programs: the engine did not read their toolpaths: ${detail}`,
        );
        throw new ServiceUnavailableException(
          'The CAD engine is busy and did not read the toolpaths: try again in a minute.',
        );
      }
      this.logger.warn(
        `NC programs: the engine could not read their toolpaths: ${detail}`,
      );
      throw new UnprocessableEntityException(
        "The CAD engine could not read the setups' toolpaths.",
      );
    }
  }

  private async timeMany(
    programs: readonly { name: string; bytes: Buffer }[],
    machines: readonly { key: string; machine: NcMachine }[],
    kind: ProgramKind,
  ): Promise<Record<string, Record<string, unknown>>[]> {
    const batches: { name: string; bytes: Buffer }[][] = [];
    let bytes = 0;
    for (const p of programs) {
      const last = batches[batches.length - 1];
      if (
        !last ||
        last.length >= NC_TIMES_MAX_PROGRAMS ||
        bytes + p.bytes.length > NC_TIMES_MAX_BYTES
      ) {
        batches.push([p]);
        bytes = p.bytes.length;
      } else {
        last.push(p);
        bytes += p.bytes.length;
      }
    }
    const times: Record<string, Record<string, unknown>>[] = [];
    for (const batch of batches)
      times.push(...(await this.timeBatch(batch, machines, kind)));
    return times;
  }

  private async timeBatch(
    programs: readonly { name: string; bytes: Buffer }[],
    machines: readonly { key: string; machine: NcMachine }[],
    kind: ProgramKind,
  ): Promise<Record<string, Record<string, unknown>>[]> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const FormData = require('form-data') as new () => {
      append(name: string, value: unknown, options?: unknown): void;
      getHeaders(): Record<string, string>;
    };
    const form = new FormData();
    for (const p of programs)
      form.append('programs', p.bytes, { filename: p.name, contentType: 'text/plain' });
    form.append(
      'machines',
      JSON.stringify(
        machines.map(({ key, machine }) => ({
          key,
          limits: machine.limits,
          spindle_limit_rpm: machine.spindleLimitRpm,
          live_limit_rpm: machine.liveToolLimitRpm,
        })),
      ),
    );
    form.append('kind', kind);
    try {
      const response = await cadEngineHttp.post<{
        programs: { name: string; times: Record<string, Record<string, unknown>> }[];
      }>(`${this.cadEngineUrl}/cam/nc-times`, form, {
        headers: {
          ...form.getHeaders(),
          ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }),
        },
        timeout: ENGINE_TIMEOUT_MS,
        maxContentLength: 50 * 1024 * 1024,
        maxBodyLength: 4 * NC_PROGRAM_MAX_BYTES,
      });
      return response.data.programs.map((p) => p.times);
    } catch (e: unknown) {
      const failure = e as {
        response?: { status?: number; data?: { detail?: unknown } };
        message?: string;
      };
      const status = failure.response?.status;
      const detail =
        typeof failure.response?.data?.detail === 'string'
          ? failure.response.data.detail
          : (failure.message ?? 'no answer');
      if (!status || status === 429 || status >= 500) {
        this.logger.warn(`NC programs: the engine did not time them: ${detail}`);
        throw new ServiceUnavailableException(
          `The CAD engine did not answer, so it did not time the NC programs (${detail}).`,
        );
      }
      throw new UnprocessableEntityException(
        `The CAD engine could not time the NC programs: ${detail}`,
      );
    }
  }

  private machineOf(record: {
    machine_name: string | null;
    machine_class: string | null;
    location: string | null;
    specs: Record<string, unknown> | null;
  }): NcMachine {
    const machine = ncMachineOf(record);
    if (!machine)
      throw new UnprocessableEntityException(
        `${record.machine_name ?? 'The machine'} has no rapid traverse rate on its record (HR Rates): an NC program cannot be timed on it.`,
      );
    return machine;
  }

  private async keep(
    ctx: {
      id: string;
      userId: string;
      organizationId: string;
      token: string;
      bomId: string;
    },
    file: Express.Multer.File,
    machine: NcMachine,
    kind: ProgramKind,
    result: Record<string, unknown>,
  ): Promise<NcProgramView> {
    const { id, userId, organizationId, token } = ctx;
    const projectId = await this.bomItems.getProjectIdForBOM(ctx.bomId, token);
    const stored = await this.files.uploadFile(
      {
        fieldname: file.fieldname,
        originalname: file.originalname,
        encoding: '',
        mimetype: file.mimetype,
        size: file.size,
        buffer: file.buffer,
      },
      'nc',
      userId,
      projectId,
      id,
    );
    const row = {
      bom_item_id: id,
      organization_id: organizationId,
      file_name: file.originalname,
      storage_path: stored.storagePath,
      kind,
      machine,
      result,
      total_s: Number(result.total_s) || 0,
      created_by: userId,
    };
    const { data, error } = await this.writer()
      .from('bom_item_nc_programs')
      .insert(row)
      .select(COLUMNS)
      .single();
    if (error) {
      await this.files.deleteFile(stored.storagePath).catch(() => undefined);
      throw new InternalServerErrorException(
        `The NC program could not be kept with the part: ${error.message}`,
      );
    }
    return view(data);
  }

  async remove(
    input: { id: string; userId: string; token: string },
    programId: string,
  ): Promise<void> {
    await this.bomItems.findOne(input.id, input.userId, input.token);
    const { data } = await this.database
      .getUserClient(input.token)
      .from('bom_item_nc_programs')
      .select('id, storage_path')
      .eq('id', programId)
      .eq('bom_item_id', input.id)
      .maybeSingle();
    if (!data) throw new NotFoundException('NC program not found');
    const { error } = await this.writer()
      .from('bom_item_nc_programs')
      .delete()
      .eq('id', programId)
      .eq('bom_item_id', input.id);
    if (error)
      throw new InternalServerErrorException(
        `The NC program could not be removed: ${error.message}`,
      );
    await this.files
      .deleteFile((data as { storage_path: string }).storage_path)
      .catch((err: unknown) => {
        this.logger.warn(
          `a removed NC program's file was not deleted from storage: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
  }

  async toolpath(
    input: { userId: string; token: string },
    programId: string,
  ): Promise<Record<string, unknown>> {
    const { data } = await this.database
      .getUserClient(input.token)
      .from('bom_item_nc_programs')
      .select('bom_item_id, file_name, storage_path, kind, machine')
      .eq('id', programId)
      .maybeSingle();
    if (!data) throw new NotFoundException('NC program not found');
    const row: {
      bom_item_id: string;
      file_name: string;
      storage_path: string;
      kind: 'mill' | 'lathe';
      machine: NcMachine;
    } = data;
    await this.bomItems.findOne(row.bom_item_id, input.userId, input.token);
    const bytes = await this.download(row.storage_path, 'the NC program');
    return this.engine(
      '/cam/nc-toolpath',
      bytes,
      row.file_name,
      row.machine,
      row.kind,
      'read the toolpath of',
    );
  }

  private async download(path: string, what: string): Promise<Buffer> {
    let bytes: Buffer | null;
    try {
      bytes = await this.files.download(path);
    } catch (err: unknown) {
      this.logger.error(
        `could not read ${path}: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new ServiceUnavailableException(
        `The file storage could not be reached to read ${what}. Try again in a moment.`,
      );
    }
    if (bytes === null)
      throw new NotFoundException(
        `${what[0].toUpperCase()}${what.slice(1)} is not in file storage any more: upload it again.`,
      );
    return bytes;
  }

  private async generateOnEngine(
    model: Buffer,
    fileName: string,
    group: string,
    maxRpm: number,
    maxFeed: number,
    kind: 'mill' | 'lathe',
    threads: CamThread[] | null = null,
    spindleKw: number | null = null,
    stock: { sizesMm: readonly number[]; boreMm?: number } | null = null,
    precision: CamPrecision | null = null,
    routeWork: CamRouteWork | null = null,
    reference: ReferenceCutting | null = null,
    materialAssumed = false,
    liveRpm: number | null = null,
  ): Promise<EngineGeneration> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const FormData = require('form-data') as new () => {
      append(name: string, value: unknown, options?: unknown): void;
      getHeaders(): Record<string, string>;
    };
    const form = new FormData();
    form.append('file', model, {
      filename: fileName,
      contentType: 'application/octet-stream',
    });
    form.append('material', group);
    form.append('max_rpm', String(Math.min(100_000, Math.max(100, maxRpm))));
    form.append('max_feed_mm_min', String(Math.min(200_000, Math.max(100, maxFeed))));
    form.append('kind', kind);
    if (threads) form.append('threads', JSON.stringify(threads.slice(0, 200)));
    if (spindleKw != null) form.append('spindle_kw', String(spindleKw));
    if (stock) form.append('stock_mm', JSON.stringify(stock.sizesMm));
    if (stock?.boreMm != null) form.append('stock_bore_mm', String(stock.boreMm));
    if (precision) form.append('precision', JSON.stringify(precision));
    if (reference) form.append('reference', JSON.stringify(reference));
    if (materialAssumed) form.append('material_assumed', 'true');
    if (kind === 'lathe' && liveRpm != null)
      form.append('live_rpm', String(Math.min(100_000, Math.max(100, liveRpm))));
    if (routeWork?.madeElsewhere.length)
      form.append(
        'made_elsewhere',
        JSON.stringify(routeWork.madeElsewhere.slice(0, 2000)),
      );
    if (kind === 'lathe' && routeWork?.turned.length)
      form.append('turned', JSON.stringify(routeWork.turned.slice(0, 200)));
    try {
      const response = await cadEngineHttp.post<EngineGeneration>(
        `${this.cadEngineUrl}/cam/generate`,
        form,
        {
          headers: {
            ...form.getHeaders(),
            ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }),
          },
          timeout: GENERATE_TIMEOUT_MS,
          maxContentLength: 200 * 1024 * 1024,
        },
      );
      return response.data;
    } catch (e: unknown) {
      const failure = e as {
        response?: { status?: number; data?: { detail?: unknown } };
        message?: string;
      };
      const detail =
        typeof failure.response?.data?.detail === 'string'
          ? failure.response.data.detail
          : (failure.message ?? 'no answer');
      if (engineMayAnswerLater(e)) {
        this.logger.warn(`NC program generation: the engine did not answer: ${detail}`);
        throw new ServiceUnavailableException(
          `The CAD engine did not answer, so no toolpaths were generated (${detail}).`,
        );
      }
      throw new UnprocessableEntityException(
        `Toolpaths could not be generated from this model: ${detail}`,
      );
    }
  }

  private async machineRecord(
    input: { id: string; userId: string; token: string },
    machineId?: string,
    wanted?: NcKind,
  ): Promise<MachineRecord> {
    const { id, token } = input;
    const db = this.database.getUserClient(token);
    const what =
      wanted === 'lathe'
        ? 'CNC lathe'
        : wanted === 'mill'
          ? 'CNC mill'
          : 'CNC mill or lathe';
    let mhrId = machineId ?? null;
    if (!mhrId) {
      const { data } = await db
        .from('process_cost_records')
        .select('mhr_id, machine_name, machine_class, cycle_time, notes')
        .eq('bom_item_id', id)
        .eq('is_active', true)
        .not('mhr_id', 'is', null)
        .order('cycle_time', { ascending: false });
      const lines = (
        (data ?? []) as {
          mhr_id: string;
          machine_class: string | null;
          notes: string | null;
        }[]
      ).filter((l) => ncKindOf(l.machine_class, wanted) != null);
      mhrId = ownMachineLine(lines)?.mhr_id ?? null;
    }
    mhrId ??= await this.routeMachine(input, wanted);
    if (!mhrId)
      throw new BadRequestException(
        `Choose the machine to time the program on: this part's applied route has no ${what}.`,
      );
    const { data, error } = await db
      .from('mhr_records')
      .select('id, machine_name, machine_class, location, max_z_mm, specs')
      .eq('id', mhrId)
      .maybeSingle();
    if (error)
      throw new InternalServerErrorException(
        `The machine could not be read: ${error.message}`,
      );
    if (!data) throw new NotFoundException('Machine not found');
    const row = data as MachineRecord;
    if (ncKindOf(row.machine_class, wanted) == null) {
      throw new BadRequestException(
        `${row.machine_name ?? 'The machine'} (${(row.machine_class ?? 'no class').replace(/_/g, ' ')}) does not run ${wanted === 'lathe' ? 'a turning' : wanted === 'mill' ? 'a milling' : 'an NC'} program: choose a ${what}.`,
      );
    }
    return row;
  }

  private time(
    file: Express.Multer.File,
    machine: NcMachine,
    kind: 'mill' | 'lathe',
  ): Promise<Record<string, unknown>> {
    return this.engine(
      '/cam/nc-time',
      file.buffer,
      file.originalname,
      machine,
      kind,
      'time',
    );
  }

  private async engine(
    path: string,
    program: Buffer,
    fileName: string,
    machine: NcMachine,
    kind: ProgramKind,
    what: string,
  ): Promise<Record<string, unknown>> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const FormData = require('form-data') as new () => {
      append(name: string, value: unknown, options?: unknown): void;
      getHeaders(): Record<string, string>;
    };
    const form = new FormData();
    form.append('program', program, { filename: fileName, contentType: 'text/plain' });
    form.append('machine', JSON.stringify(machine.limits));
    form.append('kind', kind);
    if (path === '/cam/nc-time' && machine.spindleLimitRpm != null)
      form.append('spindle_limit_rpm', String(machine.spindleLimitRpm));
    if (path === '/cam/nc-time' && machine.liveToolLimitRpm != null)
      form.append('live_limit_rpm', String(machine.liveToolLimitRpm));
    try {
      const response = await cadEngineHttp.post<Record<string, unknown>>(
        `${this.cadEngineUrl}${path}`,
        form,
        {
          headers: {
            ...form.getHeaders(),
            ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }),
          },
          timeout: ENGINE_TIMEOUT_MS,
          maxContentLength: 50 * 1024 * 1024,
        },
      );
      return response.data;
    } catch (e: unknown) {
      const failure = e as {
        response?: { status?: number; data?: { detail?: unknown } };
        message?: string;
      };
      const status = failure.response?.status;
      const detail =
        typeof failure.response?.data?.detail === 'string'
          ? failure.response.data.detail
          : (failure.message ?? 'no answer');
      if (!status || status === 429 || status >= 500) {
        this.logger.warn(`NC program: the engine did not ${what} it: ${detail}`);
        throw new ServiceUnavailableException(
          `The CAD engine did not answer, so it did not ${what} the NC program (${detail}).`,
        );
      }
      throw new UnprocessableEntityException(
        `The CAD engine could not ${what} the NC program: ${detail}`,
      );
    }
  }

  private writer() {
    return this.database.getPrivilegedClient(
      "nc programs: keep a part's NC program and its time after an RLS check of the BOM item",
    );
  }
}
