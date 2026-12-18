import { realWorkholdingReference } from './workholding-reference';
import {
  COLLET_MAX_BAR_MM,
  selectWorkholding,
  workholdingMachineKind,
  type WorkholdingInput,
  type WorkholdingReference,
} from '../../../../../../modules/bom-items/costing/machining/workholding/workholding-selection';

const REFERENCE: WorkholdingReference = realWorkholdingReference();

const part = (over: Partial<WorkholdingInput>): WorkholdingInput => ({
  machineClass: '3_axis_mill',
  stock: { form: 'plate', largestMm: 120, barDiameterMm: null, tubeIdMm: null },
  nearNet: null,
  setups: 1,
  turned: null,
  thinWall: false,
  material: { cutCodeFamily: 30, grade: 'Aluminum, ANSI 6061' },
  ...over,
});
const held = (over: Partial<WorkholdingInput>, reference = REFERENCE) =>
  selectWorkholding(part(over), reference).setups;
const bar = (diameterMm: number, form = 'round_bar') => ({
  form,
  largestMm: 200,
  barDiameterMm: diameterMm,
  tubeIdMm: null,
});

describe('the reference data the choice rests on', () => {
  it('holds the vise limit, the two install tables and the ferromagnetic families', () => {
    expect(REFERENCE.maxViseSizeMm).toBe(406.4);
    expect(REFERENCE.installs.tblInstallingMillingWorkholders).toHaveLength(9);
    expect(REFERENCE.installs.tblInstallingTurningWorkholders).toHaveLength(8);
    expect(REFERENCE.ferromagneticFamilies).toEqual(expect.arrayContaining([1, 5, 20]));
    expect(REFERENCE.ferromagneticFamilies).not.toContain(30);
  });

  it('knows how each machining class holds its work', () => {
    expect(
      ['3_axis_mill', '5_axis_mill', 'drill_press', 'jig_bore'].map(
        workholdingMachineKind,
      ),
    ).toEqual(['mill', 'mill', 'mill', 'mill']);
    expect(['2_axis_lathe', 'machining_millturn'].map(workholdingMachineKind)).toEqual([
      'lathe',
      'lathe',
    ]);
    expect(
      ['2_axis_bar_feed_lathe_with_sub_spindle', 'simultaneous_turning'].map(
        workholdingMachineKind,
      ),
    ).toEqual(['lathe_bar_fed', 'lathe_bar_fed']);
    expect(
      [
        'reciprocating_surface_grinder',
        'hob_machine',
        'broach',
        'wire_edm',
        '3_axis_router',
      ].map(workholdingMachineKind),
    ).toEqual(['surface_grinder', 'gear_machine', 'gear_machine', 'other', 'other']);
  });
});

