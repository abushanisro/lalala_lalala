import { BadRequestException, Injectable, InternalServerErrorException, Logger, NotFoundException, Optional, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';

import { FileStorageService } from './file-storage.service';
import { DatabaseService } from '../../../common/database/database.service';
import { DEFAULT_CAD_ENGINE_URL } from '../../../common/engine-urls';
import { cadEngineHttp, engineMayAnswerLater } from '../../../common/resilience/engine-http';
import type { BomItemCostingService } from '../bom-item-costing.service';
import { BOMItemsService } from '../bom-items.service';
import { camFingerprint } from '../analysis-status';
import { camThreadsOf, type CamRouteWork, type CamThread } from '../costing/cam/cam-threads';
import { camPrecisionOf, type CamPrecision } from '../costing/cam/cam-precision';
import { camSetupGroups, camSetupsOn, millAxesOf, plannedSides, setupResultOf, sideTimings, workPlaneOf, type EngineSetupTimes, type MillSetupAxes, type PlannedSides } from '../costing/cam/cam-setups';
import { GENERATED_PREFIX, isGeneratedProgram, type MachineTiming, type StoredNcProgram } from '../costing/cam/cam-time';
import { cuttingGroupMatch, maxSpindleRpm, spindlePowerKw } from '../costing/cam/cutting-group';
import { NC_PROGRAM_EXTENSIONS, ncKindOf, ncMachineFingerprint, ncMachineOf, ncWireMachineOf, type NcKind, type NcMachine, type ProgramKind } from '../costing/cam/nc-machine';
import { WIRE_PREFIX, isWireProgram } from '../costing/cam/wire-program';
import { setupAngleToleranceDeg } from '../costing/machining/setup-axis-rule';

import type { ReferenceCutting } from '../costing/cam/reference-cutting';

/** A long 3D finishing program is tens of megabytes of text: reading and timing it takes the engine a minute at most. */
const ENGINE_TIMEOUT_MS = 180_000;
/** The engine's own limit (cad-engine main.py NC_PROGRAM_MAX_BYTES). */
export const NC_PROGRAM_MAX_BYTES = 50 * 1024 * 1024;
/** What one /cam/nc-times call takes (cad-engine main.py NC_TIMES_MAX_PROGRAMS, NC_TIMES_MAX_BYTES): more is timed in several calls. */
export const NC_TIMES_MAX_PROGRAMS = 24;
const NC_TIMES_MAX_BYTES = 4 * NC_PROGRAM_MAX_BYTES;
/** The machines one timing call takes (cad-engine main.py NC_TIMES_MAX_MACHINES), and the sides one setup call takes (NC_SETUP_MAX_SIDES). */
const NC_TIMES_MAX_MACHINES = 16;
export const NC_SETUP_MAX_SIDES = 96;

/** Reading the model and planning every setup: a large part is a few minutes of the engine's time. */
const GENERATE_TIMEOUT_MS = 300_000;
export { GENERATED_PREFIX };
/** A kept program as the setups' toolpaths are read from it (NcProgramService.toolpaths). */
interface ToolpathRow {
  id: string; file_name: string; storage_path: string; kind: ProgramKind; machine: NcMachine;
  /** `setupIndex`: the program's place among the part's generated programs, as it is kept (generateNow). */
  result: { generated?: { setupIndex?: number } | null } | null;
}

/** The spindle speed generated programs are held to when the machine record states none. */
const ASSUMED_MAX_RPM = 12_000;

/** What the engine says of a generation (cad-engine cam/generate.py), kept with each generated program's result as `generated`. */
interface EngineGeneration {
  version: string;
  material_group: string;
  /** Each cutting figure with what it rests on (cad-engine cam/cutting_data.py); absent from an engine before cam-gen-23. */
  cutting_sources?: { value: string; figure: string; basis: string; source: string; check?: boolean }[];
  tools: unknown[];
  /** Each setup's program, with the side of the part it is cut from (its tool axis, from the part to the spindle; a lathe op states none). */
  /** `operations`: what each operation of the program is, in the order it runs them (cad-engine cam/generate.py _stated). */
  programs: { name: string; frame: string; axis?: number[] | null; gcode: string; operations?: { operation?: string | null; faces?: number[] | null }[] | null }[];
  stock_mm: number[];
  volumes_mm3: Record<string, number>;
  unreached_pct: number;
  holes: Record<string, number>;
  assumptions: string[];
  warnings: string[];
  /** What the programs leave uncut, in a few words each (absent from engines before cam-gen-3). */
  not_generated?: string[];
  /** What they leave uncut that the engine estimated, each with its minutes, process and basis (cam-gen-10 on). */
  estimated?: {
    what: string; minutes: number; process: 'mill' | 'edm'; basis: string; face_ids?: number[];
    /** Inside corners open at both ends: the wire EDM cut of them (cam-gen-16). */
    wire?: { cuts: { path_mm: number; thickness_mm: number; count: number }[]; starts: number };
  }[];
  /** "drawing": planned from the part's 2D drawing (cam/drawing_cam.py). */
  source?: string;
}

/** The machining lines whose machine an NC program runs on; not a bench, a deburr station or an inspection. */

/** What the app shows of one NC program: the file, the machine it was timed on, and the engine's answer. */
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
  id: string; file_name: string; kind: 'mill' | 'lathe'; machine: NcMachine; result: Record<string, unknown>; total_s: number | string; created_at: string;
}

/**
 * One setup of a milled part on a machine, shown as a program is: the engine's time of the setup's one program, written from the sides
 * the part is planned from (cam-setups.ts). It is no kept program: `id` is its place among the setups ("setup-1").
 */
export interface NcSetupView extends NcProgramView {
  /** Its place among the machine's setups, from 1 in the order they are run, and how many the machine takes. */
  number: number;
  of: number;
  /** The sides of the part it cuts: the planned programs it is written from, in the order they are planned. */
  sides: { programId: string; fileName: string; name: string }[];
}

/** A milled part's setups on its machine; none when its programs are not sides planned from its 3D model, or it has no mill to run them. */
export interface NcSetupsView {
  machine: { id: string; name: string; machineClass: string } | null;
  setups: NcSetupView[];
}

/** A kept program as it is read for timing. */
type KeptRow = StoredNcProgram & { id: string; storage_path: string };
/** A machine to time on: its record's id, its dynamics, and what of it decides its setups. */
interface TimedMachine { id: string; machine: NcMachine; axes: MillSetupAxes }
type MachineRecord = { id: string; machine_name: string | null; machine_class: string | null; location: string | null; specs: Record<string, unknown> | null };

const COLUMNS = 'id, file_name, kind, machine, result, total_s, created_at';
/** A kept program as the app shows it. Its times on the route's machines (result.byMachine) are the costing's and the setups' own record, not shown with it. */
const view = (r: NcProgramRow): NcProgramView => {
  const { byMachine: _kept, ...result } = r.result;
  return { id: r.id, fileName: r.file_name, kind: r.kind, machine: r.machine, result, totalSeconds: Number(r.total_s), createdAt: r.created_at };
};

const setting = (value: string | undefined, fallback: string): string => (value === undefined || value === '' ? fallback : value);

/**
 * A part's NC programs, each timed on a machine (migration 1217): the CAM way of finding its cycle time, beside the costing calculators.
 * The program is kept in the file store; the CAD engine reads and times it (POST /cam/nc-time) on the machine the part's applied route
 * machines it on, or one the person names; the answer is kept with the part. This service decides nothing about cost.
 */
/**
 * Of a part's saved NC machine lines, longest-running first, the one its programs are planned on: a line of the route's own machine (a
 * machining route is named by its machine's class, and Apply notes the route on every line it writes), else the longest-running.
 */
export function ownMachineLine<L extends { machine_class: string | null; notes?: string | null }>(lines: readonly L[]): L | null {
  const route = lines.map((l) => /^auto_fill_from_route:(.+)$/.exec(l.notes ?? '')?.[1]).find((r) => !!r);
  return lines.find((l) => l.machine_class === route) ?? lines[0] ?? null;
}

