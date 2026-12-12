/**
 * Which cutting tool each machining calculator's time is cut with, and how many of its minutes are in cut.
 *
 * Tool wear is costed by the minutes a tool cuts (the project owner's decision of 2026-12-02). A timing calculator's cycle time also
 * holds the approach, the return stroke and whole-second rounding, so each entry states the minutes in cut as an expression over the
 * calculator's own inputs and results (the names in braces are its fields): the travel through the material over the feed. The tool is
 * the one the calculator's cutting data is for: the workbook times holes with high speed steel drills, reamers and taps, turning with
 * carbide inserts and milling with carbide end mills; the reference-timed operations name their tool on their own table. `table` is the
 * reference table that states that tool's life (and, where it has one, the cost of one life); the price is otherwise read from the
 * researched price table (tool-price.ts).
 */
/** A cutting tool, as its wear is costed: what it is, and where its life and the cost of one life are stated. */
export interface ToolSpec {
  /** The tool type, as the reference export's tool list names it (or as tblToolPrice does for a type that list has no name for). */
  toolType: string | null;
  /** The series the cut is timed with; null when the series is the matched row's own (boring bars differ by diameter). */
  toolSeries: string | null;
  construction?: 'Solid' | 'Insert-Based';
  /**
   * The tool's construction is its reference row's at its size, and its price is read for that construction: a carbide drill is solid
   * below 20 mm and carries inserts from there (tblDrilling), so a small one is never priced as an insert.
   */
  constructionOfRow?: true;
  /** The reference table stating the tool's life; null when the reference export has none for this tool. */
  table: string | null;
  /** The table stating the cost of one life, when it is not `table` (a threading insert: life on one table, cost on another). */
  costTable?: string;
  cutType?: string;
  /**
   * The size is the hole's, not the tool's, and a hole wider than the largest such tool on file is started with that largest one
   * (a centre drill only starts the hole: it is never as wide as a large hole). The tool is then the largest listed, and the result says so.
   */
  largestStartsWider?: boolean;
  /** The Tool Wear calculator the wear is computed by (one per tool family, so a part's own value for one tool is that tool's alone). */
  wearCalculator: string;
}

export interface ToolWearOperation extends ToolSpec {
  /** The timing calculator's field that is the tool's size; null for a tool priced for any size. */
  sizeField: string | null;
  /** The tool is the material's own end mill (tblMillingFinishing), for a calculator that is timed by a rate and carries no cutter of its own (Bulk Milling). */
  standardEndMill?: true;
  /**
   * The timing calculator's field that counts the inserts the cutter carries (a face mill's teeth). They cut together and wear together,
   * so one life of the cutter is one edge of each: the count multiplies a price that is one insert's (tblToolPrice). Absent for a tool
   * with one cutting insert and for a solid tool.
   */
  insertsField?: string;
  /** Minutes in cut, over the timing calculator's fields. */
  cutMinutes: string;
}

export const TOOL_WEAR_CALCULATOR = 'Machining - Tool Wear';
const wear = (family: string) => `${TOOL_WEAR_CALCULATOR} (${family})`;

