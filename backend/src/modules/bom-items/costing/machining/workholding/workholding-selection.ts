/**
 * The workholder a machined part is held in, for each of its setups on one machine.
 *
 * Chosen from the raw material's form and the part (the project owner's decision of 2026-12-02). The rules are rows of the staged
 * table tblWorkholdingRules (memory/machining/tooling, migration 1188): each names the workholder (a row of the reference export's own
 * install tables where it has one), the item it charges and where the rule is from. This module decides which rule a setup falls
 * under; what the rule then says (the holder, its install time, its source) is read from the tables, never stated here.
 *
 * A vise, a chuck, a collet chuck, table clamps and a magnetic chuck belong to the machine: they add no money, only the install
 * time the reference export gives them. The items made for the one part are charged elsewhere (workholding-tooling): soft jaws,
 * a mandrel, a dedicated fixture, a gear machine's fixture. Nothing here costs anything.
 *
 * A setup whose rule is not on file is returned as not chosen, with the reason: the selection never throws and never guesses.
 */

/** A row of tblWorkholdingRules. */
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

/** A row of the reference export's install tables (tblInstallingMillingWorkholders, tblInstallingTurningWorkholders). */
export interface WorkholderInstall { Name: string; 'Install And Remove Time (min)': number }

export interface WorkholdingReference {
  rules: readonly WorkholdingRule[];
  /** The install tables, by table name. */
  installs: Readonly<Record<string, readonly WorkholderInstall[]>>;
  /** The machining variable maxViseSize (mm): above it a piece is clamped to the table, not held in the vise. Null when not staged. */
  maxViseSizeMm: number | null;
  /** The cut-code families the reference export lists as ferromagnetic (memory/Secondary process/lookup/ferromagneticMaterials.csv). */
  ferromagneticFamilies: readonly number[];
}

export type WorkholdingMachineKind = 'mill' | 'lathe' | 'lathe_bar_fed' | 'surface_grinder' | 'gear_machine' | 'other';
export type ChargedWorkholdingItem = 'dedicated_fixture' | 'soft_jaws' | 'mandrel' | 'machine_record_fixture';

const MILLS = new Set(['3_axis_mill', '4_axis_mill', '5_axis_mill', 'drill_press', 'jig_bore', 'stock_prep_mill']);
const LATHES = new Set(['2_axis_lathe', '3_axis_lathe', 'stock_prep_lathe', 'machining_millturn']);
const BAR_FED_LATHES = new Set(['2_axis_bar_feed_lathe_with_sub_spindle', '3_axis_bar_feed_lathe_with_sub_spindle', 'simultaneous_turning']);
const SURFACE_GRINDERS = new Set(['reciprocating_surface_grinder', 'rotary_surface_grinder']);
const GEAR_MACHINES = new Set([
  'hob_machine', 'shaper', 'shaver', 'bevel_gear_cutting_machine', 'profile_gear_grinder', 'threaded_wheel_gear_grinder', 'spline_roller', 'broach',
]);

/** How a machine holds its work, by its class: the MachineKind of the rules. */
export function workholdingMachineKind(machineClass: string): WorkholdingMachineKind {
  if (MILLS.has(machineClass)) return 'mill';
  if (BAR_FED_LATHES.has(machineClass)) return 'lathe_bar_fed';
  if (LATHES.has(machineClass)) return 'lathe';
  if (SURFACE_GRINDERS.has(machineClass)) return 'surface_grinder';
  if (GEAR_MACHINES.has(machineClass)) return 'gear_machine';
  return 'other';
}

/** The widest bar a collet chuck takes (rule T1: "collets are best for parts 3 in or less in diameter"). */
export const COLLET_MAX_BAR_MM = 76.2;
/** A turned part longer than this many diameters is past the published support rule (rules T6 to T8 end at 12). */
const SUPPORT_RULE_ENDS_AT = 12;

