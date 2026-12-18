import { RecordTimeActualDto } from '../../../../modules/bom-items/dto/time-actuals.dto';
import { TimeActualsService } from '../../../../modules/bom-items/services/time-actuals.service';
import { fakeClient, type Call, type Result } from '../../../support/fake-db-client';

import type { DatabaseService } from '../../../../common/database/database.service';

const ITEM = '11111111-1111-4111-8111-111111111111',
  ORG = '22222222-2222-4222-8222-222222222222',
  USER = '33333333-3333-4333-8333-333333333333';
const applied = (
  operation: string,
  machine_class: string | null,
  cycle_time: number,
  op_nbr: number,
) => ({
  operation,
  machine_class,
  machine_name: machine_class ? `Test ${machine_class}` : null,
  cycle_time,
  location: 'India',
  batch_size: 500,
  op_nbr,
});
const LINES = [
  applied('3 Axis Mill', '3_axis_mill', 594.2226, 10),
  applied('Drilling', '3_axis_mill', 31.1206, 20),
  applied('Drilling', '3_axis_mill', 8.8794, 21),
  applied('Deburring', null, 0, 40),
];
const actual = (
  id: string,
  operation: string,
  estimated: number,
  measured: number,
  measured_on: string,
  over: Record<string, unknown> = {},
) => ({
  id,
  bom_item_id: ITEM,
  operation,
  machine_class: '3_axis_mill',
  machine_name: 'Test 3_axis_mill',
  location: 'India',
  batch_size: 500,
  estimated_cycle_sec: estimated,
  actual_cycle_sec: measured,
  source: 'time_study',
  parts_measured: 5,
  measured_on,
  shop_machine: 'VMC 4',
  note: null,
  created_at: `${measured_on}T10:00:00Z`,
  ...over,
});

function service(
  over: {
    item?: unknown;
    lines?: unknown[];
    actuals?: unknown[];
    onWrite?: (call: Call) => Result;
  } = {},
) {
  const db = fakeClient((call) => {
    if (call.op === 'insert' || call.op === 'delete')
      return over.onWrite ? over.onWrite(call) : { data: [{ id: 'a1' }], error: null };
    if (call.table === 'bom_items')
      return {
        data: over.item === undefined ? { id: ITEM, organization_id: ORG } : over.item,
        error: null,
      };
    if (call.table === 'process_cost_records')
      return { data: over.lines ?? LINES, error: null };
    return { data: over.actuals ?? [], error: null };
  });
  return {
    actuals: new TimeActualsService({
      getUserClient: () => db.client,
    } as unknown as DatabaseService),
    calls: db.calls,
  };
}
const dto = (
  over: Partial<RecordTimeActualDto> = {},
  extra: Record<string, unknown> = {},
): RecordTimeActualDto =>
  Object.assign(
    new RecordTimeActualDto(),
    {
      operation: 'Drilling',
      actualCycleSec: 36,
      source: 'time_study',
      measuredOn: '2026-12-01',
    },
    over,
    extra,
  );