const ALL_CUTTING = '{Cycle Time} / 60';
const HSS_DRILL = { toolType: 'Straight Drill', toolSeries: 'Virtual Twist Drill, High Speed Steel', construction: 'Solid', table: null, wearCalculator: wear('Twist Drill') } as const;
const TURNING_INSERT = { toolType: 'Turning Insert', toolSeries: 'Virtual Turning Insert', table: 'tblGeneralTurning', sizeField: null, wearCalculator: wear('Turning Insert') } as const;
const END_MILL = { toolType: 'Flat End Mill', toolSeries: 'Virtual Flat End Mill, Carbide', construction: 'Solid', table: 'tblMilling', wearCalculator: wear('End Mill') } as const;
const BALL_MILL = { toolType: 'Ball End Mill', toolSeries: 'Virtual Ball End Mill, Carbide', construction: 'Solid', table: 'tblMilling', sizeField: 'Cutter Diameter', wearCalculator: wear('Ball End Mill') } as const;
const CENTER_DRILL = { toolType: 'Center Drill', toolSeries: 'Center Drill, High Speed Steel', construction: 'Solid', table: null, largestStartsWider: true, wearCalculator: wear('Center Drill') } as const;
const REAMER = { toolType: 'Ream', toolSeries: 'Virtual Ream, High Speed Steel', table: 'tblReaming', wearCalculator: wear('Reamer') } as const;
const TAP = { toolType: 'Tap', toolSeries: 'Virtual Tap, High Speed Steel', table: 'tblTapping', wearCalculator: wear('Tap') } as const;
// The reference's own dovetail mill: one tool life, its cost by head diameter (tblDovetailToolParameters). No Tool Wear calculator is
// named for it: its wear runs on the family's plain one.
const DOVETAIL_MILL = { toolType: 'Dovetail Mill', toolSeries: 'Virtual Dovetail Mill, Uncoated', construction: 'Solid', table: 'tblDovetailToolParameters', cutType: 'Finish Dovetail Milling', wearCalculator: TOOL_WEAR_CALCULATOR } as const;
const FINE_BORE = { toolType: 'Finish Bore', toolSeries: null, table: 'tblBoringV2', cutType: 'Finish Boring', wearCalculator: wear('Boring Bar') } as const;
const GROOVING_INSERT = { toolType: 'Grooving Insert', toolSeries: 'Virtual Grooving Insert', table: 'tblGrooving', wearCalculator: wear('Grooving Insert') } as const;
const THREADING_INSERT = { toolType: 'Thread Chaser Insert', toolSeries: 'Virtual Thread Chaser Insert', table: 'tblThreadChaserInsert', costTable: 'tblThreadInsert', wearCalculator: wear('Threading Insert') } as const;
const FACE_MILL = { toolType: 'Face Mill', toolSeries: 'Virtual Face Mill, Carbide', construction: 'Insert-Based', table: 'tblMilling', wearCalculator: wear('Face Mill') } as const;
// The reference's own carbide drill: one tool life and its cost by diameter, solid to 19.9 mm and with inserts from 20 mm (tblDrilling).
const CARBIDE_DRILL = { toolType: 'Straight Drill', toolSeries: 'Virtual Drill, Carbide', constructionOfRow: true, table: 'tblDrilling', wearCalculator: wear('Twist Drill') } as const;
const PER_TOOTH = '({Feed per Tooth} * {Teeth} * {Spindle Speed})';
const BORING_CUT_MINUTES = '{Bores} * {Bore Length} / {Feed} * ({Rough Passes} / {Rough Spindle Speed} + 1 / {Finish Spindle Speed})';