export interface WorkholdingInput {
  machineClass: string;
  /** The piece the machine starts from: its form (stock-selection StockForm), its largest dimension, a bar's diameter, a tube's bore. */
  stock: { form: string; largestMm: number | null; barDiameterMm: number | null; tubeIdMm: number | null } | null;
  /** The piece is a casting, a forging or a pressing: the part is machined after another process made its shape. */
  nearNet: 'casting' | 'forging' | 'pressing' | null;
  /** How many times the part is set up on this machine (1: held once). */
  setups: number;
  /** A turned part's largest turned diameter and its length along the turning axis. */
  turned: { diameterMm: number; lengthMm: number } | null;
  /** The part's smallest wall is below the recommended minimum wall; null when the part's walls were not measured. */
  thinWall: boolean | null;
  /** The material as the reference keys it: its cut-code family, and its grade as named. */
  material: { cutCodeFamily: number | null; grade: string | null };
}

export interface ChosenWorkholder {
  /** 1 for the first setup. */
  setup: number;
  /** The rule the setup falls under (tblWorkholdingRules.Rule); null when none could be read. */
  rule: string | null;
  /** The workholder, as the rule names it; null when not chosen. */
  workholder: string | null;
  /** The reference install table the workholder is a row of, and its install-and-remove minutes; null for a holder that is the machine's own. */
  installTable: string | null;
  installMin: number | null;
  /** The items made for the one part that this setup needs. */
  chargedItems: ChargedWorkholdingItem[];
  /** What steadies a long turned part beside the chuck (rules T6 to T8); null when the rule has none or does not apply. */
  support: string | null;
  /** The rule's own condition, and where the rule is from. */
  condition: string | null;
  source: string | null;
  sourceUrl: string | null;
  /** What was not checked, or why nothing was chosen. */
  notes: string[];
}

export interface WorkholdingSelection { machineKind: WorkholdingMachineKind; setups: ChosenWorkholder[] }

const CHARGED: readonly string[] = ['dedicated_fixture', 'soft_jaws', 'mandrel', 'machine_record_fixture'];
const isCharged = (item: string | null): item is ChargedWorkholdingItem => item != null && CHARGED.includes(item);
const ROUND_FORMS = new Set(['round_bar', 'hex_bar', 'round_tube']);
const SQUARE_FORMS = new Set(['square_bar', 'rectangular_bar', 'plate', 'billet']);
/** Austenitic stainless steels are not magnetic (rule G1 excepts grades 304 and 316). */
const AUSTENITIC = /(^|[^0-9])(304|316)(L|H|LN|Ti)?([^0-9]|$)/i;

