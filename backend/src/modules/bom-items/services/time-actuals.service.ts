import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';

import { DatabaseService } from '../../../common/database/database.service';
import { readAllRows } from '../../../common/database/read-all-rows';
import {
  accuracyOf,
  accuracyStudy,
  appliedLineOf,
  deviationPct,
  type AppliedLine,
  type TimeAccuracy,
  type TimeAccuracyStudy,
  type TimeMeasurement,
  type TimeSource,
} from '../costing/shared/actuals/time-accuracy';

import type { StoredNcProgram } from '../costing/cam/cam-time';
import type { RecordTimeActualDto } from '../dto/time-actuals.dto';

export interface MeasuredTime {
  id: string;
  operation: string;
  machineClass: string | null;
  machineName: string | null;
  estimatedSec: number;
  actualSec: number;
  deviationPct: number;
  source: TimeSource;
  partsMeasured: number | null;
  measuredOn: string;
  shopMachine: string | null;
  note: string | null;
  location: string | null;
  batchSize: number | null;
  createdAt: string;
}

export interface LineTimes {
  operation: string;
  machineClass: string | null;
  machineName: string | null;
  estimatedSec: number;
  measured: MeasuredTime | null;
  deviationPct: number | null;
  measurements: number;
}

export interface ItemTimeActuals {
  lines: LineTimes[];
  measurements: MeasuredTime[];
  accuracy: TimeAccuracy | null;
}

export interface TimeAccuracyReport extends TimeAccuracyStudy {
  parts: number;
}

interface ActualRow {
  id: string;
  bom_item_id: string;
  operation: string;
  machine_class: string | null;
  machine_name: string | null;
  location: string | null;
  batch_size: number | string | null;
  estimated_cycle_sec: number | string;
  actual_cycle_sec: number | string;
  source: TimeSource;
  parts_measured: number | null;
  measured_on: string;
  shop_machine: string | null;
  note: string | null;
  created_at: string;
}
const ACTUAL_COLUMNS =
  'id, bom_item_id, operation, machine_class, machine_name, location, batch_size, estimated_cycle_sec, actual_cycle_sec, source, parts_measured, measured_on, shop_machine, note, created_at';

const round1 = (value: number) => Math.round(value * 10) / 10;
const filled = (text: string | undefined): string | null => {
  const trimmed = (text ?? '').trim();
  return trimmed === '' ? null : trimmed;
};
interface AppliedRow {
  operation: string | null;
  machine_class: string | null;
  machine_name: string | null;
  cycle_time: number | string | null;
  location: string | null;
  batch_size: number | string | null;
}
const lineKey = (operation: string, machineClass: string | null) =>
  `${operation.trim().toLowerCase()}|${machineClass ?? ''}`;

function measuredOf(row: ActualRow): MeasuredTime {
  const estimatedSec = Number(row.estimated_cycle_sec),
    actualSec = Number(row.actual_cycle_sec);
  return {
    id: row.id,
    operation: row.operation,
    machineClass: row.machine_class,
    machineName: row.machine_name,
    estimatedSec,
    actualSec,
    deviationPct: round1(deviationPct(estimatedSec, actualSec)),
    source: row.source,
    partsMeasured: row.parts_measured,
    measuredOn: row.measured_on,
    shopMachine: row.shop_machine,
    note: row.note,
    location: row.location,
    batchSize: row.batch_size === null ? null : Number(row.batch_size),
    createdAt: row.created_at,
  };
}
const asMeasurement = (m: MeasuredTime): TimeMeasurement => ({
  operation: m.operation,
  machineClass: m.machineClass,
  estimatedSec: m.estimatedSec,
  actualSec: m.actualSec,
});

@Injectable()
export class TimeActualsService {
  constructor(private readonly database: DatabaseService) {}

  async camPrograms(id: string, accessToken: string): Promise<StoredNcProgram[]> {
    const { data, error } = await this.database
      .getUserClient(accessToken)
      .from('bom_item_nc_programs')
      .select('file_name, kind, result, machine, created_at')
      .eq('bom_item_id', id);
    if (error)
      throw new InternalServerErrorException(
        `The part's NC programs could not be read: ${error.message}`,
      );
    return (data as StoredNcProgram[] | null) ?? [];
  }

  async forItem(id: string, accessToken: string): Promise<ItemTimeActuals> {
    await this.itemOrganization(id, accessToken);
    const [lines, measurements] = await Promise.all([
      this.appliedLines(id, accessToken),
      this.measurements(id, accessToken),
    ]);
    const merged = new Map<string, AppliedLine>();
    for (const line of lines) {
      const key = lineKey(line.operation, line.machineClass);
      const before = merged.get(key);
      merged.set(
        key,
        before ? { ...before, cycleSec: before.cycleSec + line.cycleSec } : line,
      );
    }
    return {
      lines: [...merged.values()].map((line) => {
        const of = measurements.filter(
          (m) =>
            lineKey(m.operation, m.machineClass) ===
            lineKey(line.operation, line.machineClass),
        );
        const latest = of.at(0) ?? null;
        return {
          operation: line.operation,
          machineClass: line.machineClass,
          machineName: line.machineName,
          estimatedSec: line.cycleSec,
          measured: latest,
          deviationPct: latest
            ? round1(deviationPct(line.cycleSec, latest.actualSec))
            : null,
          measurements: of.length,
        };
      }),
      measurements,
      accuracy: accuracyOf(measurements.map(asMeasurement)),
    };
  }