/** By timing calculator name. */
export const TOOL_WEAR_OPERATIONS: Readonly<Record<string, ToolWearOperation>> = {
  // Hole making: the workbook's drilling, reaming and tapping data are for high speed steel tools (tblDrillReamData, tblHssHoleSpeeds).
  'Machining - Drilling': { ...HSS_DRILL, sizeField: 'Hole Diameter', cutMinutes: '{Holes} * {Hole Depth} / ({Feed} * {Spindle Speed})' },
  'Machining - Drill Press': { ...HSS_DRILL, sizeField: 'Hole Diameter', cutMinutes: '{Holes} * {Hole Depth} / ({Feed} * {Spindle Speed})' },
  'Machining - Step Drilling': { ...HSS_DRILL, sizeField: 'Step Diameter', cutMinutes: '{Holes} * {Step Depth} / ({Feed} * {Spindle Speed})' },
  'Machining - Center Drilling': { ...CENTER_DRILL, sizeField: 'Hole Diameter', cutMinutes: '{Holes} * {Spot Depth} / ({Feed} * {Spindle Speed})' },
  'Machining - Countersinking': {
    toolType: 'Countersink', toolSeries: 'Countersink 90 deg, High Speed Steel', construction: 'Solid', table: null, sizeField: 'Countersink Diameter',
    cutMinutes: '{Holes} * {Countersink Depth} / ({Feed} * {Spindle Speed})', wearCalculator: wear('Countersink'),
  },
  'Machining - Reaming': { ...REAMER, sizeField: 'Hole Diameter', cutMinutes: '{Holes} * {Hole Depth} / ({Feed} * {Spindle Speed})' },
  // The tap cuts on its way in; the way out is the same thread, not a cut.
  'Machining - Rigid Tapping': { ...TAP, sizeField: null, cutMinutes: '{Threads} * {Thread Depth} / ({Thread Pitch} * {Spindle Speed})' },
  'Machining - Gun Drilling': { toolType: 'Gun Drill', toolSeries: 'Virtual Gun Drill', table: 'tblGunDrilling', sizeField: 'Hole Diameter', cutMinutes: ALL_CUTTING, wearCalculator: wear('Gun Drill') },
  'Machining - Deep Bore': { toolType: 'Deep Bore Drill', toolSeries: 'Virtual Deep Bore Drill, Carbide', table: 'deep_bore_drill_lookup', sizeField: 'Hole Diameter', cutMinutes: ALL_CUTTING, wearCalculator: wear('Deep Bore Drill') },
  'Machining - Jig Boring': { ...FINE_BORE, sizeField: 'Hole Diameter', cutMinutes: ALL_CUTTING },

  // Turning: the workbook's turning conditions are read at their carbide rows, and a bore is turned with the same inserts (tblTurningConditions).
  'Machining - Rough Turning': { ...TURNING_INSERT, cutMinutes: '{Turned Length} / ({Rough Feed} * {Spindle Speed}) * {Rough Passes}' },
  'Machining - Stock Prep Lathe': { ...TURNING_INSERT, cutMinutes: '{Turned Length} / ({Rough Feed} * {Spindle Speed}) * {Rough Passes}' },
  'Machining - Finish Turning': { ...TURNING_INSERT, cutMinutes: '{Turned Length} / ({Finish Feed} * {Spindle Speed})' },
  // Each end: its roughing passes at the roughing feed, and the one finishing pass.
  'Machining - End Facing': {
    ...TURNING_INSERT,
    cutMinutes: '{Faces} * {Length of Cut} * ({Rough Passes} / ({Rough Feed} * {Rough Spindle Speed}) + 1 / ({Finish Feed} * {Finish Spindle Speed}))',
  },
  // Each bore: its roughing passes at the roughing speed, and the one finishing pass.
  'Machining - Internal Boring': { ...TURNING_INSERT, cutMinutes: BORING_CUT_MINUTES },
  'Machining - Boring': { ...TURNING_INSERT, cutMinutes: BORING_CUT_MINUTES },
  'Machining - Parting': {
    toolType: 'Partoff Insert', toolSeries: 'Virtual Partoff Insert', table: 'tblVirtualPartoffInsertCutData', sizeField: null,
    cutMinutes: '{Cut Depth} / ({Feed} * {Spindle Speed})', wearCalculator: wear('Parting Insert'),
  },
  'Machining - Plunging': { ...GROOVING_INSERT, sizeField: null, cutMinutes: '{Grooves} * {Plunges} * {Groove Depth} / ({Feed} * {Spindle Speed})' },
  'Machining - Thread Turning': { ...THREADING_INSERT, sizeField: null, cutMinutes: '{Threads} * {Thread Length} / ({Pitch} * {Spindle Speed}) * {Passes}' },

  // Milling: the workbook's milling conditions are a carbide end mill's; a face is milled with an insert face mill.
  'Machining - Facing': {
    ...FACE_MILL, sizeField: null, insertsField: 'Teeth',
    cutMinutes: `{Faces} * {Face Length} / ${PER_TOOTH} * {Width Passes} * {Depth Passes}`,
  },
  'Machining - Rough Milling': { ...END_MILL, sizeField: 'Cutter Diameter', cutMinutes: `{Cuts} * {Cut Length} / ${PER_TOOTH} * {Width Passes} * {Depth Passes}` },
  // Bulk milling cuts at a removal rate: the cutter is the material's end mill, and it cuts for the whole of the operation's time.
  'Machining - Bulk Milling': { ...END_MILL, sizeField: null, standardEndMill: true, cutMinutes: ALL_CUTTING },
  'Machining - Slot Milling': { ...END_MILL, sizeField: 'Cutter Diameter', cutMinutes: `{Slots} * {Slot Length} / ${PER_TOOTH} * {Depth Passes} * {Width Passes}` },
  'Machining - Plunge Milling': { ...END_MILL, sizeField: 'Cutter Diameter', cutMinutes: `{Slots} * {Plunges} * {Width Passes} * {Slot Depth} / ${PER_TOOTH}` },
  'Machining - Fine Finish Milling': { ...END_MILL, sizeField: 'Tool Diameter', cutMinutes: ALL_CUTTING },
  'Machining - Contouring': { ...END_MILL, sizeField: 'Tool Diameter', cutMinutes: ALL_CUTTING },
  'Machining - Perimeter Milling': { ...END_MILL, sizeField: 'Tool Diameter', cutMinutes: ALL_CUTTING },
  'Machining - Obround Slot Milling': { ...END_MILL, sizeField: 'Keyway Width', cutMinutes: ALL_CUTTING },
  'Machining - Groove Milling': { ...BALL_MILL, cutMinutes: `{Grooves} * {Path Length} / ${PER_TOOTH}` },
  'Machining - Concave Fillet Milling': { ...BALL_MILL, cutMinutes: `{Fillets} * {Path Length} / ${PER_TOOTH}` },
  'Machining - Chamfering': {
    toolType: 'Corner Chamfering Mill', toolSeries: 'Virtual Corner Chamfering Mill', table: 'tblChamfering', sizeField: null,
    cutMinutes: `{Edges} * {Edge Length} / ${PER_TOOTH}`, wearCalculator: wear('Chamfer Mill'),
  },
  'Machining - Filleting': {
    toolType: 'Corner Rounding Mill', toolSeries: 'Virtual Corner Rounding Mill', table: 'tblCornerRoundingMill', sizeField: null,
    cutMinutes: `{Edges} * {Edge Length} / ${PER_TOOTH}`, wearCalculator: wear('Corner Rounding Mill'),
  },

  // Reference-timed processes: the tool is the one their own table names.
  'Machining - Hobbing': { toolType: 'Hob', toolSeries: 'Virtual Hob, HSS', table: 'tblHobbing', sizeField: null, cutMinutes: ALL_CUTTING, wearCalculator: wear('Hob') },
  'Machining - Straight Bevel Gear Cutting': { toolType: 'Bevel Gear Cutter', toolSeries: 'Virtual Bevel Gear Cutter', table: 'tblStraightBevelGearCutting', sizeField: 'Cutter Diameter', cutMinutes: ALL_CUTTING, wearCalculator: wear('Bevel Gear Cutter') },
  'Machining - Spiral Bevel Gear Cutting': { toolType: 'Bevel Gear Cutter', toolSeries: 'Virtual Bevel Gear Cutter', table: 'tblSpiralBevelGearCutting', sizeField: 'Cutter Diameter', cutMinutes: ALL_CUTTING, wearCalculator: wear('Bevel Gear Cutter') },
  'Machining - Rotary Broaching': { toolType: 'Rotary Broach', toolSeries: 'Virtual Rotary Broach, HSS', table: 'tblRotaryBroaching', sizeField: null, cutMinutes: ALL_CUTTING, wearCalculator: wear('Rotary Broach') },
  // The wire is priced by the minute it cuts (tblWireEDMing ToolLifeCostUSDPerMin).
  'Machining - Wire EDM': { toolType: 'EDM Wire', toolSeries: null, table: 'tblWireEDMing', sizeField: null, cutMinutes: ALL_CUTTING, wearCalculator: wear('EDM Wire') },
  // The deburring tool is the one the line is timed with (the variables' default deburr tool types): the caller names it.
  'Machining - Deburring': { toolType: null, toolSeries: null, table: 'tblDeburring', sizeField: null, cutMinutes: ALL_CUTTING, wearCalculator: wear('Deburring Tool') },
  'Machining - Automated Deburring': { toolType: null, toolSeries: null, table: 'tblDeburring', sizeField: null, cutMinutes: ALL_CUTTING, wearCalculator: wear('Deburring Tool') },
};