describe('a milled part', () => {
  it('M1: a block that fits the vise is held in the plain milling vise, 18 minutes to install, nothing charged', () => {
    const setup = held({}).at(0);
    expect(setup).toMatchObject({
      setup: 1,
      rule: 'M1',
      workholder: 'Plain Milling Vise',
      installTable: 'tblInstallingMillingWorkholders',
      installMin: 18,
      chargedItems: [],
      notes: [],
    });
    expect(setup?.source).toContain('maxViseSize');
  });

  it('M2: a piece wider than the vise limit (406.4 mm) is clamped to the table, 12 minutes', () => {
    expect(
      held({
        stock: { form: 'plate', largestMm: 406.4, barDiameterMm: null, tubeIdMm: null },
      })[0],
    ).toMatchObject({ rule: 'M1' });
    expect(
      held({
        stock: { form: 'plate', largestMm: 500, barDiameterMm: null, tubeIdMm: null },
      })[0],
    ).toMatchObject({
      rule: 'M2',
      workholder: 'Table Clamping',
      installMin: 12,
      chargedItems: [],
    });
  });

  it('M3: a round, hex or tube piece is held in the vise like a block (no rule of its own in the data, and the rule says so)', () => {
    const setup = held({ stock: bar(40) }).at(0);
    expect(setup).toMatchObject({
      rule: 'M3',
      workholder: 'Plain Milling Vise',
      installMin: 18,
    });
    expect(setup?.source).toMatch(/^No rule in the reference data/);
  });

  it('M4: a cast or forged blank needs a dedicated fixture, one for each setup', () => {
    const setups = held({ nearNet: 'casting', setups: 2 });
    expect(
      setups.map((s) => [s.setup, s.rule, s.workholder, s.installMin, s.chargedItems]),
    ).toEqual([
      [1, 'M4', 'Non-Modular Fixturing', 24, ['dedicated_fixture']],
      [2, 'M4', 'Non-Modular Fixturing', 24, ['dedicated_fixture']],
    ]);
    expect(setups[0]?.sourceUrl).toMatch(/^https:\/\/www\.carrlane\.com\//);
  });

  it('M5: thin walls take soft jaws in the holder already chosen, made once for the part', () => {
    const setups = held({ thinWall: true, setups: 2 });
    expect(
      setups.map((s) => [s.rule, s.workholder, s.installMin, s.chargedItems]),
    ).toEqual([
      ['M5', 'Plain Milling Vise', 18, ['soft_jaws']],
      ['M1', 'Plain Milling Vise', 18, []],
    ]);
    expect(held({ thinWall: true, nearNet: 'forging' })[0]).toMatchObject({
      rule: 'M4',
      chargedItems: ['dedicated_fixture'],
    });
    expect(
      held({
        thinWall: true,
        stock: { form: 'plate', largestMm: 700, barDiameterMm: null, tubeIdMm: null },
      })[0],
    ).toMatchObject({
      rule: 'M2',
      workholder: 'Table Clamping',
      chargedItems: [],
      notes: [
        'The part has thin walls, and it is clamped to the table: there are no jaws to make soft (rule M5 is for a piece held in the vise).',
      ],
    });
  });

  it('says what it could not check: no piece size, walls not measured', () => {
    const setup = held({ stock: null, thinWall: null }).at(0);
    expect(setup?.rule).toBe('M1');
    expect(setup?.notes).toEqual([
      "The piece's size is not on file: it was not checked against the vise limit (maxViseSize).",
      "The part's walls were not measured: thin walls were not checked.",
    ]);
  });
});

describe('a turned part', () => {
  const shaft = { diameterMm: 40, lengthMm: 80 };

  it('T1: bar work on a bar-fed lathe is held in the collet chuck, 10 minutes, up to a 76.2 mm bar', () => {
    const fed = (diameterMm: number) =>
      held({
        machineClass: '2_axis_bar_feed_lathe_with_sub_spindle',
        stock: bar(diameterMm),
        turned: shaft,
      })[0];
    expect(fed(40)).toMatchObject({
      rule: 'T1',
      workholder: 'Collet Chuck',
      installTable: 'tblInstallingTurningWorkholders',
      installMin: 10,
      chargedItems: [],
    });
    expect(fed(COLLET_MAX_BAR_MM)).toMatchObject({ rule: 'T1' });
    expect(fed(90)).toMatchObject({
      rule: 'T2',
      workholder: '3 Jaw Chuck',
      installMin: 15,
    });
  });

  it('T2 and T4: a chucker holds a round piece in the 3-jaw chuck, and its second chucking in soft jaws bored to the finished diameter', () => {
    const setups = held({
      machineClass: '2_axis_lathe',
      stock: bar(50),
      turned: shaft,
      setups: 2,
    });
    expect(
      setups.map((s) => [s.setup, s.rule, s.workholder, s.installMin, s.chargedItems]),
    ).toEqual([
      [1, 'T2', '3 Jaw Chuck', 15, []],
      [2, 'T4', '3 Jaw Chuck with Soft Jaw', 25, ['soft_jaws']],
    ]);
  });

  it('T3: a square or rectangular piece is held in the 4-jaw chuck, 20 minutes', () => {
    expect(
      held({
        machineClass: '3_axis_lathe',
        stock: bar(60, 'square_bar'),
        turned: shaft,
      })[0],
    ).toMatchObject({ rule: 'T3', workholder: '4 Jaw Chuck', installMin: 20 });
  });

  it('T5: tube stock, or a thin-walled bored part, is held on a mandrel, which is charged', () => {
    const tube = { form: 'round_tube', largestMm: 100, barDiameterMm: 50, tubeIdMm: 40 };
    expect(
      held({ machineClass: '2_axis_lathe', stock: tube, turned: shaft })[0],
    ).toMatchObject({
      rule: 'T5',
      workholder: 'Mandrel',
      installMin: 12,
      chargedItems: ['mandrel'],
    });
    expect(
      held({
        machineClass: '2_axis_lathe',
        stock: bar(50),
        turned: shaft,
        thinWall: true,
      })[0],
    ).toMatchObject({ rule: 'T5' });
  });

  it('T6 to T8: a long part is steadied by its length over its diameter: chuck only below 3, a tailstock centre to 6, a steady rest to 12', () => {
    const support = (lengthMm: number) =>
      held({
        machineClass: '2_axis_lathe',
        stock: bar(50),
        turned: { diameterMm: 40, lengthMm },
      })[0];
    expect(support(100)).toMatchObject({ support: null, notes: [] });
    expect(support(120)).toMatchObject({ support: 'tailstock centre' });
    expect(support(240)).toMatchObject({ support: 'tailstock centre' });
    expect(support(400)).toMatchObject({ support: 'steady rest' });
    expect(support(600)).toMatchObject({
      support: null,
      notes: [
        'The part is 15.0 diameters long: past the published support rule, which ends at 12.',
      ],
    });
  });
});

describe('the other machines', () => {
  it('G1 and G2: a surface grinder holds a ferromagnetic part on its magnetic chuck, any other by mechanical clamping', () => {
    const ground = (cutCodeFamily: number | null, grade: string) =>
      held({
        machineClass: 'reciprocating_surface_grinder',
        material: { cutCodeFamily, grade },
      })[0];
    expect(ground(1, 'AISI 1018')).toMatchObject({
      rule: 'G1',
      workholder: "Magnetic chuck (the machine's own)",
      installTable: null,
      installMin: null,
      chargedItems: [],
    });
    expect(ground(30, 'Aluminum, ANSI 6061')).toMatchObject({
      rule: 'G2',
      workholder: "Mechanical clamping (the machine's own)",
    });
    expect(ground(5, 'Stainless Steel, AISI 304')).toMatchObject({ rule: 'G2' });
    expect(ground(5, 'Stainless Steel, AISI 430')).toMatchObject({ rule: 'G1' });
    expect(ground(null, 'unknown')).toMatchObject({
      rule: 'G2',
      notes: [
        "The material's cut-code family is not on file: it was not checked against the ferromagnetic list.",
      ],
    });
  });

  it('X1: a gear machine holds the part in its own fixture, built at the rate and time of its own record', () => {
    expect(held({ machineClass: 'hob_machine' })[0]).toMatchObject({
      rule: 'X1',
      workholder: "The machine's own",
      chargedItems: ['machine_record_fixture'],
    });
  });

  it('X2: a machine with no rule in the data holds the part in its own holder, inside its setup', () => {
    expect(held({ machineClass: 'wire_edm' })[0]).toMatchObject({
      rule: 'X2',
      workholder: "The machine's own",
      installMin: null,
      chargedItems: [],
    });
  });
});

describe('with a rule missing from the table', () => {
  it('the setup is not chosen, and says which rule is not on file: it never guesses a holder', () => {
    const without = {
      ...REFERENCE,
      rules: REFERENCE.rules.filter((r) => r.Rule !== 'M1'),
    };
    expect(held({}, without)[0]).toMatchObject({
      rule: null,
      workholder: null,
      installMin: null,
      chargedItems: [],
      notes: ['Not chosen: workholding rule M1 is not on file (tblWorkholdingRules).'],
    });
  });
});