@Injectable()
export class NcProgramService {
  private readonly logger = new Logger(NcProgramService.name);
  /** The generations under way, by part and machine (generate). */
  private readonly generating = new Map<string, Promise<NcProgramView[]>>();
  private readonly cadEngineUrl = setting(process.env.CAD_ENGINE_URL, DEFAULT_CAD_ENGINE_URL);
  private readonly cadEngineApiKey = setting(process.env.CAD_ENGINE_API_KEY, '');

  constructor(
    private readonly bomItems: BOMItemsService,
    private readonly files: FileStorageService,
    private readonly database: DatabaseService,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  async list(id: string, userId: string, token: string): Promise<NcProgramView[]> {
    await this.bomItems.findOne(id, userId, token); // a part of another organization is "not found"
    const { data, error } = await this.database.getUserClient(token).from('bom_item_nc_programs').select(COLUMNS)
      .eq('bom_item_id', id).order('created_at', { ascending: false });
    if (error) throw new InternalServerErrorException(`The part's NC programs could not be read: ${error.message}`);
    // The shop's own programs, newest first; then the generated ones in the order the part is made (setup 1, 2, ...).
    const made = (row: NcProgramRow): number => Number((row.result.generated as { setupIndex?: unknown } | undefined)?.setupIndex) || 0;
    const rows = data as NcProgramRow[];
    return [...rows.filter((r) => made(r) === 0), ...rows.filter((r) => made(r) > 0).sort((a, b) => made(a) - made(b))].map(view);
  }

  /**
   * Keeps `file` as one of the part's NC programs and times it. The machine is `machineId` (an HR Rates machine record) when given, else
   * the cutting machine of the part's applied route that runs longest. A part with neither is refused: there is no machine to time on.
   */
  async add(input: { id: string; userId: string; organizationId: string; token: string }, file: Express.Multer.File, machineId?: string): Promise<NcProgramView> {
    const { id, userId, organizationId, token } = input;
    const item = await this.bomItems.findOne(id, userId, token);
    const ext = `.${file.originalname.split('.').pop()?.toLowerCase() ?? ''}`;
    if (!NC_PROGRAM_EXTENSIONS.includes(ext)) {
      throw new BadRequestException(`Send the NC program as text: ${NC_PROGRAM_EXTENSIONS.join(', ')}`);
    }
    if (file.size > NC_PROGRAM_MAX_BYTES) throw new BadRequestException(`The NC program is larger than ${NC_PROGRAM_MAX_BYTES / (1024 * 1024)} MB`);

    const record = await this.machineRecord(input, machineId);
    const machine = this.machineOf(record);
    const kind = ncKindOf(machine.machineClass)!;
    const result = await this.time(file, machine, kind);
    return this.keep({ id, userId, organizationId, token, bomId: item.bomId }, file, machine, kind, result);
  }

  /**
   * NC programs generated from the part's 3D model (cad-engine POST /cam/generate): one per setup, each timed on the part's machine (or
   * `machineId`) and kept like an uploaded program, with what the generation assumed and did not do in its result (`generated`). A new
   * generation replaces the part's earlier generated programs; uploaded ones are kept. On a milling machine the part is milled in setups
   * (cam/generate.py); on a lathe it is turned in two ops about its axis (cam/turning.py). A part with no 3D model has no programs:
   * its cutting is timed by the calculators (user decision 2026-12-15), and asking for a generation is refused.
   */
  async generate(input: { id: string; userId: string; organizationId: string; token: string }, machineId?: string): Promise<NcProgramView[]> {
    // One generation per part and machine at a time. Opening a part started up to three for it at once (the CAM panel, the analysis
    // run, an Apply): the engine runs two heavy jobs at a time, so they queued behind each other and the analysis, and were refused
    // as busy (2026-12-10). A request for one already under way waits for that one and gets its programs.
    // The caller must be able to open the part before it may join a generation already under way: the shared promise holds the
    // programs of whoever started it.
    await this.bomItems.findOne(input.id, input.userId, input.token);
    const key = `${input.id}:${machineId ?? ''}`;
    const under = this.generating.get(key);
    if (under) return under;
    // The route's wire-cut slots get their own program after the part's milling or turning programs. It is another machine's work:
    // a wire program that cannot be written leaves the part's other programs as they are, and is said in the log.
    const run = this.generateNow(input, machineId)
      .then(async (programs) => {
        await this.generateWire(input).catch((e: unknown) => {
          this.logger.warn(`The wire EDM program of ${input.id} was not written: ${e instanceof Error ? e.message : String(e)}`);
        });
        return programs;
      })
      .finally(() => { this.generating.delete(key); });
    this.generating.set(key, run);
    return run;
  }

  /**
   * The part's programs planned on the NC machine of the route an Apply would write for it now (BomItemCostingService.camMachineOf), not
   * on the machine of its saved cost lines: for a part whose analysis has just changed its family, whose saved lines are its old
   * family's route (AnalysisRunService). Where the costing names no such machine (no place the part is made in), as `generate`.
   */
  async generateOnNewRoute(input: { id: string; userId: string; organizationId: string; token: string }): Promise<NcProgramView[]> {
    return this.generate(input, (await this.routeMachine(input)) ?? undefined);
  }

  private async generateNow(input: { id: string; userId: string; organizationId: string; token: string }, machineId?: string): Promise<NcProgramView[]> {
    const { id, userId, organizationId, token } = input;
    const item = await this.bomItems.findOne(id, userId, token);
    const modelPath = item.fileStepPath ?? item.file3dPath;
    // A part with only a drawing has no model to program from: its cutting is timed by the calculators, on what the drawing states.
    if (!modelPath) throw new BadRequestException({ code: 'no_model_to_program', message: 'This part has only a drawing: its cycle time comes from the calculators. CAM programs are planned from a 3D model.' });

    const record = await this.machineRecord(input, machineId);
    const machine = this.machineOf(record);
    const kind = ncKindOf(machine.machineClass)!;
    const { group, recognised } = cuttingGroupMatch(item.materialGrade, item.material);
    const statedRpm = maxSpindleRpm(record.specs);
    // The programs tap the part's threads (its drawing's and its model's tapped holes, as its costing taps them): a mill's, and a
    // lathe's live tools on the holes off its axis. Milling holds roughing to the spindle's power; the lathe programs do not.
    const called = camThreadsOf(item.drawingIntelligence, item.featureGraph);
    const kw = kind === 'mill' ? spindlePowerKw(record.specs) : null;
    // The programs cut from the piece the quote buys (BomItemCostingService.camStockOf: a mill's box, a lathe's bar or tube), so their
    // time and the material cost are of one piece.
    const stock = await this.boughtStock(input, kind);
    // What the route makes by another process (a slot wire EDM cuts) is not these programs' work, and a lathe turns the drawing's
    // external threads and rolls its knurls (BomItemCostingService.camRouteWorkOf): each feature is costed once.
    const routeWork = await this.fromCosting(input, 'route work', (costing) => costing.camRouteWorkOf(input.id, input.userId, input.token, kind));
    // Milling holds what the drawing asks (camPrecisionOf): reamed holes, semi-finished walls, the 3D surfaces' finish.
    // The jig-boring limit only decides the Reaming rule, which a tightest tolerance starts.
    const precision = kind === 'mill' ? camPrecisionOf(item, (item.tightestToleranceMm ?? 0) > 0 ? await this.jigBoreLimitMm() : null) : null;
    // The reference workbook's ranges for the part's material (BomItemCostingService.camReferenceCuttingOf): shown beside each of the
    // tool makers' figures a mill is planned with, and its ball nose rows are what a ball nose runs at. Not reachable, or no row for
    // the material: no range is shown.
    const reference = kind === 'mill'
      ? await this.fromCosting(input, 'reference cutting data', (costing) => costing.camReferenceCuttingOf(input.id, input.userId, input.token))
      : null;
    const model = await this.download(modelPath, "the part's 3D model");
    const generation = await this.generateOnEngine(model, modelPath.split('/').pop() ?? 'model.step', group, statedRpm ?? ASSUMED_MAX_RPM,
      machine.limits.max_feed_mm_min, kind, called?.threads ?? null, kw, stock ?? null, precision, routeWork, reference, !recognised);
    const assumptions = [
      ...generation.assumptions,
      statedRpm == null
        ? `${machine.name}'s record states no top spindle speed: ${ASSUMED_MAX_RPM.toLocaleString('en-US')} rpm assumed`
        : `spindle held to ${machine.name}'s ${statedRpm.toLocaleString('en-US')} rpm (machine record: spindle_speed_rpm)`,
      ...(called?.unread.length ? [`threads whose size could not be read, not tapped: ${called.unread.join(', ')}`] : []),
    ];

    // The spindle speed every tool maker's figure is held to on this machine.
    const spindle = statedRpm == null
      ? { value: 'Top spindle speed', figure: `${ASSUMED_MAX_RPM.toLocaleString('en-US')} rpm`, basis: 'assumption', source: `${machine.name}'s record states no top spindle speed.` }
      : { value: 'Top spindle speed', figure: `${statedRpm.toLocaleString('en-US')} rpm`, basis: 'machine_data', source: `Machine record: ${machine.name} (spindle_speed_rpm)` };

    // Each program is timed before anything is replaced: a failure leaves the part's earlier programs as they were.
    const files = generation.programs.map((program, i) => this.programFile(program, i, GENERATED_PREFIX));
    // Every setup timed in one call (the engine allows the backend a few calls a minute).
    const times = await this.timeMany(files.map((f) => ({ name: f.originalname, bytes: f.buffer })), [{ key: 'own', machine }], kind);
    const timed: { file: Express.Multer.File; result: Record<string, unknown> }[] = [];
    for (const [i, program] of generation.programs.entries()) {
      const file = files[i] as Express.Multer.File;
      const result = times[i]?.own;
      if (!result) throw new ServiceUnavailableException(`The CAD engine did not time ${file.originalname}.`);
      result.generated = {
        version: generation.version, setup: program.name, frame: program.frame, axis: program.axis ?? null, setupIndex: i + 1, setups: generation.programs.length,
        materialGroup: generation.material_group, tools: generation.tools, stockMm: generation.stock_mm, volumesMm3: generation.volumes_mm3,
        // Each cutting figure with what it rests on (a tool maker's table, the machine's data, an assumption, a calculation) and the
        // reference workbook's range beside it; the machine's top spindle speed first. None before cam-gen-23.
        cuttingSources: generation.cutting_sources ? [spindle, ...generation.cutting_sources] : [],
        unreachedPct: generation.unreached_pct, holes: generation.holes, assumptions, warnings: generation.warnings,
        notGenerated: generation.not_generated ?? [],
        estimated: generation.estimated ?? [],
        // What each operation of this program is: the catalog's operation and the model's faces it cuts, in the order it runs them.
        operations: program.operations ?? null,
        fingerprint: camFingerprint(item),
      };
      timed.push({ file, result });
    }
    return this.replaceGenerated({ id, userId, organizationId, token, bomId: item.bomId }, timed, machine, kind);
  }

  /**
   * The wire EDM program of the slots the part's route cuts by wire (cad-engine POST /cam/generate-wire), written with the passes its
   * Wire EDM cost line works out (BomItemCostingService.camWireWorkOf), timed on that line's machine and kept as a program of kind
   * "wire". Every earlier wire program of the part is replaced: a route that no longer cuts by wire keeps none. A slot the engine
   * cannot write a path for (a floor, a taper, a wall of another thickness) is kept with its reason, so its cost line says why it
   * has no recorded path; with no slot written at all, a file of those reasons is kept in the program's place.
   */
  async generateWire(input: { id: string; userId: string; organizationId: string; token: string }): Promise<NcProgramView[]> {
    const { id, userId, organizationId, token } = input;
    const item = await this.bomItems.findOne(id, userId, token);
    const work = await this.fromCosting(input, 'wire EDM work', (costing) => costing.camWireWorkOf(id, userId, token));
    const { data: earlier } = await this.database.getUserClient(token).from('bom_item_nc_programs').select('id, file_name').eq('bom_item_id', id);
    const old = ((earlier ?? []) as { id: string; file_name: string }[]).filter((row) => isWireProgram(row.file_name));
    const modelPath = item.fileStepPath ?? item.file3dPath;
    if (!work || work.slots.length === 0 || !work.machineId || !modelPath) {
      for (const row of old) await this.remove({ id, userId, token }, row.id);
      return [];
    }
    const { data: record } = await this.database.getUserClient(token).from('mhr_records')
      .select('id, machine_name, machine_class, location, max_z_mm, specs').eq('id', work.machineId).maybeSingle();
    const machine = record ? ncWireMachineOf(record) : null;
    if (!machine) throw new UnprocessableEntityException('The route\'s wire EDM has no technology table on its record (HR Rates, wire_edm_tech): a wire program cannot be timed on it.');
    const model = await this.download(modelPath, "the part's 3D model");
    const generation = await this.wireOnEngine(model, modelPath.split('/').pop() ?? 'model.step', work.slots, work.wireMm);
    const notGenerated = generation.not_generated.map((n) => ({ slot: n.slot, label: n.label, reason: n.reason }));
    // With no slot written, the reasons are kept as a file of comments: the part's CAM lists what was not written and why.
    const programs = generation.programs.length > 0
      ? generation.programs
      : notGenerated.length > 0
        ? [{ name: 'not-written', gcode: `%\n(WIRE EDM: NO PATH WRITTEN)\n${notGenerated.map((n) => `(${`${n.label}: ${n.reason}`.toUpperCase().replace(/[()]/g, ' ').slice(0, 200)})`).join('\n')}\nM30\n%\n`, axis: null, operations: [] }]
        : [];
    const files = programs.map((program, i) => this.programFile(program, i, WIRE_PREFIX));
    const times = files.length > 0 ? await this.timeMany(files.map((f) => ({ name: f.originalname, bytes: f.buffer })), [{ key: 'own', machine }], 'wire') : [];
    const timed = programs.map((program, i) => {
      const file = this.programFile(program, i, WIRE_PREFIX);
      // None when the engine answered for fewer programs than it was sent.
      const result = times.at(i)?.own;
      if (!result) throw new ServiceUnavailableException(`The CAD engine did not time ${file.originalname}.`);
      result.generated = {
        version: generation.version, setup: program.name, axis: program.axis ?? null, setupIndex: i + 1, setups: programs.length,
        assumptions: generation.assumptions, warnings: [],
        // What each operation of this program is (a slot, its outline and passes), in the order it runs them, and what was not written.
        wire: { operations: program.operations, notGenerated: i === 0 ? notGenerated : [], machineName: machine.name, wire: work.wire, threadingS: work.threadingS },
        fingerprint: camFingerprint(item),
      };
      return { file, result };
    });
    // Each program is timed before anything is replaced: a failure leaves the part's earlier wire programs as they were.
    for (const row of old) await this.remove({ id, userId, token }, row.id);
    const kept: NcProgramView[] = [];
    for (const { file, result } of timed) kept.push(await this.keep({ id, userId, organizationId, token, bomId: item.bomId }, file, machine, 'wire', result));
    return kept;
  }

  private async wireOnEngine(
    model: Buffer, fileName: string,
    slots: readonly { key: string; label: string; faces: readonly number[]; thicknessMm: number; passes: readonly { name: string; feedMmMin: number }[] }[],
    wireMm: number | null,
  ): Promise<{
    version: string; assumptions: string[];
    programs: { name: string; gcode: string; axis: number[] | null; operations: Record<string, unknown>[] }[];
    not_generated: { slot: string; label: string; reason: string }[];
  }> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const FormData = require('form-data') as new () => { append(name: string, value: unknown, options?: unknown): void; getHeaders(): Record<string, string> };
    const form = new FormData();
    form.append('file', model, { filename: fileName, contentType: 'application/octet-stream' });
    form.append('slots', JSON.stringify(slots.map((s) => ({
      key: s.key, label: s.label, faces: s.faces, thickness_mm: s.thicknessMm, passes: s.passes.map((p) => ({ name: p.name, feed_mm_min: p.feedMmMin })),
    }))));
    if (wireMm != null) form.append('wire_mm', String(wireMm));
    try {
      const response = await cadEngineHttp.post<Awaited<ReturnType<NcProgramService['wireOnEngine']>>>(`${this.cadEngineUrl}/cam/generate-wire`, form, {
        headers: { ...form.getHeaders(), ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }) },
        timeout: ENGINE_TIMEOUT_MS,
        maxContentLength: 50 * 1024 * 1024,
        maxBodyLength: 200 * 1024 * 1024,
      });
      return response.data;
    } catch (e: unknown) {
      const failure = e as { response?: { status?: number; data?: { detail?: unknown } }; message?: string };
      const status = failure.response?.status;
      const detail = typeof failure.response?.data?.detail === 'string' ? failure.response.data.detail : (failure.message ?? 'no answer');
      if (!status || status === 429 || status >= 500) throw new ServiceUnavailableException(`The CAD engine did not answer, so the wire EDM program was not written (${detail}).`);
      throw new UnprocessableEntityException(`The CAD engine could not write the wire EDM program: ${detail}`);
    }
  }

  /**
   * A part with no 3D model: its NC programs planned from what its drawing reading kept (cad-engine POST /cam/generate-from-drawing):
   * the overall form, the holes and the machined features, each setup timed on the part's machine like a generated program. The result
   * says it is an estimate (generated.source "drawing") and every assumption made, the drawing's open questions among them.
   */
  /**
   * The piece the part's quote buys its material as, from the costing (resolved when asked: the costing reads this service's programs, so
   * neither is built on the other). Null when the costing is not reachable here or chooses no box-shaped piece: the engine then plans
   * from the part's box with its usual allowances and says so.
   */
  private async boughtStock(input: { id: string; userId: string; token: string }, kind: NcKind): Promise<{ sizesMm: [number, number, number]; boreMm?: number } | null> {
    return this.fromCosting(input, 'bought stock', (costing) => costing.camStockOf(input.id, input.userId, input.token, kind));
  }

  /** The NC machine of the route an Apply would write for a part with no saved cost (BomItemCostingService.camMachineOf); null when there is none. */
  private async routeMachine(input: { id: string; userId: string; token: string }, wanted?: NcKind): Promise<string | null> {
    return this.fromCosting(input, 'route machine', (costing) => costing.camMachineOf(input.id, input.userId, input.token, wanted));
  }

  /** Asks the costing, resolved when asked (see boughtStock); null when it is not reachable here or cannot answer, with why in the log. */
  private async fromCosting<T>(input: { id: string }, what: string, ask: (costing: BomItemCostingService) => Promise<T | null>): Promise<T | null> {
    if (!this.moduleRef) return null;
    try {
      const { BomItemCostingService } = await import('../bom-item-costing.service');
      return await ask(this.moduleRef.get(BomItemCostingService, { strict: false }));
    } catch (e: unknown) {
      this.logger.warn(`The ${what} of ${input.id} could not be read for its CAM programs: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }

  /** The loosest position tolerance a jig borer is needed for (capability rules jigBoreMaxPosTol), read as the costing reads it. */
  private async jigBoreLimitMm(): Promise<number | null> {
    if (!this.moduleRef) return null;
    const { MachiningLookupService } = await import('../costing/machining/lookup/machining-lookup.service');
    const lookup = this.moduleRef.get(MachiningLookupService, { strict: false });
    return (await lookup.getCapabilityRules()).rules?.jigBorePositionToleranceMm ?? null;
  }

  /** A generated program as a file to keep: the prefix, its setup's number and the setup's name ("model-setup-1-top.nc"). */
  private programFile(program: { name: string; gcode: string }, i: number, prefix: string): Express.Multer.File {
    const buffer = Buffer.from(program.gcode, 'utf8');
    const slug = program.name.toLowerCase().replace(/^setup \d+ - /, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const name = `${prefix}${i + 1}-${slug || 'part'}.nc`;
    return { fieldname: 'file', originalname: name, encoding: '7bit', mimetype: 'text/plain', size: buffer.length, buffer } as Express.Multer.File;
  }

  /** Keeps a new generation's timed programs in place of every earlier generated one (from the model or the drawing); uploaded ones stay. */
  private async replaceGenerated(
    ctx: { id: string; userId: string; organizationId: string; token: string; bomId: string },
    timed: readonly { file: Express.Multer.File; result: Record<string, unknown> }[], machine: NcMachine, kind: 'mill' | 'lathe',
  ): Promise<NcProgramView[]> {
    const { id, userId, token } = ctx;
    const { data: earlier } = await this.database.getUserClient(token).from('bom_item_nc_programs').select('id, file_name').eq('bom_item_id', id);
    for (const row of (earlier ?? []) as { id: string; file_name: string }[]) {
      if (isGeneratedProgram(row.file_name)) await this.remove({ id, userId, token }, row.id);
    }
    const kept: NcProgramView[] = [];
    for (const { file, result } of timed) kept.push(await this.keep(ctx, file, machine, kind, result));
    return kept;
  }

  /**
   * The part's programs of one kind (mill or lathe), each timed on every machine named (mhr_records ids): the machines its routes are priced on (the costing asks,
   * user decision 2026-12-07 "CAM per machine"). A program's time on a machine is kept with it (result.byMachine) and asked of the engine
   * only once, until the program or the machine's record changes. A machine whose record cannot time a program (no rapid traverse) or
   * an engine that does not answer leaves that machine without a time: the costing then uses the programs' own machine and says so.
   */
  async timeOn(bomItemId: string, token: string, machineIds: readonly string[], kind: 'mill' | 'lathe' = 'mill'): Promise<StoredNcProgram[]> {
    const rows = await this.kept(bomItemId, token);
    // The programs of that kind: a mill's programs are timed on mills, a lathe's on lathes (each its own motion model in the engine).
    const ofKind = rows.filter((r) => r.kind === kind && r.result && Number(r.result.total_s) > 0);
    const ids = [...new Set(machineIds)];
    if (ofKind.length === 0 || ids.length === 0) return rows;
    const machines = await this.machinesOf(token, ids);
    // A milled part's planned sides are timed as each machine runs them: in its own setups, one program a setup (cam-setups.ts).
    const sides = kind === 'mill' ? plannedSides(rows) : null;
    if (sides) await this.timeInSetups(bomItemId, sides, machines);
    else await this.timeEach(bomItemId, ofKind, machines, kind);
    return rows;
  }

  private async kept(bomItemId: string, token: string): Promise<KeptRow[]> {
    const { data, error } = await this.database.getUserClient(token).from('bom_item_nc_programs')
      .select('id, file_name, kind, result, machine, created_at, storage_path').eq('bom_item_id', bomItemId);
    if (error) throw new InternalServerErrorException(`The part's NC programs could not be read: ${error.message}`);
    return data as KeptRow[];
  }

  /** The machines of those records that can time a program (a record with no rapid traverse cannot), each with its dynamics and its axes. */
  private async machinesOf(token: string, ids: readonly string[]): Promise<TimedMachine[]> {
    const { data } = await this.database.getUserClient(token).from('mhr_records').select('id, machine_name, machine_class, location, max_z_mm, specs').in('id', [...ids]);
    return ((data ?? []) as MachineRecord[])
      .map((r) => ({ id: r.id, machine: ncMachineOf(r), axes: millAxesOf(r) }))
      .filter((m): m is TimedMachine => m.machine != null);
  }

  /**
   * The angle within which two sides of a part are one, as the costing plans setups with it (the setup rule of the reference data):
   * a machine's setups for the programs and for the cost are then the same ones. 0 where the rule is not on file.
   */
  private async setupToleranceDeg(): Promise<number> {
    if (!this.moduleRef) return 0;
    const { MachiningLookupService } = await import('../costing/machining/lookup/machining-lookup.service');
    const rule = (await this.moduleRef.get(MachiningLookupService, { strict: false }).getSetupAxisRule()).rule;
    return rule ? setupAngleToleranceDeg(rule) : 0;
  }

  /** Each machine with its setups for the part's planned sides, and what its kept times depend on (ncMachineFingerprint). */
  private async inSetups<M extends TimedMachine>(sides: PlannedSides<KeptRow>, machines: readonly M[]): Promise<(M & { setups: number[][]; fingerprint: string })[]> {
    const toleranceDeg = await this.setupToleranceDeg();
    return machines.map((m) => {
      const setups = camSetupGroups(sides.approaches, m.axes, toleranceDeg);
      return { ...m, setups, fingerprint: ncMachineFingerprint(m.machine, setups) };
    });
  }

  /** The planned sides' programs from the file store, in their order; null (and why, in the log) when one cannot be read or they are more than one call takes. */
  private async sideFiles(sides: PlannedSides<KeptRow>): Promise<{ name: string; bytes: Buffer; stated: unknown }[] | null> {
    if (sides.rows.length > NC_SETUP_MAX_SIDES) {
      this.logger.warn(`A part of ${String(sides.rows.length)} planned sides is more than one setup call takes (${String(NC_SETUP_MAX_SIDES)}): its setups are not timed.`);
      return null;
    }
    const files: { name: string; bytes: Buffer; stated: unknown }[] = [];
    let total = 0;
    for (const row of sides.rows) {
      let bytes: Buffer | null = null;
      try {
        bytes = await this.files.download(row.storage_path);
      } catch (err: unknown) {
        this.logger.warn(`NC program ${row.file_name} not read for its setup: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!bytes) return null;
      total += bytes.length;
      files.push({ name: row.file_name, bytes, stated: row.result?.generated?.operations ?? null });
    }
    if (total > NC_TIMES_MAX_BYTES) {
      this.logger.warn(`The planned sides are larger together than one setup call takes (${String(NC_TIMES_MAX_BYTES / (1024 * 1024))} MB): their setups are not timed.`);
      return null;
    }
    return files;
  }

  /**
   * The part's planned sides timed on each machine in that machine's own setups (cad-engine POST /cam/setup-times: one program a
   * setup, its operations by stage then by tool, the table's turns between sides), all machines in one call. Each side keeps its
   * operations' times on the machine, and the setup's first side the setup's program as the engine timed it (cam-setups.ts
   * sideTimings). A machine already timed so, as it is now and with these setups, is not asked again.
   */
  private async timeInSetups(bomItemId: string, sides: PlannedSides<KeptRow>, machines: readonly TimedMachine[]): Promise<void> {
    const on = await this.inSetups(sides, machines);
    const stale = on.filter((m) => sides.rows.some((row) => row.result?.byMachine?.[m.id]?.fingerprint !== m.fingerprint));
    if (stale.length === 0) return;
    const files = await this.sideFiles(sides);
    if (!files) return;
    const counted = sides.rows.map((row) => ({ fileName: row.file_name, operations: row.result?.operations?.length ?? 0 }));
    const timings = new Map<string, MachineTiming[]>();
    try {
      for (let at = 0; at < stale.length; at += NC_TIMES_MAX_MACHINES) {
        const batch = stale.slice(at, at + NC_TIMES_MAX_MACHINES);
        const answer = await this.sidesOnEngine<{ machines: Record<string, EngineSetupTimes | undefined> }>('/cam/setup-times', files, {
          machines: batch.map((m) => ({ key: m.id, limits: m.machine.limits, spindle_limit_rpm: m.machine.spindleLimitRpm, setups: m.setups })),
        }, 'time the setups of');
        for (const m of batch) {
          const timed = answer.machines[m.id];
          const each = timed ? sideTimings(counted, timed, { fingerprint: m.fingerprint, name: m.machine.name }) : null;
          if (each) timings.set(m.id, each);
          else this.logger.warn(`The setups of ${bomItemId} on ${m.machine.name} were not timed: the engine's answer does not hold every operation once.`);
        }
      }
    } catch (err: unknown) {
      this.logger.warn(`The setups of ${bomItemId} were not timed on the route machines: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (timings.size === 0) return;
    for (const [at, row] of sides.rows.entries()) {
      const byMachine: Partial<Record<string, MachineTiming>> = { ...(row.result?.byMachine ?? {}) };
      for (const [id, each] of timings) byMachine[id] = each[at];
      row.result = { ...row.result, byMachine };
      const { error: kept } = await this.writer().from('bom_item_nc_programs').update({ result: row.result }).eq('id', row.id).eq('bom_item_id', bomItemId);
      if (kept) this.logger.warn(`NC program ${row.file_name}: its times in the machines' setups were not kept (${kept.message}).`);
    }
  }

  /** Programs that are run as they are written (a lathe's, the shop's own): each timed by itself on every machine it has no time on as the machine is now. */
  private async timeEach(bomItemId: string, programs: readonly KeptRow[], machines: readonly TimedMachine[], kind: 'mill' | 'lathe'): Promise<void> {
    // The programs without a time on some machine as it is now, and those machines: all timed in one call (the engine allows the backend
    // a few calls a minute), each program read from the file store once.
    const stale = (row: KeptRow) =>
      machines.filter(({ id, machine }) => row.result?.byMachine?.[id]?.fingerprint !== ncMachineFingerprint(machine));
    const todo = programs.filter((row) => stale(row).length > 0);
    if (todo.length === 0) return;
    const on = machines.filter(({ id }) => todo.some((row) => stale(row).some((m) => m.id === id)));
    const read: { row: KeptRow; bytes: Buffer }[] = [];
    for (const row of todo) {
      try {
        const bytes = await this.files.download(row.storage_path);
        if (bytes) read.push({ row, bytes });
      } catch (err: unknown) {
        this.logger.warn(`NC program ${row.file_name} not read for re-timing: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (read.length === 0) return;
    let times: Record<string, Record<string, unknown>>[];
    try {
      times = await this.timeMany(read.map(({ row, bytes }) => ({ name: row.file_name, bytes })), on.map(({ id, machine }) => ({ key: id, machine })), kind);
    } catch (err: unknown) {
      this.logger.warn(`NC programs of ${bomItemId} not timed on the route machines: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    for (const [i, { row }] of read.entries()) {
      const byMachine: Partial<Record<string, MachineTiming>> = { ...(row.result?.byMachine ?? {}) };
      for (const { id, machine } of on) {
        const timed = times[i]?.[id];
        if (!timed) continue;
        const warnings = Array.isArray(timed.warnings) ? (timed.warnings as { code?: string }[]) : [];
        byMachine[id] = {
          fingerprint: ncMachineFingerprint(machine), machineName: machine.name, total_s: Number(timed.total_s) || 0,
          complete: timed.complete !== false, spindleHeld: warnings.some((w) => w.code === 'spindle_limit'),
          operations: (Array.isArray(timed.operations) ? timed.operations as MachineTiming['operations'] : [])
            .map((o) => ({ label: o.label ?? null, tool: o.tool ?? null, total_s: o.total_s ?? null, cutting_s: o.cutting_s ?? null, holes: o.holes ?? null })),
        };
      }
      row.result = { ...row.result, byMachine };
      const { error: kept } = await this.writer().from('bom_item_nc_programs').update({ result: row.result }).eq('id', row.id).eq('bom_item_id', bomItemId);
      if (kept) this.logger.warn(`NC program ${row.file_name}: its times on other machines were not kept (${kept.message}).`);
    }
  }

  /**
   * A milled part's setups on its machine (the machine of its applied route, or `machineId`), in the order they are run: each the
   * one program the machine runs in that clamping, with the engine's time of it. Its planned sides are timed in the machine's setups
   * first when they are not yet (timeInSetups); the figures are the ones its cost lines are worked out from.
   */
  async setups(input: { id: string; userId: string; token: string }, machineId?: string): Promise<NcSetupsView> {
    const found = await this.sidesOnMachine(input, machineId);
    if (!found) return { machine: null, setups: [] };
    const { sides, on, rows } = found;
    await this.timeInSetups(input.id, sides, [on]);
    const machine = { id: on.id, name: on.machine.name, machineClass: on.machine.machineClass };
    const setups = camSetupsOn(rows, on.id, () => on.fingerprint) ?? [];
    return {
      machine,
      setups: setups.map((setup): NcSetupView => {
        const result = setupResultOf(setup);
        const kept = setup.sides as KeptRow[];
        return {
          id: `setup-${String(setup.number)}`, number: setup.number, of: setup.of,
          fileName: `setup-${String(setup.number)}-of-${String(setup.of)}.nc`, kind: 'mill', machine: on.machine, result,
          totalSeconds: Number(result.total_s) || 0,
          createdAt: kept.map((row) => row.created_at ?? '').sort().pop() ?? '',
          sides: kept.map((row) => ({ programId: row.id, fileName: row.file_name, name: workPlaneOf(row) })),
        };
      }),
    };
  }

  /**
   * The toolpaths of the part's setups on its machine, one a setup in the order they are run, for the 3D viewer (cad-engine POST
   * /cam/setup-toolpaths): each setup's program is written from its sides and read in the model's coordinates, so a setup plays on
   * the part as the machine runs it, side after side as the table turns.
   */
  async setupToolpaths(input: { id: string; userId: string; token: string }, machineId?: string): Promise<{ toolpaths: { programId: string; toolpath: Record<string, unknown> }[] }> {
    const found = await this.sidesOnMachine(input, machineId);
    if (!found) return { toolpaths: [] };
    const files = await this.sideFiles(found.sides);
    if (!files) throw new ServiceUnavailableException("The part's planned programs could not be read from file storage. Try again in a moment.");
    const answer = await this.sidesOnEngine<{ toolpaths: Record<string, unknown>[] }>('/cam/setup-toolpaths', files, {
      setups: found.on.setups, machine: found.on.machine.limits,
    }, 'read the toolpaths of the setups of');
    if (answer.toolpaths.length !== found.on.setups.length) throw new ServiceUnavailableException('The CAD engine answered for another number of setups: try again.');
    return { toolpaths: answer.toolpaths.map((toolpath, at) => ({ programId: `setup-${String(at + 1)}`, toolpath })) };
  }

  /** One setup's NC program on the part's machine, written from its sides when it is asked for (cad-engine POST /cam/setup-programs). */
  async setupProgram(input: { id: string; userId: string; token: string }, number: number, machineId?: string): Promise<{ fileName: string; gcode: string }> {
    const found = await this.sidesOnMachine(input, machineId);
    if (!found || number < 1 || number > found.on.setups.length) throw new NotFoundException('The part has no such setup on its machine');
    const files = await this.sideFiles(found.sides);
    if (!files) throw new ServiceUnavailableException("The part's planned programs could not be read from file storage. Try again in a moment.");
    const answer = await this.sidesOnEngine<{ setups: { gcode?: string }[] }>('/cam/setup-programs', files, { setups: found.on.setups }, 'write the setup programs of');
    const gcode = answer.setups[number - 1]?.gcode;
    if (!gcode) throw new ServiceUnavailableException('The CAD engine did not write the setup program: try again.');
    return { fileName: `setup-${String(number)}-of-${String(found.on.setups.length)}.nc`, gcode };
  }

  /**
   * The part's planned sides and the machine they are run on (the one asked for, else its applied route's mill), with that machine's
   * setups for them. Null when its programs are not sides planned from its 3D model, or no mill is named for it: it then has no setups
   * to show, and its programs are listed as they are.
   */
  private async sidesOnMachine(input: { id: string; userId: string; token: string }, machineId?: string): Promise<
    { rows: KeptRow[]; sides: PlannedSides<KeptRow>; on: TimedMachine & { setups: number[][]; fingerprint: string } } | null
  > {
    await this.bomItems.findOne(input.id, input.userId, input.token); // a part of another organization is "not found"
    const rows = await this.kept(input.id, input.token);
    const sides = plannedSides(rows);
    if (!sides) return null;
    let record: MachineRecord;
    try {
      record = await this.machineRecord(input, machineId, 'mill');
    } catch (err: unknown) {
      // No mill on the part's route: nothing to lay setups over. A machine that was asked for and cannot run them is the caller's to hear.
      if (!machineId && err instanceof BadRequestException) return null;
      throw err;
    }
    const machine = ncMachineOf(record);
    if (!machine) return null;
    const [on] = await this.inSetups(sides, [{ id: record.id, machine, axes: millAxesOf(record) }]);
    return on ? { rows, sides, on } : null;
  }

  /** A call of the engine with the part's planned side programs (multipart `programs`, what each states of its operations as `stated`) and `fields` as JSON. */
  private async sidesOnEngine<T>(path: string, files: readonly { name: string; bytes: Buffer; stated: unknown }[], fields: Record<string, unknown>, what: string): Promise<T> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const FormData = require('form-data') as new () => { append(name: string, value: unknown, options?: unknown): void; getHeaders(): Record<string, string> };
    const form = new FormData();
    for (const f of files) form.append('programs', f.bytes, { filename: f.name, contentType: 'text/plain' });
    form.append('stated', JSON.stringify(files.map((f) => f.stated)));
    for (const [name, value] of Object.entries(fields)) form.append(name, JSON.stringify(value));
    try {
      const response = await cadEngineHttp.post<T>(`${this.cadEngineUrl}${path}`, form, {
        headers: { ...form.getHeaders(), ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }) },
        timeout: ENGINE_TIMEOUT_MS,
        maxContentLength: 200 * 1024 * 1024,
        maxBodyLength: NC_TIMES_MAX_BYTES,
      });
      return response.data;
    } catch (e: unknown) {
      const failure = e as { response?: { status?: number; data?: { detail?: unknown } }; message?: string };
      const status = failure.response?.status;
      const detail = typeof failure.response?.data?.detail === 'string' ? failure.response.data.detail : (failure.message ?? 'no answer');
      if (!status || status === 429 || status >= 500) {
        this.logger.warn(`NC setups: the engine did not ${what} the part: ${detail}`);
        throw new ServiceUnavailableException(`The CAD engine is busy and did not ${what} the part: try again in a minute.`);
      }
      this.logger.warn(`NC setups: the engine could not ${what} the part: ${detail}`);
      throw new UnprocessableEntityException(`The CAD engine could not ${what} the part: ${detail}`);
    }
  }

  /**
   * The toolpaths of all the part's generated mill programs, in setup order, for the 3D viewer to play one after another: read in one
   * engine call (cad-engine POST /cam/nc-toolpaths, in calls of what it takes), not one a setup. The engine answers a few calls a
   * minute from the backend in all; a call a setup could be refused there and leave the playback unread. The part's wire EDM
   * programs follow them, read in a call of their own (a wire program is read as its own kind): a cost line cut by wire along two
   * directions has two programs, and plays both.
   */
  async toolpaths(input: { id: string; userId: string; token: string }): Promise<{ toolpaths: { programId: string; toolpath: Record<string, unknown> }[] }> {
    await this.bomItems.findOne(input.id, input.userId, input.token);
    const { data, error } = await this.database.getUserClient(input.token).from('bom_item_nc_programs')
      .select('id, file_name, storage_path, kind, machine, result').eq('bom_item_id', input.id);
    if (error) throw new InternalServerErrorException(`The part's NC programs could not be read: ${error.message}`);
    const bySetup = (a: ToolpathRow, b: ToolpathRow) => (a.result?.generated?.setupIndex ?? 0) - (b.result?.generated?.setupIndex ?? 0);
    const kept = data as ToolpathRow[];
    const mill = kept.filter((r) => r.kind === 'mill' && isGeneratedProgram(r.file_name) && r.result?.generated).sort(bySetup);
    // A file of reasons kept in a wire program's place (no slot written) has no path to read.
    const wire = kept.filter((r) => r.kind === 'wire' && isWireProgram(r.file_name) && Number((r.result as { total_s?: unknown } | null)?.total_s) > 0).sort(bySetup);
    const out: { programId: string; toolpath: Record<string, unknown> }[] = [];
    for (const [kind, rows] of [['mill', mill], ['wire', wire]] as const) {
      const read: { row: ToolpathRow; bytes: Buffer }[] = [];
      for (const row of rows) read.push({ row, bytes: await this.download(row.storage_path, 'the NC program') });
      let batch: typeof read = [];
      let bytes = 0;
      const flush = async () => {
        if (batch.length === 0) return;
        const paths = await this.toolpathBatch(batch.map(({ row, bytes: b }) => ({ name: row.file_name, bytes: b, machine: row.machine })), kind);
        out.push(...batch.map(({ row }, i) => ({ programId: row.id, toolpath: paths[i] })));
        batch = [];
        bytes = 0;
      };
      for (const r of read) {
        if (batch.length >= NC_TIMES_MAX_PROGRAMS || bytes + r.bytes.length > NC_TIMES_MAX_BYTES) await flush();
        batch.push(r);
        bytes += r.bytes.length;
      }
      await flush();
    }
    return { toolpaths: out };
  }

  private async toolpathBatch(programs: readonly { name: string; bytes: Buffer; machine: NcMachine }[], kind: ProgramKind = 'mill'): Promise<Record<string, unknown>[]> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const FormData = require('form-data') as new () => { append(name: string, value: unknown, options?: unknown): void; getHeaders(): Record<string, string> };
    const form = new FormData();
    for (const p of programs) form.append('programs', p.bytes, { filename: p.name, contentType: 'text/plain' });
    form.append('machines', JSON.stringify(programs.map((p) => p.machine.limits)));
    form.append('kind', kind);
    try {
      const response = await cadEngineHttp.post<{ toolpaths: Record<string, unknown>[] }>(`${this.cadEngineUrl}/cam/nc-toolpaths`, form, {
        headers: { ...form.getHeaders(), ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }) },
        timeout: ENGINE_TIMEOUT_MS,
        maxContentLength: 200 * 1024 * 1024,
        maxBodyLength: 4 * NC_PROGRAM_MAX_BYTES,
      });
      if (response.data.toolpaths.length !== programs.length) throw new Error('the engine answered for another number of programs');
      return response.data.toolpaths;
    } catch (e: unknown) {
      const failure = e as { response?: { status?: number; data?: { detail?: unknown } }; message?: string };
      const status = failure.response?.status;
      const detail = typeof failure.response?.data?.detail === 'string' ? failure.response.data.detail : (failure.message ?? 'no answer');
      if (!status || status === 429 || status >= 500) {
        this.logger.warn(`NC programs: the engine did not read their toolpaths: ${detail}`);
        throw new ServiceUnavailableException('The CAD engine is busy and did not read the toolpaths: try again in a minute.');
      }
      this.logger.warn(`NC programs: the engine could not read their toolpaths: ${detail}`);
      throw new UnprocessableEntityException("The CAD engine could not read the setups' toolpaths.");
    }
  }

  /**
   * Several programs, each timed on several machines, in one engine call (cad-engine POST /cam/nc-times): for each program in the order
   * given, its time on each machine by key, as /cam/nc-time answers for one.
   */
  private async timeMany(
    programs: readonly { name: string; bytes: Buffer }[], machines: readonly { key: string; machine: NcMachine }[], kind: ProgramKind,
  ): Promise<Record<string, Record<string, unknown>>[]> {
    // In calls of what the engine takes, in order (2026-12-11: a part of 35 setups and tilts was refused as "1 to 24 NC programs", and
    // its Apply kept the programs it had).
    const batches: { name: string; bytes: Buffer }[][] = [];
    let bytes = 0;
    for (const p of programs) {
      const last = batches[batches.length - 1];
      if (!last || last.length >= NC_TIMES_MAX_PROGRAMS || bytes + p.bytes.length > NC_TIMES_MAX_BYTES) {
        batches.push([p]);
        bytes = p.bytes.length;
      } else {
        last.push(p);
        bytes += p.bytes.length;
      }
    }
    const times: Record<string, Record<string, unknown>>[] = [];
    for (const batch of batches) times.push(...await this.timeBatch(batch, machines, kind));
    return times;
  }

  private async timeBatch(
    programs: readonly { name: string; bytes: Buffer }[], machines: readonly { key: string; machine: NcMachine }[], kind: ProgramKind,
  ): Promise<Record<string, Record<string, unknown>>[]> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const FormData = require('form-data') as new () => { append(name: string, value: unknown, options?: unknown): void; getHeaders(): Record<string, string> };
    const form = new FormData();
    for (const p of programs) form.append('programs', p.bytes, { filename: p.name, contentType: 'text/plain' });
    form.append('machines', JSON.stringify(machines.map(({ key, machine }) => ({ key, limits: machine.limits, spindle_limit_rpm: machine.spindleLimitRpm }))));
    form.append('kind', kind);
    try {
      const response = await cadEngineHttp.post<{ programs: { name: string; times: Record<string, Record<string, unknown>> }[] }>(`${this.cadEngineUrl}/cam/nc-times`, form, {
        headers: { ...form.getHeaders(), ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }) },
        timeout: ENGINE_TIMEOUT_MS,
        maxContentLength: 50 * 1024 * 1024,
        maxBodyLength: 4 * NC_PROGRAM_MAX_BYTES,
      });
      return response.data.programs.map((p) => p.times);
    } catch (e: unknown) {
      const failure = e as { response?: { status?: number; data?: { detail?: unknown } }; message?: string };
      const status = failure.response?.status;
      const detail = typeof failure.response?.data?.detail === 'string' ? failure.response.data.detail : (failure.message ?? 'no answer');
      if (!status || status === 429 || status >= 500) {
        this.logger.warn(`NC programs: the engine did not time them: ${detail}`);
        throw new ServiceUnavailableException(`The CAD engine did not answer, so it did not time the NC programs (${detail}).`);
      }
      throw new UnprocessableEntityException(`The CAD engine could not time the NC programs: ${detail}`);
    }
  }

  private machineOf(record: { machine_name: string | null; machine_class: string | null; location: string | null; specs: Record<string, unknown> | null }): NcMachine {
    const machine = ncMachineOf(record);
    if (!machine) throw new UnprocessableEntityException(`${record.machine_name ?? 'The machine'} has no rapid traverse rate on its record (HR Rates): an NC program cannot be timed on it.`);
    return machine;
  }

  private async keep(
    ctx: { id: string; userId: string; organizationId: string; token: string; bomId: string },
    file: Express.Multer.File, machine: NcMachine, kind: ProgramKind, result: Record<string, unknown>,
  ): Promise<NcProgramView> {
    const { id, userId, organizationId, token } = ctx;
    const projectId = await this.bomItems.getProjectIdForBOM(ctx.bomId, token);
    const stored = await this.files.uploadFile(
      { fieldname: file.fieldname, originalname: file.originalname, encoding: '', mimetype: file.mimetype, size: file.size, buffer: file.buffer },
      'nc', userId, projectId, id,
    );
    const row = {
      bom_item_id: id, organization_id: organizationId, file_name: file.originalname, storage_path: stored.storagePath, kind, machine, result,
      total_s: Number(result.total_s) || 0, created_by: userId,
    };
    const { data, error } = await this.writer().from('bom_item_nc_programs').insert(row).select(COLUMNS).single();
    if (error) {
      await this.files.deleteFile(stored.storagePath).catch(() => undefined);
      throw new InternalServerErrorException(`The NC program could not be kept with the part: ${error.message}`);
    }
    return view(data);
  }

  async remove(input: { id: string; userId: string; token: string }, programId: string): Promise<void> {
    await this.bomItems.findOne(input.id, input.userId, input.token);
    const { data } = await this.database.getUserClient(input.token).from('bom_item_nc_programs').select('id, storage_path')
      .eq('id', programId).eq('bom_item_id', input.id).maybeSingle();
    if (!data) throw new NotFoundException('NC program not found');
    const { error } = await this.writer().from('bom_item_nc_programs').delete().eq('id', programId).eq('bom_item_id', input.id);
    if (error) throw new InternalServerErrorException(`The NC program could not be removed: ${error.message}`);
    await this.files.deleteFile((data as { storage_path: string }).storage_path).catch((err: unknown) => {
      this.logger.warn(`a removed NC program's file was not deleted from storage: ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  /**
   * A kept program's toolpath for the 3D viewer (cad-engine POST /cam/nc-toolpath): runs of rapid or cutting motion, each point with the
   * machine time the tool reaches it, timed on the machine the program was kept with.
   */
  async toolpath(input: { userId: string; token: string }, programId: string): Promise<Record<string, unknown>> {
    // Read as the user: a program of another organization is "not found"; its part is checked as the user's too.
    const { data } = await this.database.getUserClient(input.token).from('bom_item_nc_programs').select('bom_item_id, file_name, storage_path, kind, machine')
      .eq('id', programId).maybeSingle();
    if (!data) throw new NotFoundException('NC program not found');
    const row: { bom_item_id: string; file_name: string; storage_path: string; kind: 'mill' | 'lathe'; machine: NcMachine } = data;
    await this.bomItems.findOne(row.bom_item_id, input.userId, input.token);
    const bytes = await this.download(row.storage_path, 'the NC program');
    return this.engine('/cam/nc-toolpath', bytes, row.file_name, row.machine, row.kind, 'read the toolpath of');
  }

  private async download(path: string, what: string): Promise<Buffer> {
    let bytes: Buffer | null;
    try {
      bytes = await this.files.download(path);
    } catch (err: unknown) {
      this.logger.error(`could not read ${path}: ${err instanceof Error ? err.message : String(err)}`);
      throw new ServiceUnavailableException(`The file storage could not be reached to read ${what}. Try again in a moment.`);
    }
    if (bytes === null) throw new NotFoundException(`${what[0].toUpperCase()}${what.slice(1)} is not in file storage any more: upload it again.`);
    return bytes;
  }

  private async generateOnEngine(
    model: Buffer, fileName: string, group: string, maxRpm: number, maxFeed: number, kind: 'mill' | 'lathe',
    threads: CamThread[] | null = null, spindleKw: number | null = null, stock: { sizesMm: readonly number[]; boreMm?: number } | null = null,
    precision: CamPrecision | null = null, routeWork: CamRouteWork | null = null,
    reference: ReferenceCutting | null = null, materialAssumed = false,
  ): Promise<EngineGeneration> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const FormData = require('form-data') as new () => { append(name: string, value: unknown, options?: unknown): void; getHeaders(): Record<string, string> };
    const form = new FormData();
    form.append('file', model, { filename: fileName, contentType: 'application/octet-stream' });
    form.append('material', group);
    form.append('max_rpm', String(Math.min(100_000, Math.max(100, maxRpm))));
    form.append('max_feed_mm_min', String(Math.min(200_000, Math.max(100, maxFeed))));
    form.append('kind', kind);
    // No threads field: neither a drawing nor the model says of any thread, and the engine says tapping was not generated. An empty list: none.
    if (threads) form.append('threads', JSON.stringify(threads.slice(0, 200)));
    if (spindleKw != null) form.append('spindle_kw', String(spindleKw));
    if (stock) form.append('stock_mm', JSON.stringify(stock.sizesMm));
    if (stock?.boreMm != null) form.append('stock_bore_mm', String(stock.boreMm));
    // No precision field: the drawing gave no finish or tolerance, and the engine says it finished to its defaults.
    if (precision) form.append('precision', JSON.stringify(precision));
    if (reference) form.append('reference', JSON.stringify(reference));
    if (materialAssumed) form.append('material_assumed', 'true');
    if (routeWork?.madeElsewhere.length) form.append('made_elsewhere', JSON.stringify(routeWork.madeElsewhere.slice(0, 2000)));
    if (kind === 'lathe' && routeWork?.turned.length) form.append('turned', JSON.stringify(routeWork.turned.slice(0, 200)));
    try {
      const response = await cadEngineHttp.post<EngineGeneration>(`${this.cadEngineUrl}/cam/generate`, form, {
        headers: { ...form.getHeaders(), ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }) },
        timeout: GENERATE_TIMEOUT_MS,
        maxContentLength: 200 * 1024 * 1024,
      });
      return response.data;
    } catch (e: unknown) {
      const failure = e as { response?: { status?: number; data?: { detail?: unknown } }; message?: string };
      const detail = typeof failure.response?.data?.detail === 'string' ? failure.response.data.detail : (failure.message ?? 'no answer');
      if (engineMayAnswerLater(e)) {
        this.logger.warn(`NC program generation: the engine did not answer: ${detail}`);
        throw new ServiceUnavailableException(`The CAD engine did not answer, so no toolpaths were generated (${detail}).`);
      }
      throw new UnprocessableEntityException(`Toolpaths could not be generated from this model: ${detail}`);
    }
  }

  /**
   * The machine a program is timed on: the one chosen, else of the part's applied route, among the machines that run an NC program (a
   * CNC mill or lathe, ncKindsOf; `wanted`: one that runs that kind), the route's own machine, else the one that runs longest. A route
   * of two machines is planned on the machine it is named by: a lathe with a mill after it on its lathe, whose planner writes the mill's
   * work as its own programs (cam/turning.py live_tool_work); planned on the mill, whose line can run longer, the part would be milled
   * whole. A machine that runs no NC program (a saw, a grinder, a wire EDM, a bench) is refused: a program cannot run on it.
   */
  private async machineRecord(input: { id: string; userId: string; token: string }, machineId?: string, wanted?: NcKind): Promise<MachineRecord> {
    const { id, token } = input;
    const db = this.database.getUserClient(token);
    const what = wanted === 'lathe' ? 'CNC lathe' : wanted === 'mill' ? 'CNC mill' : 'CNC mill or lathe';
    let mhrId = machineId ?? null;
    if (!mhrId) {
      const { data } = await db.from('process_cost_records').select('mhr_id, machine_name, machine_class, cycle_time, notes')
        .eq('bom_item_id', id).eq('is_active', true).not('mhr_id', 'is', null).order('cycle_time', { ascending: false });
      const lines = ((data ?? []) as { mhr_id: string; machine_class: string | null; notes: string | null }[]).filter((l) => ncKindOf(l.machine_class, wanted) != null);
      mhrId = ownMachineLine(lines)?.mhr_id ?? null;
    }
    // No cost of the part is saved yet: the machine of the route an Apply would write, so its first cost has its cutting time.
    mhrId ??= await this.routeMachine(input, wanted);
    if (!mhrId) throw new BadRequestException(`Choose the machine to time the program on: this part's applied route has no ${what}.`);
    const { data, error } = await db.from('mhr_records').select('id, machine_name, machine_class, location, max_z_mm, specs').eq('id', mhrId).maybeSingle();
    if (error) throw new InternalServerErrorException(`The machine could not be read: ${error.message}`);
    if (!data) throw new NotFoundException('Machine not found');
    const row = data as MachineRecord;
    if (ncKindOf(row.machine_class, wanted) == null) {
      throw new BadRequestException(`${row.machine_name ?? 'The machine'} (${(row.machine_class ?? 'no class').replace(/_/g, ' ')}) does not run ${wanted === 'lathe' ? 'a turning' : wanted === 'mill' ? 'a milling' : 'an NC'} program: choose a ${what}.`);
    }
    return row;
  }

  private time(file: Express.Multer.File, machine: NcMachine, kind: 'mill' | 'lathe'): Promise<Record<string, unknown>> {
    return this.engine('/cam/nc-time', file.buffer, file.originalname, machine, kind, 'time');
  }

  private async engine(path: string, program: Buffer, fileName: string, machine: NcMachine, kind: ProgramKind, what: string): Promise<Record<string, unknown>> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const FormData = require('form-data') as new () => { append(name: string, value: unknown, options?: unknown): void; getHeaders(): Record<string, string> };
    const form = new FormData();
    form.append('program', program, { filename: fileName, contentType: 'text/plain' });
    form.append('machine', JSON.stringify(machine.limits));
    form.append('kind', kind);
    // The machine's top spindle speed: a program written for a faster spindle is timed at it (the timing only; the toolpath ignores it).
    if (path === '/cam/nc-time' && machine.spindleLimitRpm != null) form.append('spindle_limit_rpm', String(machine.spindleLimitRpm));
    try {
      const response = await cadEngineHttp.post<Record<string, unknown>>(`${this.cadEngineUrl}${path}`, form, {
        headers: { ...form.getHeaders(), ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }) },
        timeout: ENGINE_TIMEOUT_MS,
        maxContentLength: 50 * 1024 * 1024,
      });
      return response.data;
    } catch (e: unknown) {
      const failure = e as { response?: { status?: number; data?: { detail?: unknown } }; message?: string };
      const status = failure.response?.status;
      const detail = typeof failure.response?.data?.detail === 'string' ? failure.response.data.detail : (failure.message ?? 'no answer');
      if (!status || status === 429 || status >= 500) {
        this.logger.warn(`NC program: the engine did not ${what} it: ${detail}`);
        throw new ServiceUnavailableException(`The CAD engine did not answer, so it did not ${what} the NC program (${detail}).`);
      }
      throw new UnprocessableEntityException(`The CAD engine could not ${what} the NC program: ${detail}`);
    }
  }

  private writer() {
    return this.database.getPrivilegedClient('nc programs: keep a part\'s NC program and its time after an RLS check of the BOM item');
  }
}