/**
 * The tool a generated CAM program cuts with, by the kind its planner gives it (cad-engine cam/generate.py Tool.kind, cam/turning.py
 * Emitter.op `kind`): a CAM-timed line's wear is its programs' own tools', each for the minutes it is at feed (user ask 2026-12-12).
 *
 * The planners' cutting data are for solid carbide end mills, carbide drills, an indexable face mill, machine taps and carbide turning
 * inserts (their headers), so each kind is that tool, with the same life and price sources a calculator's tool has. An undercut
 * groove's dovetail mill is the reference's own (cam/undercut_groove.py). A bore is turned
 * with the turning insert, as the calculators cost it. `sized`: the tool is priced by its diameter. `insertsAreTeeth`: where its price
 * is one insert's, one life is an edge of each tooth (a face mill's inserts; an indexable drill's centre and periphery inserts).
 * null: no tool life is on file for the tool (NO_TOOL_DATA), and its wear stays the figure its calculator states.
 */
export interface CamToolSpec extends ToolSpec { sized: boolean; insertsAreTeeth?: true }
const camTool = (tool: ToolSpec, sized: boolean, insertsAreTeeth?: true): CamToolSpec => ({ ...tool, sized, ...(insertsAreTeeth ? { insertsAreTeeth } : {}) });
export const CAM_TOOLS: Readonly<Record<string, CamToolSpec | null>> = {
  face: camTool(FACE_MILL, false, true),
  end: camTool(END_MILL, true),
  finish: camTool(END_MILL, true),
  ball: camTool(BALL_MILL, true),
  dovetail: camTool(DOVETAIL_MILL, true),
  spot: camTool(CENTER_DRILL, true),
  drill: camTool(CARBIDE_DRILL, true, true),
  tap: camTool(TAP, false),
  ream: camTool(REAMER, true),
  bore: camTool(FINE_BORE, true),
  turning: camTool(TURNING_INSERT, false),
  boring: camTool(TURNING_INSERT, false),
  grooving: camTool(GROOVING_INSERT, false),
  threading: camTool(THREADING_INSERT, false),
  knurling: null,
};
const CAM_TOOL_SPECS = Object.values(CAM_TOOLS).filter((t): t is CamToolSpec => t != null);

