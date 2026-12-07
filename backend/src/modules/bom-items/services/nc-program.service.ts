import { BadRequestException, Injectable, InternalServerErrorException, Logger, NotFoundException, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';

import { FileStorageService } from './file-storage.service';
import { DatabaseService } from '../../../common/database/database.service';
import { DEFAULT_CAD_ENGINE_URL } from '../../../common/engine-urls';
import { cadEngineHttp } from '../../../common/resilience/engine-http';
import { BOMItemsService } from '../bom-items.service';
import { camThreadsOf, type CamThread } from '../costing/cam/cam-threads';
import { cuttingGroupOf, maxSpindleRpm, spindlePowerKw } from '../costing/cam/cutting-group';
import { NC_PROGRAM_EXTENSIONS, ncKindOf, ncMachineOf, type NcMachine } from '../costing/cam/nc-machine';

/** A long 3D finishing program is tens of megabytes of text: reading and timing it takes the engine a minute at most. */
const ENGINE_TIMEOUT_MS = 180_000;
/** The engine's own limit (cad-engine main.py NC_PROGRAM_MAX_BYTES). */
export const NC_PROGRAM_MAX_BYTES = 50 * 1024 * 1024;

/** Reading the model and planning every setup: a large part is a few minutes of the engine's time. */
const GENERATE_TIMEOUT_MS = 300_000;
/** The file names of programs generated from the 3D model: a new generation replaces them, an uploaded program is never touched. */
export const GENERATED_PREFIX = 'model-setup-';
/** The spindle speed generated programs are held to when the machine record states none. */
const ASSUMED_MAX_RPM = 12_000;

/** What the engine says of a generation (cad-engine cam/generate.py), kept with each generated program's result as `generated`. */
interface EngineGeneration {
  version: string;
  material_group: string;
  tools: unknown[];
  programs: { name: string; frame: string; gcode: string }[];
  stock_mm: number[];
  volumes_mm3: Record<string, number>;
  unreached_pct: number;
  holes: Record<string, number>;
  assumptions: string[];
  warnings: string[];
}

/** The machining lines whose machine an NC program runs on; not a bench, a deburr station or an inspection. */
const NOT_A_CUTTING_MACHINE = /deburr|inspection|bench|xrf|composition|anodi|coat|plat|heat|wash|pack/i;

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

const COLUMNS = 'id, file_name, kind, machine, result, total_s, created_at';
const view = (r: NcProgramRow): NcProgramView => ({
  id: r.id, fileName: r.file_name, kind: r.kind, machine: r.machine, result: r.result, totalSeconds: Number(r.total_s), createdAt: r.created_at,
});

const setting = (value: string | undefined, fallback: string): string => (value === undefined || value === '' ? fallback : value);

/**
 * A part's NC programs, each timed on a machine (migration 1217): the CAM way of finding its cycle time, beside the costing calculators.
 * The program is kept in the file store; the CAD engine reads and times it (POST /cam/nc-time) on the machine the part's applied route
 * machines it on, or one the person names; the answer is kept with the part. This service decides nothing about cost.
 */
@Injectable()
export class NcProgramService {
  private readonly logger = new Logger(NcProgramService.name);
  private readonly cadEngineUrl = setting(process.env.CAD_ENGINE_URL, DEFAULT_CAD_ENGINE_URL);
  private readonly cadEngineApiKey = setting(process.env.CAD_ENGINE_API_KEY, '');

  constructor(
    private readonly bomItems: BOMItemsService,
    private readonly files: FileStorageService,
    private readonly database: DatabaseService,
  ) {}

  async list(id: string, userId: string, token: string): Promise<NcProgramView[]> {
    await this.bomItems.findOne(id, userId, token); // a part of another organization is "not found"
    const { data, error } = await this.database.getUserClient(token).from('bom_item_nc_programs').select(COLUMNS)
      .eq('bom_item_id', id).order('created_at', { ascending: false });
    if (error) throw new InternalServerErrorException(`The part's NC programs could not be read: ${error.message}`);
    return (data as NcProgramRow[]).map(view);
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

    const record = await this.machineRecord(id, token, machineId);
    const machine = this.machineOf(record);
    const kind = ncKindOf(machine.machineClass);
    const result = await this.time(file, machine, kind);
    return this.keep({ id, userId, organizationId, token, bomId: item.bomId }, file, machine, kind, result);
  }

  /**
   * NC programs generated from the part's 3D model (cad-engine POST /cam/generate): one per setup, each timed on the part's machine (or
   * `machineId`) and kept like an uploaded program, with what the generation assumed and did not do in its result (`generated`). A new
   * generation replaces the part's earlier generated programs; uploaded ones are kept. On a milling machine the part is milled in setups
   * (cam/generate.py); on a lathe it is turned in two ops about its axis (cam/turning.py).
   */
  async generate(input: { id: string; userId: string; organizationId: string; token: string }, machineId?: string): Promise<NcProgramView[]> {
    const { id, userId, organizationId, token } = input;
    const item = await this.bomItems.findOne(id, userId, token);
    const modelPath = item.fileStepPath ?? item.file3dPath;
    if (!modelPath) throw new BadRequestException('This part has no 3D model. Upload a STEP file first.');

    const record = await this.machineRecord(id, token, machineId);
    const machine = this.machineOf(record);
    const kind = ncKindOf(machine.machineClass);
    const group = cuttingGroupOf(item.materialGrade, item.material);
    const statedRpm = maxSpindleRpm(record.specs);
    // Milling taps the drawing's threads (a model carries none) and holds roughing to the spindle's power; the lathe programs take neither.
    const called = kind === 'mill' ? camThreadsOf(item.drawingIntelligence) : null;
    const kw = kind === 'mill' ? spindlePowerKw(record.specs) : null;
    const model = await this.download(modelPath, "the part's 3D model");
    const generation = await this.generateOnEngine(model, modelPath.split('/').pop() ?? 'model.step', group, statedRpm ?? ASSUMED_MAX_RPM,
      machine.limits.max_feed_mm_min, kind, called?.threads ?? null, kw);
    const assumptions = [
      ...generation.assumptions,
      statedRpm == null
        ? `${machine.name}'s record states no top spindle speed: ${ASSUMED_MAX_RPM.toLocaleString('en-US')} rpm assumed`
        : `spindle held to ${machine.name}'s ${statedRpm.toLocaleString('en-US')} rpm (machine record: spindle_speed_rpm)`,
      ...(called?.unread.length ? [`threads on the drawing whose size could not be read, not tapped: ${called.unread.join(', ')}`] : []),
    ];

    // Each program is timed before anything is replaced: a failure leaves the part's earlier programs as they were.
    const timed: { file: Express.Multer.File; result: Record<string, unknown> }[] = [];
    for (const [i, program] of generation.programs.entries()) {
      const buffer = Buffer.from(program.gcode, 'utf8');
      const slug = program.name.toLowerCase().replace(/^setup \d+ - /, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const name = `${GENERATED_PREFIX}${i + 1}-${slug || 'part'}.nc`;
      const file = { fieldname: 'file', originalname: name, encoding: '7bit', mimetype: 'text/plain', size: buffer.length, buffer } as Express.Multer.File;
      const result = await this.time(file, machine, kind);
      result.generated = {
        version: generation.version, setup: program.name, frame: program.frame, setupIndex: i + 1, setups: generation.programs.length,
        materialGroup: generation.material_group, tools: generation.tools, stockMm: generation.stock_mm, volumesMm3: generation.volumes_mm3,
        unreachedPct: generation.unreached_pct, holes: generation.holes, assumptions, warnings: generation.warnings,
      };
      timed.push({ file, result });
    }
    const { data: earlier } = await this.database.getUserClient(token).from('bom_item_nc_programs').select('id')
      .eq('bom_item_id', id).like('file_name', `${GENERATED_PREFIX}%`);
    for (const row of (earlier ?? []) as { id: string }[]) await this.remove({ id, userId, token }, row.id);
    const kept: NcProgramView[] = [];
    for (const { file, result } of timed) {
      kept.push(await this.keep({ id, userId, organizationId, token, bomId: item.bomId }, file, machine, kind, result));
    }
    return kept;
  }

  private machineOf(record: { machine_name: string | null; machine_class: string | null; location: string | null; specs: Record<string, unknown> | null }): NcMachine {
    const machine = ncMachineOf(record);
    if (!machine) throw new UnprocessableEntityException(`${record.machine_name ?? 'The machine'} has no rapid traverse rate on its record (HR Rates): an NC program cannot be timed on it.`);
    return machine;
  }

  private async keep(
    ctx: { id: string; userId: string; organizationId: string; token: string; bomId: string },
    file: Express.Multer.File, machine: NcMachine, kind: 'mill' | 'lathe', result: Record<string, unknown>,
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
    threads: CamThread[] | null = null, spindleKw: number | null = null,
  ): Promise<EngineGeneration> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const FormData = require('form-data') as new () => { append(name: string, value: unknown, options?: unknown): void; getHeaders(): Record<string, string> };
    const form = new FormData();
    form.append('file', model, { filename: fileName, contentType: 'application/octet-stream' });
    form.append('material', group);
    form.append('max_rpm', String(Math.min(100_000, Math.max(100, maxRpm))));
    form.append('max_feed_mm_min', String(Math.min(200_000, Math.max(100, maxFeed))));
    form.append('kind', kind);
    // No threads field: no drawing was read, and the engine says tapping was not generated. An empty list: the drawing calls for none.
    if (threads) form.append('threads', JSON.stringify(threads.slice(0, 200)));
    if (spindleKw != null) form.append('spindle_kw', String(spindleKw));
    try {
      const response = await cadEngineHttp.post<EngineGeneration>(`${this.cadEngineUrl}/cam/generate`, form, {
        headers: { ...form.getHeaders(), ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }) },
        timeout: GENERATE_TIMEOUT_MS,
        maxContentLength: 200 * 1024 * 1024,
      });
      return response.data;
    } catch (e: unknown) {
      const failure = e as { response?: { status?: number; data?: { detail?: unknown } }; message?: string };
      const status = failure.response?.status;
      const detail = typeof failure.response?.data?.detail === 'string' ? failure.response.data.detail : (failure.message ?? 'no answer');
      if (!status || status === 429 || status >= 500) {
        this.logger.warn(`NC program generation: the engine did not answer: ${detail}`);
        throw new ServiceUnavailableException(`The CAD engine did not answer, so no toolpaths were generated (${detail}).`);
      }
      throw new UnprocessableEntityException(`Toolpaths could not be generated from this model: ${detail}`);
    }
  }

  /** The machine record to time on: the one named, else the applied route's longest-running cutting machine. */
  private async machineRecord(id: string, token: string, machineId?: string): Promise<{ machine_name: string | null; machine_class: string | null; location: string | null; specs: Record<string, unknown> | null }> {
    const db = this.database.getUserClient(token);
    let mhrId = machineId ?? null;
    if (!mhrId) {
      const { data } = await db.from('process_cost_records').select('mhr_id, machine_name, cycle_time')
        .eq('bom_item_id', id).eq('is_active', true).not('mhr_id', 'is', null).order('cycle_time', { ascending: false });
      const line = ((data ?? []) as { mhr_id: string; machine_name: string | null }[]).find((l) => !NOT_A_CUTTING_MACHINE.test(l.machine_name ?? ''));
      mhrId = line?.mhr_id ?? null;
    }
    if (!mhrId) throw new BadRequestException('Choose the machine to time the program on: this part has no applied route with a cutting machine.');
    const { data, error } = await db.from('mhr_records').select('machine_name, machine_class, location, specs').eq('id', mhrId).maybeSingle();
    if (error) throw new InternalServerErrorException(`The machine could not be read: ${error.message}`);
    if (!data) throw new NotFoundException('Machine not found');
    return data;
  }

  private time(file: Express.Multer.File, machine: NcMachine, kind: 'mill' | 'lathe'): Promise<Record<string, unknown>> {
    return this.engine('/cam/nc-time', file.buffer, file.originalname, machine, kind, 'time');
  }

  private async engine(path: string, program: Buffer, fileName: string, machine: NcMachine, kind: 'mill' | 'lathe', what: string): Promise<Record<string, unknown>> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const FormData = require('form-data') as new () => { append(name: string, value: unknown, options?: unknown): void; getHeaders(): Record<string, string> };
    const form = new FormData();
    form.append('program', program, { filename: fileName, contentType: 'text/plain' });
    form.append('machine', JSON.stringify(machine.limits));
    form.append('kind', kind);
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
