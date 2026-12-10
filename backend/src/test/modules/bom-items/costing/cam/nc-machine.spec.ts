import { NC_MACHINE_DEFAULTS, NC_PROGRAM_EXTENSIONS, ncKindOf, ncKindsOf, ncMachineOf } from '../../../../../modules/bom-items/costing/cam/nc-machine';

describe('the machine an NC program is timed on', () => {
  const record = (specs: Record<string, unknown>) => ({ machine_name: 'Virtual 3 Axis Mill - Medium', machine_class: '3_axis_mill', location: 'India', specs });

  it('takes its rapid traverse and tool index time from the machine record, and says so', () => {
    const m = ncMachineOf(record({ rapid_traverse_mm_per_min: 24000, index_time_s: 1.8 }));
    expect(m?.limits).toMatchObject({ rapid_mm_min: 24000, max_feed_mm_min: 24000, tool_change_s: 1.8 });
    expect(m?.sources.rapid_mm_min).toEqual({ value: 24000, source: 'Machine record: Virtual 3 Axis Mill - Medium (rapid_traverse_mm_per_min)', assumed: false });
    expect(m?.sources.tool_change_s).toMatchObject({ value: 1.8, assumed: false });
  });

  it('what no record states is a default, each marked as an assumption with its basis', () => {
    const m = ncMachineOf(record({ rapid_traverse_mm_per_min: '24000' }));
    expect(m?.limits).toMatchObject({ accel_mm_s2: 2000, jerk_mm_s3: null, junction_deviation_mm: 0.01, block_rate_per_s: null, tool_change_s: 5 });
    for (const key of ['accel_mm_s2', 'jerk_mm_s3', 'junction_deviation_mm', 'block_rate_per_s', 'tool_change_s']) {
      expect(m?.sources[key]?.assumed).toBe(true);
      expect(m?.sources[key]?.source).toMatch(/^Assumption: /);
    }
    expect(NC_MACHINE_DEFAULTS.accel_mm_s2.source).toContain('0.8 g');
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
    for (const c of ['band_saw', 'forging_band_saw', 'reciprocating_surface_grinder', 'wire_edm', 'manual_deburr', 'drill_press', 'tapping', '', null]) {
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
    expect(NC_PROGRAM_EXTENSIONS).toEqual(expect.arrayContaining(['.nc', '.tap', '.mpf', '.ngc']));
  });
});
