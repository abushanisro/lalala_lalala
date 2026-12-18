export interface WorkholdingRule {
  Rule: string;
  MachineKind: string;
  Condition: string;
  Workholder: string | null;
  InstallTable: string | null;
  ChargedItem: string | null;
  Support: string | null;
  Source: string;
  SourceUrl: string | null;
}

export interface WorkholderInstall {
  Name: string;
  'Install And Remove Time (min)': number;
}

export interface WorkholdingReference {
  rules: readonly WorkholdingRule[];
  installs: Readonly<Record<string, readonly WorkholderInstall[]>>;
  maxViseSizeMm: number | null;
  ferromagneticFamilies: readonly number[];
}

export type WorkholdingMachineKind =
  'mill' | 'lathe' | 'lathe_bar_fed' | 'surface_grinder' | 'gear_machine' | 'other';
export type ChargedWorkholdingItem =
  'dedicated_fixture' | 'soft_jaws' | 'mandrel' | 'machine_record_fixture';

const MILLS = new Set([
  '3_axis_mill',
  '4_axis_mill',
  '5_axis_mill',
  'drill_press',
  'jig_bore',
  'stock_prep_mill',
]);
const LATHES = new Set([
  '2_axis_lathe',
  '3_axis_lathe',
  'stock_prep_lathe',
  'machining_millturn',
]);
const BAR_FED_LATHES = new Set([
  '2_axis_bar_feed_lathe_with_sub_spindle',
  '3_axis_bar_feed_lathe_with_sub_spindle',
  'simultaneous_turning',
]);
const SURFACE_GRINDERS = new Set([
  'reciprocating_surface_grinder',
  'rotary_surface_grinder',
]);
const GEAR_MACHINES = new Set([
  'hob_machine',
  'shaper',
  'shaver',
  'bevel_gear_cutting_machine',
  'profile_gear_grinder',
  'threaded_wheel_gear_grinder',
  'spline_roller',
  'broach',
]);

export function workholdingMachineKind(machineClass: string): WorkholdingMachineKind {
  if (MILLS.has(machineClass)) return 'mill';
  if (BAR_FED_LATHES.has(machineClass)) return 'lathe_bar_fed';
  if (LATHES.has(machineClass)) return 'lathe';
  if (SURFACE_GRINDERS.has(machineClass)) return 'surface_grinder';
  if (GEAR_MACHINES.has(machineClass)) return 'gear_machine';
  return 'other';
}

export const COLLET_MAX_BAR_MM = 76.2;
const SUPPORT_RULE_ENDS_AT = 12;

export interface WorkholdingInput {
  machineClass: string;
  stock: {
    form: string;
    largestMm: number | null;
    barDiameterMm: number | null;
    tubeIdMm: number | null;
  } | null;
  nearNet: 'casting' | 'forging' | 'pressing' | null;
  setups: number;
  turned: { diameterMm: number; lengthMm: number } | null;
  thinWall: boolean | null;
  material: { cutCodeFamily: number | null; grade: string | null };
}

export interface ChosenWorkholder {
  setup: number;
  rule: string | null;
  workholder: string | null;
  installTable: string | null;
  installMin: number | null;
  chargedItems: ChargedWorkholdingItem[];
  support: string | null;
  condition: string | null;
  source: string | null;
  sourceUrl: string | null;
  notes: string[];
}

export interface WorkholdingSelection {
  machineKind: WorkholdingMachineKind;
  setups: ChosenWorkholder[];
}

const CHARGED: readonly string[] = [
  'dedicated_fixture',
  'soft_jaws',
  'mandrel',
  'machine_record_fixture',
];
const isCharged = (item: string | null): item is ChargedWorkholdingItem =>
  item != null && CHARGED.includes(item);
const ROUND_FORMS = new Set(['round_bar', 'hex_bar', 'round_tube']);
const SQUARE_FORMS = new Set(['square_bar', 'rectangular_bar', 'plate', 'billet']);
const AUSTENITIC = /(^|[^0-9])(304|316)(L|H|LN|Ti)?([^0-9]|$)/i;