/** Calculators that time no cutting tool of their own: handling, setups, inspection, chemical milling, forming, and the station sums whose tools are their operations'. */
export const NO_CUTTING_TOOL: readonly string[] = [
  'Machining - Milling', 'Machining - Stock Prep Mill', 'Machining - Part Setup', 'Machining - Secondary Setup', 'Machining - Index Transfer',
  'Machining - Inspection', 'Machining - RM Composition Analysis', 'Machining - Bench Operation', 'Machining - Mask Cure', 'Machining - Scribe',
  'Machining - Etch Cell', 'Machining - DeMask', 'Machining - Spline Rolling',
];

/** Calculators whose tool wears but cannot be costed from the data on file, each with what is missing. */
export const NO_TOOL_DATA: Readonly<Record<string, string>> = {
  'Machining - Knurling': 'no tool life is published for a knurling wheel (its price is on file, tblToolPrice)',
  'Machining - Routering': 'no tool life is on file for a router bit, and the operation states no cutter size (its price is on file, tblToolPrice)',
  'Machining - Keyway Broaching': 'the keyway broach tables state no tool life and no cost',
  'Machining - Shaping': 'tblShaping states no tool life and no cost for the shaper cutter',
  'Machining - Shaving': 'tblShaving states no tool life and no cost for the shaving cutter',
  'Machining - Cylindrical Grinding': 'no grinding wheel price or wheel life is on file (tblGrinding states the dressing life only)',
  'Machining - Internal Grinding': 'no grinding wheel price or wheel life is on file (tblGrinding states the dressing life only)',
  'Machining - Jig Grind': 'no grinding wheel price or wheel life is on file (tblGrinding states the dressing life only)',
  'Machining - Surface Grinding': 'no grinding wheel price or wheel life is on file (tblGrinding states the dressing life only)',
  'Machining - Rotary Surface Grinding': 'no grinding wheel price or wheel life is on file (tblGrinding states the dressing life only)',
  'Machining - Profile Gear Grinding': 'no gear grinding wheel price or life is on file',
  'Machining - Threaded Wheel Gear Grinding': 'no gear grinding wheel price or life is on file',
};

/** The Tool Wear calculators the operations name, each once. */
export const TOOL_WEAR_CALCULATORS: readonly string[] = [...new Set([...Object.values(TOOL_WEAR_OPERATIONS), ...CAM_TOOL_SPECS].map((o) => o.wearCalculator))];

/** The reference tables the tool rows are read from. */
export const TOOL_WEAR_TABLES: readonly string[] = [...new Set([...Object.values(TOOL_WEAR_OPERATIONS), ...CAM_TOOL_SPECS].flatMap((o) => [o.table, o.costTable]).filter((t): t is string => !!t))];
