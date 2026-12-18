import {
  ncWireMachineOf,
  NC_WIRE_RAPID_DEFAULT,
} from '../../../../../modules/bom-items/costing/cam/nc-machine';
import {
  recordedWireOf,
  sameWireSlot,
  wirePassesOf,
  wirePlanOf,
  wireSlotKey,
  isWireProgram,
  WIRE_PREFIX,
  type KeptWireProgram,
} from '../../../../../modules/bom-items/costing/cam/wire-program';

const group = {
  label: '20 mm slot x 6 mm through 6 mm',
  areaRate: 24,
  thicknessMm: 6,
  pathMm: 46.85,
  skimS: [(46.85 / 2) * 60],
};

describe("a wire EDM program's plan", () => {
  it('its passes are the feeds the time was worked out with: the rough cut at the area rate over the wall, each skim at the path over its time', () => {
    expect(wirePassesOf(group)).toEqual([
      { name: 'rough', feedMmMin: 4 },
      { name: 'skim 1', feedMmMin: 2 },
    ]);
    expect(wirePassesOf({ ...group, skimS: [] })).toEqual([
      { name: 'rough', feedMmMin: 4 },
    ]);
  });

  it('has one slot for each occurrence the model places, and none for a group with no occurrence named', () => {
    const plan = wirePlanOf(
      [group, { ...group, label: 'unplaced' }],
      [
        [
          { featureId: 'f', occurrenceIndex: 0 },
          { featureId: 'f', occurrenceIndex: 3 },
        ],
        undefined,
      ],
      { machineName: 'Wire 1', wire: '0.25 mm brass', threadingS: 15 },
    );
    expect(plan.slots.map((s) => s.key)).toEqual(['f#0', 'f#3']);
    expect(plan).toMatchObject({
      machineName: 'Wire 1',
      wire: '0.25 mm brass',
      threadingS: 15,
    });
    expect(wireSlotKey('f', 3)).toBe('f#3');
  });
});

describe('what a kept wire program recorded', () => {
  const row = (over: Partial<KeptWireProgram> = {}): KeptWireProgram => ({
    file_name: `${WIRE_PREFIX}1-wire-1.nc`,
    kind: 'wire',
    result: {
      operations: [
        { index: 0, total_s: 2200, cutting_s: 2180, rapid_s: 8, thread_s: 12 },
        { index: 1, total_s: 2190, cutting_s: 2178, rapid_s: 0, thread_s: 12 },
      ],
      generated: {
        version: 'cam-wire-1',
        wire: {
          operations: [
            {
              slot: 'f#0',
              path_mm: 46.85,
              thickness_mm: 6,
              closed: true,
              passes: [
                { name: 'rough', feed_mm_min: 4 },
                { name: 'skim 1', feed_mm_min: 2 },
              ],
            },
            {
              slot: 'f#1',
              path_mm: 46.85,
              thickness_mm: 6,
              closed: true,
              passes: [
                { name: 'rough', feed_mm_min: 4 },
                { name: 'skim 1', feed_mm_min: 2 },
              ],
            },
          ],
          notGenerated: [{ slot: 'f#2', reason: 'the slot has a floor' }],
        },
      },
    },
    ...over,
  });

  it('is each slot by its key: its place in the program and its time by what the machine does', () => {
    const recorded = recordedWireOf([row()]);
    expect(recorded?.programs).toEqual(['wire-edm-1-wire-1.nc']);
    expect(recorded?.slots.get('f#1')).toEqual({
      program: 'wire-edm-1-wire-1.nc',
      place: 1,
      totalS: 2190,
      cuttingS: 2178,
      rapidS: 0,
      threadS: 12,
      pathMm: 46.85,
      thicknessMm: 6,
      passes: [
        { name: 'rough', feedMmMin: 4 },
        { name: 'skim 1', feedMmMin: 2 },
      ],
    });
    expect(recorded?.notGenerated.get('f#2')).toBe('the slot has a floor');
  });

  it("is nothing with no wire program kept: a mill's or a lathe's program records no slot", () => {
    expect(recordedWireOf([{ ...row(), kind: 'mill' }])).toBeNull();
    expect(recordedWireOf([])).toBeNull();
    expect(recordedWireOf(null)).toBeNull();
    expect(isWireProgram('wire-edm-1-wire-1.nc')).toBe(true);
    expect(isWireProgram('model-setup-1-top.nc')).toBe(false);
  });

  it('a slot stated with no time of its own is not recorded', () => {
    const short = row();
    if (short.result) short.result.operations = [{ index: 0, total_s: 2200 }];
    expect([...(recordedWireOf([short])?.slots.keys() ?? [])]).toEqual(['f#0']);
  });

  it('is the slot the line would write now only with the same wall and the same passes at the same feeds', () => {
    const planned = {
      thicknessMm: 6,
      passes: [
        { name: 'rough', feedMmMin: 4 },
        { name: 'skim 1', feedMmMin: 2 },
      ],
    };
    const kept = {
      thicknessMm: 6.02,
      passes: [
        { name: 'rough', feedMmMin: 4 },
        { name: 'skim 1', feedMmMin: 2 },
      ],
    };
    expect(sameWireSlot(kept, planned)).toBe(true);
    expect(
      sameWireSlot(
        {
          ...kept,
          passes: [
            { name: 'rough', feedMmMin: 4.4 },
            { name: 'skim 1', feedMmMin: 2.2 },
          ],
        },
        planned,
      ),
    ).toBe(false);
    expect(
      sameWireSlot({ ...kept, passes: [{ name: 'rough', feedMmMin: 4 }] }, planned),
    ).toBe(false);
    expect(sameWireSlot({ ...kept, thicknessMm: 12 }, planned)).toBe(false);
  });
});

describe("a wire EDM's dynamics for timing its program", () => {
  const record = (specs: Record<string, unknown>, machine_class = 'wire_edm') => ({
    machine_name: 'Wire 1',
    machine_class,
    location: 'India',
    specs,
  });

  it("adds the machine's wire threading time; with no rapid traverse on its record a stated class default positions it, and says so", () => {
    const m = ncWireMachineOf(record({ wire_edm_tech: { threading_s: 15 } }));
    expect(m?.limits).toMatchObject({
      thread_s: 15,
      tool_change_s: 0,
      rapid_mm_min: NC_WIRE_RAPID_DEFAULT.value,
    });
    expect(m?.sources.rapid_mm_min).toMatchObject({ assumed: true, basis: 'assumption' });
    expect(m?.sources.thread_s).toMatchObject({
      value: 15,
      assumed: false,
      basis: 'machine_data',
    });
    const stated = ncWireMachineOf(
      record({ wire_edm_tech: { threading_s: 15 }, rapid_traverse_mm_per_min: 3000 }),
    );
    expect(stated?.limits.rapid_mm_min).toBe(3000);
    expect(stated?.sources.rapid_mm_min).toMatchObject({
      assumed: false,
      basis: 'machine_data',
    });
  });

  it('is none for a machine that is no wire EDM, or states no technology table: no wire program is written for it', () => {
    expect(
      ncWireMachineOf(record({ wire_edm_tech: { threading_s: 15 } }, '3_axis_mill')),
    ).toBeNull();
    expect(ncWireMachineOf(record({}))).toBeNull();
    expect(ncWireMachineOf(record({ wire_edm_tech: { threading_s: 0 } }))).toBeNull();
  });
});