export function selectWorkholding(
  input: WorkholdingInput,
  reference: WorkholdingReference,
): WorkholdingSelection {
  const machineKind = workholdingMachineKind(input.machineClass);
  const ruleOf = (id: string) => reference.rules.find((r) => r.Rule === id) ?? null;
  const count = Math.max(1, Math.floor(input.setups));

  const chosen = (
    setup: number,
    id: string,
    over: {
      items?: ChargedWorkholdingItem[];
      support?: string | null;
      notes?: string[];
      holderOf?: string;
    } = {},
  ): ChosenWorkholder => {
    const rule = ruleOf(id);
    const notes = [...(over.notes ?? [])];
    if (!rule) {
      return {
        setup,
        rule: null,
        workholder: null,
        installTable: null,
        installMin: null,
        chargedItems: [],
        support: null,
        condition: null,
        source: null,
        sourceUrl: null,
        notes: [
          ...notes,
          `Not chosen: workholding rule ${id} is not on file (tblWorkholdingRules).`,
        ],
      };
    }
    const holder = over.holderOf ? ruleOf(over.holderOf) : rule;
    const installTable = holder?.InstallTable ?? null;
    const install = installTable
      ? (reference.installs[installTable] ?? []).find(
          (w) => w.Name === holder?.Workholder,
        )
      : undefined;
    if (installTable && !install)
      notes.push(
        `${holder?.Workholder ?? 'The workholder'} has no row in ${installTable}: its install time is not known.`,
      );
    const items = [
      ...new Set([
        ...(isCharged(rule.ChargedItem) ? [rule.ChargedItem] : []),
        ...(over.items ?? []),
      ]),
    ];
    return {
      setup,
      rule: rule.Rule,
      workholder: holder?.Workholder ?? null,
      installTable,
      installMin: install ? install['Install And Remove Time (min)'] : null,
      chargedItems: items,
      support: over.support ?? null,
      condition: rule.Condition,
      source: rule.Source,
      sourceUrl: rule.SourceUrl,
      notes,
    };
  };

  if (machineKind === 'mill') {
    const notes: string[] = [];
    let id: string;
    if (input.nearNet) id = 'M4';
    else if (input.stock && ROUND_FORMS.has(input.stock.form)) id = 'M3';
    else {
      const largest = input.stock?.largestMm ?? null;
      if (largest == null)
        notes.push(
          "The piece's size is not on file: it was not checked against the vise limit (maxViseSize).",
        );
      if (reference.maxViseSizeMm == null)
        notes.push(
          'The vise limit (maxViseSize) is not staged: the piece was not checked against it.',
        );
      id =
        largest != null &&
        reference.maxViseSizeMm != null &&
        largest > reference.maxViseSizeMm
          ? 'M2'
          : 'M1';
    }
    if (input.thinWall == null)
      notes.push("The part's walls were not measured: thin walls were not checked.");
    const inVise = id === 'M1' || id === 'M3';
    if (input.thinWall && id === 'M2')
      notes.push(
        'The part has thin walls, and it is clamped to the table: there are no jaws to make soft (rule M5 is for a piece held in the vise).',
      );
    return {
      machineKind,
      setups: Array.from({ length: count }, (_, i) => {
        if (inVise && input.thinWall && i === 0)
          return chosen(i + 1, 'M5', { holderOf: id, notes });
        return chosen(i + 1, id, { notes: i === 0 ? notes : [] });
      }),
    };
  }

  if (machineKind === 'lathe' || machineKind === 'lathe_bar_fed') {
    const notes: string[] = [];
    let id: string;
    const bar = input.stock?.barDiameterMm ?? null;
    if (input.stock?.tubeIdMm != null || input.thinWall) id = 'T5';
    else if (machineKind === 'lathe_bar_fed' && bar != null && bar <= COLLET_MAX_BAR_MM)
      id = 'T1';
    else if (input.stock && SQUARE_FORMS.has(input.stock.form)) id = 'T3';
    else id = 'T2';
    if (machineKind === 'lathe_bar_fed' && bar == null)
      notes.push(
        "The bar's diameter is not on file: it was not checked against the collet chuck's limit.",
      );
    if (input.thinWall == null && input.stock?.tubeIdMm == null)
      notes.push("The part's walls were not measured: thin walls were not checked.");

    let support: string | null = null;
    const supportNotes: string[] = [];
    if (input.turned && input.turned.diameterMm > 0) {
      const ratio = input.turned.lengthMm / input.turned.diameterMm;
      const supportRule = ruleOf(ratio < 3 ? 'T6' : ratio <= 6 ? 'T7' : 'T8');
      if (ratio > SUPPORT_RULE_ENDS_AT)
        supportNotes.push(
          `The part is ${ratio.toFixed(1)} diameters long: past the published support rule, which ends at ${SUPPORT_RULE_ENDS_AT}.`,
        );
      else if (!supportRule)
        supportNotes.push(
          "The support rules (T6 to T8) are not on file: the part's length over its diameter was not checked.",
        );
      else support = supportRule.Support === 'none' ? null : supportRule.Support;
    } else
      supportNotes.push(
        "The turned diameter and length are not on file: the part's support was not checked.",
      );

    return {
      machineKind,
      setups: Array.from({ length: count }, (_, i) =>
        i === 0
          ? chosen(1, id, { support, notes: [...notes, ...supportNotes] })
          : chosen(i + 1, 'T4', { support }),
      ),
    };
  }

  if (machineKind === 'surface_grinder') {
    const family = input.material.cutCodeFamily;
    const notes =
      family == null
        ? [
            "The material's cut-code family is not on file: it was not checked against the ferromagnetic list.",
          ]
        : [];
    const magnetic =
      family != null &&
      reference.ferromagneticFamilies.includes(family) &&
      !AUSTENITIC.test(input.material.grade ?? '');
    return {
      machineKind,
      setups: Array.from({ length: count }, (_, i) =>
        chosen(i + 1, magnetic ? 'G1' : 'G2', { notes: i === 0 ? notes : [] }),
      ),
    };
  }

  return {
    machineKind,
    setups: Array.from({ length: count }, (_, i) =>
      chosen(i + 1, machineKind === 'gear_machine' ? 'X1' : 'X2'),
    ),
  };
}