describe('the measured times of a part', () => {
  it('are shown line by line: each applied line with its latest measurement, compared with the estimate as it stands now', async () => {
    const { actuals } = service({
      actuals: [
        actual('a2', 'Drilling', 44, 36, '2026-12-02'),
        actual('a1', 'Drilling', 44, 50, '2026-11-20'),
      ],
    });
    const shown = await actuals.forItem(ITEM, 'token');
    expect(shown.lines.map((l) => [l.operation, l.estimatedSec, l.measurements])).toEqual(
      [
        ['3 Axis Mill', 594.2226, 0],
        ['Drilling', 40, 2],
      ],
    );
    expect(shown.lines[1]).toMatchObject({
      measured: { id: 'a2', actualSec: 36 },
      deviationPct: 11.1,
    });
    expect(shown.lines[0]).toMatchObject({ measured: null, deviationPct: null });
  });

  it('each measurement keeps the estimate it was compared with when it was recorded', async () => {
    const { actuals } = service({
      actuals: [actual('a2', 'Drilling', 44, 36, '2026-12-02')],
    });
    const shown = await actuals.forItem(ITEM, 'token');
    expect(shown.measurements[0]).toMatchObject({
      estimatedSec: 44,
      actualSec: 36,
      deviationPct: 22.2,
      source: 'time_study',
      partsMeasured: 5,
      shopMachine: 'VMC 4',
    });
    expect(shown.accuracy).toMatchObject({
      measurements: 1,
      meanDeviationPct: 22.2,
      within20Pct: 0,
    });
  });

  it('a part nobody has measured has its lines and no accuracy figure', async () => {
    const shown = await service().actuals.forItem(ITEM, 'token');
    expect(shown.measurements).toEqual([]);
    expect(shown.accuracy).toBeNull();
  });

  it('a part the person cannot see is not found', async () => {
    await expect(
      service({ item: null }).actuals.forItem(ITEM, 'token'),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('recording a measured time', () => {
  it("stores it against the applied line with that line's estimate, the part's organization and the person, whatever the request says", async () => {
    const { actuals, calls } = service();
    await actuals.record(
      ITEM,
      dto(
        {
          operation: ' drilling ',
          partsMeasured: 12,
          shopMachine: ' VMC 4 ',
          note: '  second shift ',
        },
        { estimatedCycleSec: 1 },
      ),
      USER,
      'token',
    );
    const insert = calls.find((c) => c.op === 'insert');
    expect(insert?.table).toBe('process_time_actuals');
    expect(insert?.payload).toEqual({
      organization_id: ORG,
      bom_item_id: ITEM,
      operation: 'Drilling',
      machine_class: '3_axis_mill',
      machine_name: 'Test 3_axis_mill',
      location: 'India',
      batch_size: 500,
      estimated_cycle_sec: 40,
      actual_cycle_sec: 36,
      source: 'time_study',
      parts_measured: 12,
      measured_on: '2026-12-01',
      shop_machine: 'VMC 4',
      note: 'second shift',
      recorded_by: USER,
    });
  });

  it('is refused for an operation the part has no applied line for, with what to do', async () => {
    const { actuals, calls } = service();
    await expect(
      actuals.record(ITEM, dto({ operation: 'Grinding' }), USER, 'token'),
    ).rejects.toMatchObject({ status: 400, response: { code: 'no_applied_line' } });
    await expect(
      actuals.record(ITEM, dto({ operation: 'Deburring' }), USER, 'token'),
    ).rejects.toMatchObject({ status: 400, response: { code: 'no_applied_line' } });
    expect(calls.filter((c) => c.op === 'insert')).toHaveLength(0);
  });

  it('asks for the machine when the part has the operation on two', async () => {
    const lines = [...LINES, applied('Drilling', '5_axis_mill', 12, 60)];
    await expect(
      service({ lines }).actuals.record(ITEM, dto(), USER, 'token'),
    ).rejects.toMatchObject({ status: 409, response: { code: 'machine_needed' } });
    const { actuals, calls } = service({ lines });
    await actuals.record(ITEM, dto({ machineClass: '5_axis_mill' }), USER, 'token');
    expect(calls.find((c) => c.op === 'insert')?.payload).toMatchObject({
      machine_class: '5_axis_mill',
      estimated_cycle_sec: 12,
    });
  });

  it('is refused for a day that has not come', async () => {
    const tomorrowAndOne = new Date(Date.now() + 3 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    await expect(
      service().actuals.record(ITEM, dto({ measuredOn: tomorrowAndOne }), USER, 'token'),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'measured_in_the_future' },
    });
  });

  it('says so when the row cannot be written', async () => {
    const { actuals } = service({
      onWrite: () => ({
        data: null,
        error: { message: 'new row violates row-level security policy' },
      }),
    });
    await expect(actuals.record(ITEM, dto(), USER, 'token')).rejects.toMatchObject({
      status: 500,
    });
  });
});

describe('removing a measured time', () => {
  it('removes that measurement of that part', async () => {
    const { actuals, calls } = service();
    await actuals.remove(ITEM, 'a1', 'token');
    expect(calls.find((c) => c.op === 'delete')).toMatchObject({
      table: 'process_time_actuals',
      filters: [
        ['id', 'a1'],
        ['bom_item_id', ITEM],
      ],
    });
  });

  it("one that is not this part's, or not the person's to see, is not found", async () => {
    await expect(
      service({ onWrite: () => ({ data: [], error: null }) }).actuals.remove(
        ITEM,
        'a9',
        'token',
      ),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('the study of estimated against measured times', () => {
  const rows = [
    actual('a1', '3 Axis Mill', 660, 600, '2026-12-01'),
    actual('a2', 'Drilling', 44, 40, '2026-12-01'),
    actual('a3', 'Rough Turning', 300, 200, '2026-12-02', {
      bom_item_id: '99999999-9999-4999-8999-999999999999',
      machine_class: '2_axis_lathe',
    }),
  ];

  it("is over every measurement the person's organizations hold: in all, by machine class and by operation, with the parts it rests on", async () => {
    const study = await service({ actuals: rows }).actuals.study('token');
    expect(study.overall).toMatchObject({
      measurements: 3,
      meanDeviationPct: 23.3,
      within10Pct: 2,
    });
    expect(study.byMachineClass.map((g) => [g.key, g.measurements])).toEqual([
      ['3_axis_mill', 2],
      ['2_axis_lathe', 1],
    ]);
    expect(study.byOperation).toHaveLength(3);
    expect(study.parts).toBe(2);
  });

  it('is narrowed to one factory when asked', async () => {
    const { actuals, calls } = service({ actuals: rows });
    await actuals.study('token', ' India ');
    expect(calls.find((c) => c.table === 'process_time_actuals')?.filters).toEqual([
      ['location', 'India'],
    ]);
  });

  it('with nothing measured it is empty, never a figure', async () => {
    expect(await service().actuals.study('token')).toEqual({
      overall: null,
      byMachineClass: [],
      byOperation: [],
      parts: 0,
    });
  });
});
