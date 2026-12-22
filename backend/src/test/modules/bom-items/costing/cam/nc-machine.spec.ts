import { readFileSync } from 'fs';
import { join } from 'path';

import {
  CAM_SETUP_ORDER,
  CHANGE_TRAVEL_SHARE,
  NC_MACHINE_DEFAULTS,
  NC_PROGRAM_EXTENSIONS,
  NC_TIMING_VERSION,
  ncKindOf,
  ncKindsOf,
  ncMachineFingerprint,
  ncMachineOf,
} from '../../../../../modules/bom-items/costing/cam/nc-machine';

describe('the machine an NC program is timed on', () => {
  const record = (
    specs: Record<string, unknown>,
    more: Record<string, unknown> = {},
  ) => ({
    machine_name: 'Virtual 3 Axis Mill - Medium',
    machine_class: '3_axis_mill',
    location: 'India',
    specs,
    ...more,
  });

  const timed = (of: ReturnType<typeof record>) => {
    const m = ncMachineOf(of);
    if (!m) throw new Error('the record times no program');
    return m;
  };

  it('takes its rapid traverse and tool index time from the machine record, and says so', () => {
    const m = ncMachineOf(
      record({ rapid_traverse_mm_per_min: 24000, index_time_s: 1.8 }),
    );
    expect(m?.limits).toMatchObject({
      rapid_mm_min: 24000,
      max_feed_mm_min: 24000,
      tool_change_s: 1.8,
    });
    expect(m?.sources.rapid_mm_min).toEqual({
      value: 24000,
      source: 'Machine record: Virtual 3 Axis Mill - Medium (rapid_traverse_mm_per_min)',
      assumed: false,
      basis: 'machine_data',
    });
    expect(m?.sources.tool_change_s).toMatchObject({
      value: 1.8,
      assumed: false,
      basis: 'machine_data',
    });
    expect(m?.sources.tool_change_s.source).toContain('tool to tool');
  });

  it('what no record states is a default, each marked as an assumption with its basis', () => {
    const m = ncMachineOf(record({ rapid_traverse_mm_per_min: '24000' }));
    expect(m?.limits).toMatchObject({
      accel_mm_s2: 2000,
      jerk_mm_s3: null,
      junction_deviation_mm: 0.01,
      block_rate_per_s: null,
      tool_change_s: 5,
    });
    for (const key of [
      'accel_mm_s2',
      'jerk_mm_s3',
      'junction_deviation_mm',
      'block_rate_per_s',
      'tool_change_s',
    ]) {
      expect(m?.sources[key]).toMatchObject({ assumed: true, basis: 'assumption' });
      expect(m?.sources[key]?.source).toMatch(/^Assumption: /);
    }
    expect(NC_MACHINE_DEFAULTS.accel_mm_s2.source).toContain('0.8 g');
  });

  it("the table's turn to another side takes the record's tool index time as an assumption, and an assumed 5 s when it states none", () => {
    const stated = ncMachineOf(
      record({ rapid_traverse_mm_per_min: 24000, index_time_s: 1.1 }),
    );
    expect(stated?.limits.index_s).toBe(1.1);
    expect(stated?.sources.index_s).toMatchObject({
      value: 1.1,
      assumed: true,
      basis: 'assumption',
    });
    expect(stated?.sources.index_s.source).toContain('no table index time');
    const unstated = ncMachineOf(record({ rapid_traverse_mm_per_min: 24000 }));
    expect(unstated?.limits.index_s).toBe(5);
    expect(unstated?.sources.index_s).toMatchObject({
      assumed: true,
      source: expect.stringMatching(/^Assumption: 5 s a turn of the table/),
    });
  });

  it("a mill's way to its tool-change position is half of its own Z travel each way, marked as an assumption", () => {
    const m = ncMachineOf(
      record(
        { rapid_traverse_mm_per_min: 24000, index_time_s: 1.8 },
        { max_z_mm: '635.00' },
      ),
    );
    expect(m?.limits.change_travel_mm).toBe(635 * CHANGE_TRAVEL_SHARE);
    expect(m?.sources.change_travel_mm).toMatchObject({
      value: 317.5,
      assumed: true,
      basis: 'assumption',
    });
    expect(m?.sources.change_travel_mm.source).toContain('635 mm');
  });

  it('with no Z travel on its record, or on a machine that is not a mill, that way is not timed and says so', () => {
    const none = ncMachineOf(record({ rapid_traverse_mm_per_min: 24000 }));
    expect(none?.limits.change_travel_mm).toBe(0);
    expect(none?.sources.change_travel_mm).toMatchObject({ value: 0, assumed: true });
    expect(none?.sources.change_travel_mm.source).toMatch(/^Not timed: /);
    const lathe = ncMachineOf({
      machine_name: 'A lathe',
      machine_class: '2_axis_lathe',
      location: 'India',
      max_z_mm: 500,
      specs: { rapid_traverse_mm_per_min: 24000 },
    });
    expect(lathe?.limits.change_travel_mm).toBe(0);
    const millTurn = ncMachineOf({
      machine_name: 'A mill-turn',
      machine_class: 'machining_millturn',
      location: 'India',
      max_z_mm: 500,
      specs: { rapid_traverse_mm_per_min: 24000 },
    });
    expect(millTurn?.limits.change_travel_mm).toBe(0);
  });

  it('the spindle run-up is not timed, and says so', () => {
    const m = ncMachineOf(record({ rapid_traverse_mm_per_min: 24000 }));
    expect(m?.limits.spindle_start_s).toBe(0);
    expect(m?.sources.spindle_start_s).toMatchObject({ value: 0, assumed: true });
    expect(m?.sources.spindle_start_s.source).toMatch(/^Not timed: /);
  });

  it('a kept time is of the machine as it is, of the timing model, and of the setups its sides are run in', () => {
    const m = ncMachineOf(
      record({ rapid_traverse_mm_per_min: 24000, index_time_s: 1.1 }),
    )!;
    const alone = ncMachineFingerprint(m);
    expect(alone).toContain(`"timing":"${NC_TIMING_VERSION}"`);
    expect(alone).not.toContain('setups');
    const inSetups = ncMachineFingerprint(m, [[0, 2], [1]]);
    expect(inSetups).toContain(`"order":"${CAM_SETUP_ORDER}"`);
    expect(inSetups).not.toBe(alone);
    expect(ncMachineFingerprint(m, [[0], [1], [2]])).not.toBe(inSetups);
    expect(
      ncMachineFingerprint({ ...m, limits: { ...m.limits, index_s: 2 } }, [[0, 2], [1]]),
    ).not.toBe(inSetups);
    expect(ncMachineFingerprint({ ...m, spindleLimitRpm: 6000 }, [[0, 2], [1]])).not.toBe(
      inSetups,
    );
    expect(ncMachineFingerprint(m, [[0, 2], [1]])).toBe(inSetups);
  });

  it("a lathe's and a mill-turn's live tools have a top speed of their own, read from the record; a mill has none", () => {
    const specs = {
      rapid_traverse_mm_per_min: 24000,
      spindle_speed_rpm: 5000,
      live_tooling_speed_rpm: 10000,
    };
    const on = (machine_class: string, over: Record<string, unknown> = {}) =>
      timed(record({ ...specs, ...over }, { machine_class }));
    for (const cls of ['3_axis_lathe', 'machining_millturn'])
      expect(on(cls)).toMatchObject({ spindleLimitRpm: 5000, liveToolLimitRpm: 10000 });
    expect(on('3_axis_mill')).toMatchObject({
      spindleLimitRpm: 5000,
      liveToolLimitRpm: null,
    });
    for (const live_tooling_speed_rpm of [undefined, null, 0, 'none'])
      expect(on('2_axis_lathe', { live_tooling_speed_rpm }).liveToolLimitRpm).toBeNull();
  });

  it('a time kept for one live tool speed is not of the machine with another', () => {
    const m = timed(
      record(
        { rapid_traverse_mm_per_min: 24000, live_tooling_speed_rpm: 10000 },
        { machine_class: '3_axis_lathe' },
      ),
    );
    expect(ncMachineFingerprint({ ...m, liveToolLimitRpm: 6000 })).not.toBe(
      ncMachineFingerprint(m),
    );
  });

  it("the timing model and the setup order a kept time carries are the CAD engine's own, as its planner lock records them", () => {
    const engine = join(__dirname, '../../../../../../../cad-engine/cam');
    const lock = JSON.parse(
      readFileSync(join(engine, 'planner.lock.json'), 'utf8'),
    ) as Record<string, { version: string } | undefined>;
    expect(lock['cam.nc_time']?.version).toBe(NC_TIMING_VERSION);
    expect(lock['cam.setup_program']?.version).toBe(CAM_SETUP_ORDER);
    expect(
      /^VERSION = "([^"]+)"/m.exec(readFileSync(join(engine, 'nc_time.py'), 'utf8'))?.[1],
    ).toBe(NC_TIMING_VERSION);
    expect(
      /^VERSION = "([^"]+)"/m.exec(
        readFileSync(join(engine, 'setup_program.py'), 'utf8'),
      )?.[1],
    ).toBe(CAM_SETUP_ORDER);
  });

  it('a record with no rapid traverse cannot time a program: none is guessed', () => {
    expect(ncMachineOf(record({}))).toBeNull();
    expect(ncMachineOf(record({ rapid_traverse_mm_per_min: 0 }))).toBeNull();
  });

  it('a lathe reads a program as a lathe does; a mill as a mill', () => {
    expect(ncKindOf('3_axis_lathe')).toBe('lathe');
    expect(ncKindOf('2_axis_bar_feed_lathe_with_sub_spindle')).toBe('lathe');
    expect(ncKindOf('machining_millturn')).toBe('lathe');
    expect(ncKindOf('5_axis_mill')).toBe('mill');
    expect(ncKindOf('3_axis_router')).toBe('mill');
  });

  it('a machine that runs no NC program has no kind: a program is never timed on a saw, a grinder, a wire EDM or a bench', () => {
    for (const c of [
      'band_saw',
      'forging_band_saw',
      'reciprocating_surface_grinder',
      'wire_edm',
      'manual_deburr',
      'drill_press',
      'tapping',
      '',
      null,
    ]) {
      expect(ncKindOf(c)).toBeNull();
      expect(ncKindsOf(c)).toEqual([]);
    }
  });

  it('a mill-turn runs a milling program as well as a turning one; a mill runs no turning program', () => {
    expect(ncKindsOf('machining_millturn')).toEqual(['lathe', 'mill']);
    expect(ncKindOf('machining_millturn', 'mill')).toBe('mill');
    expect(ncKindOf('5_axis_mill', 'lathe')).toBeNull();
    expect(ncKindOf('3_axis_lathe', 'lathe')).toBe('lathe');
  });

  it('takes the file names CAM posts write', () => {
    expect(NC_PROGRAM_EXTENSIONS).toEqual(
      expect.arrayContaining(['.nc', '.tap', '.mpf', '.ngc']),
    );
  });
});