export function selectWorkholding(input: WorkholdingInput, reference: WorkholdingReference): WorkholdingSelection {
  const machineKind = workholdingMachineKind(input.machineClass);
  const ruleOf = (id: string) => reference.rules.find((r) => r.Rule === id) ?? null;
  const count = Math.max(1, Math.floor(input.setups));

  /** A setup held as a rule says, with the rule's holder, install time and source, and the notes of what was not checked. */
  const chosen = (setup: number, id: string, over: { items?: ChargedWorkholdingItem[]; support?: string | null; notes?: string[]; holderOf?: string } = {}): ChosenWorkholder => {
    const rule = ruleOf(id);
    const notes = [...(over.notes ?? [])];
    if (!rule) {
      return {
        setup, rule: null, workholder: null, installTable: null, installMin: null, chargedItems: [], support: null, condition: null, source: null, sourceUrl: null,
        notes: [...notes, `Not chosen: workholding rule ${id} is not on file (tblWorkholdingRules).`],
      };
    }
    // A rule that adds an item to another rule's holder (thin walls: soft jaws in the holder already chosen) names no holder of its own.
    const holder = over.holderOf ? ruleOf(over.holderOf) : rule;
    const installTable = holder?.InstallTable ?? null;
    const install = installTable ? (reference.installs[installTable] ?? []).find((w) => w.Name === holder?.Workholder) : undefined;
    if (installTable && !install) notes.push(`${holder?.Workholder ?? 'The workholder'} has no row in ${installTable}: its install time is not known.`);
    const items = [...new Set([...(isCharged(rule.ChargedItem) ? [rule.ChargedItem] : []), ...(over.items ?? [])])];
    return {
      setup, rule: rule.Rule, workholder: holder?.Workholder ?? null, installTable, installMin: install ? install['Install And Remove Time (min)'] : null,
      chargedItems: items, support: over.support ?? null, condition: rule.Condition, source: rule.Source, sourceUrl: rule.SourceUrl, notes,
    };
  };

  if (machineKind === 'mill') {
    const notes: string[] = [];
    let id: string;
    if (input.nearNet) id = 'M4';
    else if (input.stock && ROUND_FORMS.has(input.stock.form)) id = 'M3';
    else {
      const largest = input.stock?.largestMm ?? null;
      if (largest == null) notes.push('The piece\'s size is not on file: it was not checked against the vise limit (maxViseSize).');
      if (reference.maxViseSizeMm == null) notes.push('The vise limit (maxViseSize) is not staged: the piece was not checked against it.');
      id = largest != null && reference.maxViseSizeMm != null && largest > reference.maxViseSizeMm ? 'M2' : 'M1';
    }
    if (input.thinWall == null) notes.push('The part\'s walls were not measured: thin walls were not checked.');
    // Soft jaws are a vise's: a thin-walled piece clamped to the table has no jaws to make soft, and a fixture locates its blank itself.
    const inVise = id === 'M1' || id === 'M3';
    if (input.thinWall && id === 'M2') notes.push('The part has thin walls, and it is clamped to the table: there are no jaws to make soft (rule M5 is for a piece held in the vise).');
    return {
      machineKind,
      setups: Array.from({ length: count }, (_, i) => {
        // A cast or forged blank is located on other faces in each setup: a fixture for each. Soft jaws are made once, for the part.
        if (inVise && input.thinWall && i === 0) return chosen(i + 1, 'M5', { holderOf: id, notes });
        return chosen(i + 1, id, { notes: i === 0 ? notes : [] });
      }),
    };
  }

  if (machineKind === 'lathe' || machineKind === 'lathe_bar_fed') {
    const notes: string[] = [];
    let id: string;
    const bar = input.stock?.barDiameterMm ?? null;
    if (input.stock?.tubeIdMm != null || input.thinWall) id = 'T5';
    else if (machineKind === 'lathe_bar_fed' && bar != null && bar <= COLLET_MAX_BAR_MM) id = 'T1';
    else if (input.stock && SQUARE_FORMS.has(input.stock.form)) id = 'T3';
    else id = 'T2';
    if (machineKind === 'lathe_bar_fed' && bar == null) notes.push('The bar\'s diameter is not on file: it was not checked against the collet chuck\'s limit.');
    if (input.thinWall == null && input.stock?.tubeIdMm == null) notes.push('The part\'s walls were not measured: thin walls were not checked.');

    // What steadies a long part beside the chuck: by its length over its diameter (rules T6 to T8).
    let support: string | null = null;
    const supportNotes: string[] = [];
    if (input.turned && input.turned.diameterMm > 0) {
      const ratio = input.turned.lengthMm / input.turned.diameterMm;
      const supportRule = ruleOf(ratio < 3 ? 'T6' : ratio <= 6 ? 'T7' : 'T8');
      if (ratio > SUPPORT_RULE_ENDS_AT) supportNotes.push(`The part is ${ratio.toFixed(1)} diameters long: past the published support rule, which ends at ${SUPPORT_RULE_ENDS_AT}.`);
      else if (!supportRule) supportNotes.push('The support rules (T6 to T8) are not on file: the part\'s length over its diameter was not checked.');
      else support = supportRule.Support === 'none' ? null : supportRule.Support;
    } else supportNotes.push('The turned diameter and length are not on file: the part\'s support was not checked.');

    return {
      machineKind,
      setups: Array.from({ length: count }, (_, i) => (i === 0
        ? chosen(1, id, { support, notes: [...notes, ...supportNotes] })
        // Turned round and held again on a diameter already finished: soft jaws bored to it.
        : chosen(i + 1, 'T4', { support }))),
    };
  }

  if (machineKind === 'surface_grinder') {
    const family = input.material.cutCodeFamily;
    const notes = family == null ? ['The material\'s cut-code family is not on file: it was not checked against the ferromagnetic list.'] : [];
    const magnetic = family != null && reference.ferromagneticFamilies.includes(family) && !AUSTENITIC.test(input.material.grade ?? '');
    return { machineKind, setups: Array.from({ length: count }, (_, i) => chosen(i + 1, magnetic ? 'G1' : 'G2', { notes: i === 0 ? notes : [] })) };
  }

  return { machineKind, setups: Array.from({ length: count }, (_, i) => chosen(i + 1, machineKind === 'gear_machine' ? 'X1' : 'X2')) };
}