  async record(
    id: string,
    dto: RecordTimeActualDto,
    userId: string,
    accessToken: string,
  ): Promise<ItemTimeActuals> {
    const organizationId = await this.itemOrganization(id, accessToken);
    const measuredOn = dto.measuredOn.slice(0, 10);
    if (new Date(`${measuredOn}T00:00:00Z`).getTime() > Date.now() + 86_400_000) {
      throw new BadRequestException({
        code: 'measured_in_the_future',
        message: 'The day the time was measured cannot be in the future.',
      });
    }
    const lines = await this.appliedLines(id, accessToken);
    const line = appliedLineOf(lines, dto.operation, filled(dto.machineClass));
    if (!line) {
      const named = lines.filter(
        (l) =>
          l.operation.trim().toLowerCase() === dto.operation.trim().toLowerCase() &&
          l.cycleSec > 0,
      );
      if (named.length > 1)
        throw new ConflictException({
          code: 'machine_needed',
          message: `This part has ${dto.operation} on more than one machine. Say which machine the time was measured on.`,
        });
      throw new BadRequestException({
        code: 'no_applied_line',
        message: `This part has no applied ${dto.operation} line with a cycle time. A measured time is compared with the applied estimate: apply the part's cost first.`,
      });
    }
    const { error } = await this.database
      .getUserClient(accessToken)
      .from('process_time_actuals')
      .insert({
        organization_id: organizationId,
        bom_item_id: id,
        operation: line.operation,
        machine_class: line.machineClass,
        machine_name: line.machineName,
        location: line.location,
        batch_size: line.batchSize,
        estimated_cycle_sec: Math.round(line.cycleSec * 10_000) / 10_000,
        actual_cycle_sec: dto.actualCycleSec,
        source: dto.source,
        parts_measured: dto.partsMeasured ?? null,
        measured_on: measuredOn,
        shop_machine: filled(dto.shopMachine),
        note: filled(dto.note),
        recorded_by: userId,
      });
    if (error)
      throw new InternalServerErrorException(
        `The measured time could not be recorded: ${error.message}`,
      );
    return this.forItem(id, accessToken);
  }

  async remove(id: string, actualId: string, accessToken: string): Promise<void> {
    const { data, error } = await this.database
      .getUserClient(accessToken)
      .from('process_time_actuals')
      .delete()
      .eq('id', actualId)
      .eq('bom_item_id', id)
      .select('id');
    if (error)
      throw new InternalServerErrorException(
        `The measured time could not be removed: ${error.message}`,
      );
    if (!Array.isArray(data) || data.length === 0)
      throw new NotFoundException('No such measured time on this part.');
  }

  async study(accessToken: string, location?: string): Promise<TimeAccuracyReport> {
    const client = this.database.getUserClient(accessToken);
    const factory = location?.trim();
    const { data: rows, error } = await readAllRows<ActualRow>((from, to) => {
      const query = client.from('process_time_actuals').select(ACTUAL_COLUMNS);
      return (factory ? query.eq('location', factory) : query)
        .order('measured_on', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to);
    });
    if (error)
      throw new InternalServerErrorException(
        `The measured times could not be read: ${error.message}`,
      );
    return {
      ...accuracyStudy(rows.map(measuredOf).map(asMeasurement)),
      parts: new Set(rows.map((row) => row.bom_item_id)).size,
    };
  }

  private async itemOrganization(id: string, accessToken: string): Promise<string> {
    const { data, error } = await this.database
      .getUserClient(accessToken)
      .from('bom_items')
      .select('id, organization_id')
      .eq('id', id)
      .maybeSingle();
    if (error)
      throw new InternalServerErrorException(
        `The part could not be read: ${error.message}`,
      );
    const row: { id: string; organization_id: string | null } | null = data;
    if (!row) throw new NotFoundException(`BOM item ${id} not found`);
    if (!row.organization_id)
      throw new BadRequestException({
        code: 'no_organization',
        message:
          'This part belongs to no organization, so a measured time cannot be kept for it.',
      });
    return row.organization_id;
  }

  private async appliedLines(id: string, accessToken: string): Promise<AppliedLine[]> {
    const { data, error } = await this.database
      .getUserClient(accessToken)
      .from('process_cost_records')
      .select(
        'operation, machine_class, machine_name, cycle_time, location, batch_size, op_nbr',
      )
      .eq('bom_item_id', id)
      .eq('is_active', true)
      .order('op_nbr', { ascending: true });
    if (error)
      throw new InternalServerErrorException(
        `The part's applied cost lines could not be read: ${error.message}`,
      );
    return ((data as AppliedRow[] | null) ?? [])
      .filter((row) => row.operation && Number(row.cycle_time) > 0)
      .map((row) => ({
        operation: row.operation ?? '',
        machineClass: row.machine_class,
        machineName: row.machine_name,
        cycleSec: Number(row.cycle_time),
        location: row.location,
        batchSize: row.batch_size === null ? null : Number(row.batch_size),
      }));
  }

  private async measurements(id: string, accessToken: string): Promise<MeasuredTime[]> {
    const { data, error } = await this.database
      .getUserClient(accessToken)
      .from('process_time_actuals')
      .select(ACTUAL_COLUMNS)
      .eq('bom_item_id', id)
      .order('measured_on', { ascending: false })
      .order('created_at', { ascending: false });
    if (error)
      throw new InternalServerErrorException(
        `The part's measured times could not be read: ${error.message}`,
      );
    return ((data as ActualRow[] | null) ?? []).map(measuredOf);
  }
}
