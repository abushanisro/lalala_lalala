// Machining tool wear, costed by the minutes a tool cuts (the project owner's decision of 2026-12-02): worked examples on the reference
// data as the database holds it. Minutes in cut come from the operation's own timing run; the tool life and the cost of one life from
// the reference table's row for the tool, else the researched price table; each tool life used also stands the machine for the time to
// replace the worn tool. The library is not wired into any engine yet: these are the figures it will give when it is.
import { realToolWearReference } from './tool-wear-reference';
import { runMachiningCalculator } from '../../../../../../modules/bom-items/costing/machining/calculators/machining-calculator';
import { specAsCalculators } from '../../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import { machiningMaterialKey } from '../../../../../../modules/bom-items/costing/machining/tooling/material-key';
import { findToolPrice, oneToolLife } from '../../../../../../modules/bom-items/costing/machining/tooling/tool-price';
import { matchToolRow } from '../../../../../../modules/bom-items/costing/machining/tooling/tool-row-match';
import { toolCandidates, toolHolder } from '../../../../../../modules/bom-items/costing/machining/tooling/tool-selection';
import { camToolWearOf, minutesInCut, toolWearOf, toolWearTotal, type CamToolCut, type ToolWearContext } from '../../../../../../modules/bom-items/costing/machining/tooling/tool-wear';
import { specToolWearCalculators } from '../../../../../../modules/bom-items/costing/machining/tooling/tool-wear-calculators';
import { TOOL_WEAR_OPERATIONS } from '../../../../../../modules/bom-items/costing/machining/tooling/tool-wear-operations';
import { sourceGaps } from '../../source-ref-guard';

import type { MaterialClass } from '../../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';

/** A value the example needs to be there. */
function must<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('the worked example expects a value here');
  return value;
}

const TIMING = specAsCalculators();
const REFERENCE = realToolWearReference();
const RATE_USD = 80;

/** An operation timed by its own stored calculator, every input given. */
function timed(operation: string, values: Record<string, number>) {
  const run = runMachiningCalculator(TIMING, operation, Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { value: v, source: 'worked example' }])));
  expect(run.missing).toEqual([]);
  return run;
}

const context = (matClass: MaterialClass, over: Partial<ToolWearContext> = {}): ToolWearContext => ({
  reference: REFERENCE, calculators: specToolWearCalculators(), material: machiningMaterialKey(matClass), location: 'USA', inrToUsd: 0.012,
  machine: { id: 'mhr-1', name: 'Haas ST-20', machineClass: '2_axis_lathe', wornToolChangeSec: 60, rateUsdPerHr: RATE_USD },
  ...over,
});

const ROUGH_TURNING = { 'Turned Diameter': 40, 'Turned Length': 100, 'Bar Diameter': 50, 'Rough Speed Min': 100, 'Rough Speed Max': 200, 'Rough Feed Min': 0.2, 'Rough Feed Max': 0.4, 'Max Spindle Speed': 4000 };
// Today's timing calculators still carry the workbook's tool price over a life in parts (tblCuttingToolCost): the wiring retires those fields.
const DRILLING = { 'Hole Diameter': 10, 'Hole Depth': 25, Holes: 4, 'Speed Min': 20, 'Speed Max': 30, Feed: 0.2, 'Max Spindle Speed': 6000, 'Tool Price': 624.8, 'Tool Life': 600 };
const ROUGH_MILLING = { 'Cut Length': 80, 'Cut Width': 30, 'Cut Depth': 6, Cuts: 2, 'Cutter Diameter': 10, 'Standard Cutter Diameter': 10, Teeth: 4, 'Speed Min': 80, 'Speed Max': 120, 'Feed per Tooth Min': 0.03, 'Feed per Tooth Max': 0.06, 'Max Spindle Speed': 8000, 'Tool Price': 1337.5, 'Tool Life': 1000 };
const FACING = { 'Face Length': 120, 'Face Width': 80, 'Stock Depth': 2, Faces: 1, 'Speed Min': 100, 'Speed Max': 150, 'Feed per Tooth Min': 0.1, 'Feed per Tooth Max': 0.2, 'Max Spindle Speed': 8000 };
const TAPPING = { 'Thread Diameter': 6, 'Thread Depth': 12, Threads: 4, 'Thread Pitch': 1, 'Speed Min': 6, 'Speed Max': 10, 'Max Spindle Speed': 3000 };

describe('minutes in cut', () => {
  it('is the travel through the material over the feed: no approach, no return stroke, no rounding up', () => {
    const run = timed('Rough Turning', ROUGH_TURNING);
    // v = 100 + 0.3 x 100 = 130 m/min; f = 0.2 + 0.3 x 0.2 = 0.26 mm/rev; n = 130 000 / (pi x 50); passes = ceil((50 - 41) / 4) = 3
    const rpm = 130000 / (Math.PI * 50);
    const cut = 100 / (0.26 * rpm) * 3;
    expect(minutesInCut(run, TOOL_WEAR_OPERATIONS['Machining - Rough Turning'].cutMinutes)).toBeCloseTo(cut, 10);
    // the cycle time also holds the 10 mm approach of each pass and is rounded up to whole seconds
    expect(must(run.sec) / 60).toBeGreaterThan(cut);
  });

  it('counts a tap on its way in only, and every hole of a pattern', () => {
    const run = timed('Tapping', TAPPING);
    const rpm = 7.2 * 1000 / (Math.PI * 6);
    expect(minutesInCut(run, TOOL_WEAR_OPERATIONS['Machining - Rigid Tapping'].cutMinutes)).toBeCloseTo(4 * 12 / (1 * rpm), 10);
  });

  it('reads the values a run was timed with, which a response or a saved line never carries', () => {
    const run = timed('Drilling', DRILLING);
    expect(run.inputs?.['Hole Diameter']).toBe(10);
    expect(Object.keys(run)).not.toContain('inputs');
    expect(JSON.stringify(run)).not.toContain('"inputs"');
    expect({ ...run }.inputs).toBeUndefined();
  });

  it('is unknown for a run that lacks a field the expression names', () => {
    expect(minutesInCut({ inputs: { Holes: 4 }, outputs: {} }, '{Holes} * {Hole Depth} / ({Feed} * {Spindle Speed})')).toBeNull();
  });
});

describe('tool wear of one operation', () => {
  it('turning: the reference table\'s own insert, 35 minutes a cutting edge at 6 USD (tblGeneralTurning)', () => {
    const run = timed('Rough Turning', ROUGH_TURNING);
    const use = must(toolWearOf({ calculator: 'Machining - Rough Turning', operation: 'Rough Turning', run }, context('mild_steel')));
    const cut = 100 / (0.26 * (130000 / (Math.PI * 50))) * 3;
    expect(use.notCosted).toBeUndefined();
    expect(use).toMatchObject({ toolType: 'Turning Insert', toolSeries: 'Virtual Turning Insert', toolMaterial: 'Carbide', toolLifeMin: 35, toolLifeCostUsd: 6, priceBasis: 'reference' });
    expect(use.minutesInCut).toBeCloseTo(cut, 10);
    expect(use.livesPerPart).toBeCloseTo(cut / 35, 10);
    expect(use.wearCostUsd).toBeCloseTo(cut / 35 * 6, 10);
    // each life used stands the machine 60 s (its own time to replace a worn tool), at its rate
    expect(use.changeSecPerPart).toBeCloseTo(cut / 35 * 60, 10);
    expect(use.changeCostUsd).toBeCloseTo(cut / 35 * 60 / 3600 * RATE_USD, 10);
    expect(use.priceSource).toContain('tblGeneralTurning');
  });

  it('reads the row of the part\'s own cut code when its material record has one, and of the class\'s family when it has none', () => {
    const rows = REFERENCE.tables.tblReaming;
    const want = { toolType: 'Ream', toolSeries: 'Virtual Ream, High Speed Steel', diameterMm: 10 };
    const own = matchToolRow('tblReaming', rows, machiningMaterialKey('stainless', { materialName: 'Stainless Steel, AISI 304', cutCode: 5.21, hardness: 180, hardnessSystem: 'Brinell' }), want);
    expect(own).toMatchObject({ rung: 'cut_code' });
    expect(own.row).toMatchObject({ cutCode: 5.21, toolLifeMin: 15, toolLifeCostUsd: 6 });
    const byClass = matchToolRow('tblReaming', rows, machiningMaterialKey('stainless'), want);
    expect(byClass.rung).toBe('family_hardness');
    expect(Math.trunc(must(must(byClass.row).cutCode))).toBe(5);
    // a record with a code but no Brinell hardness keeps its own code and takes the class's hardness
    expect(machiningMaterialKey('stainless', { cutCode: 5.21, hardness: 85, hardnessSystem: 'Rockwell B' })).toMatchObject({ cutCode: 5.21, hardnessHb: 275, families: [5], basis: 'material_record' });
    expect(machiningMaterialKey('titanium')).toMatchObject({ cutCode: null, hardnessHb: null, families: [23], basis: 'material_class' });
  });

  it('drilling: an HSS twist drill is not in the reference tables, so its price and its 45 minute life are the researched ones (tblToolPrice)', () => {
    const run = timed('Drilling', DRILLING);
    const use = must(toolWearOf({ calculator: 'Machining - Drilling', operation: 'Drilling', label: 'Ø10 x 4', featureIds: ['SimpleHole-through_d10.0_c4'], run }, context('mild_steel', { machine: { id: 'mhr-2', name: 'Haas VF-2', wornToolChangeSec: 60, rateUsdPerHr: RATE_USD } })));
    const cut = 4 * 25 / (0.2 * (23000 / (Math.PI * 10)));
    const price = must(findToolPrice(REFERENCE.prices, { region: 'USA', toolType: 'Straight Drill', toolSeries: 'Virtual Twist Drill, High Speed Steel', construction: 'Solid', diameterMm: 10 }));
    expect(price).toMatchObject({ Price: 4.95, ToolLifeMin: 45, ListedSizeMm: 10 });
    expect(use).toMatchObject({
      label: 'Ø10 x 4', featureIds: ['SimpleHole-through_d10.0_c4'], toolMaterial: 'High Speed Steel', diameterMm: 10, construction: 'Solid',
      toolLifeMin: 45, toolLifeCostUsd: 4.95, priceBasis: 'regional', holder: { type: 'Virtual Holder Standard', diameterMm: 28 },
    });
    expect(use.wearCostUsd).toBeCloseTo(cut / 45 * 4.95, 10);
    expect(use.priceSource).toContain('zoro.com');
  });

  it('milling: a solid carbide end mill takes the milling table\'s 83 minute life and a price with its three regrinds', () => {
    const run = timed('Rough Milling', ROUGH_MILLING);
    const use = must(toolWearOf({ calculator: 'Machining - Rough Milling', operation: 'Rough Milling', run }, context('aluminum')));
    // tblMilling holds no solid flat end mill row; every one of its rows states 83 minutes
    expect(REFERENCE.tables.tblMilling.every((r) => r.toolLifeMin === 83)).toBe(true);
    const price = must(findToolPrice(REFERENCE.prices, { region: 'USA', toolType: 'Flat End Mill', toolSeries: 'Virtual Flat End Mill, Carbide', construction: 'Solid', diameterMm: 10 }));
    expect(price).toMatchObject({ Price: 70.11, Regrinds: 3, RegrindPrice: 14.67, LivesPerTool: 1 });
    expect(oneToolLife(price)).toBeCloseTo((70.11 + 3 * 14.67) / 4, 10);
    expect(use).toMatchObject({ toolLifeMin: 83, priceBasis: 'regional', construction: 'Solid', diameterMm: 10 });
    expect(use.toolLifeCostUsd).toBeCloseTo(28.53, 10);
    expect(use.wearCostUsd).toBeCloseTo(must(use.minutesInCut) / 83 * 28.53, 10);
  });

  it('bulk milling: timed by a removal rate it names no cutter, so its wear is priced for the material\'s own end mill, for the whole time it cuts', () => {
    const run = timed('Bulk Milling', { 'Removed Volume': 26584, 'Material Removal Rate': 60000 });
    const use = must(toolWearOf({ calculator: 'Machining - Bulk Milling', operation: 'Bulk Milling', run }, context('aluminum', { standardEndMillMm: 10 })));
    expect(use.notCosted).toBeUndefined();
    expect(use).toMatchObject({ toolType: 'Flat End Mill', diameterMm: 10, toolLifeMin: 83 });
    expect(must(use.minutesInCut)).toBeCloseTo(must(run.sec) / 60, 10);
    expect(use.wearCostUsd).toBeGreaterThan(0);
    expect(use.notes?.join(' ')).toContain('names no cutter');
    // a material whose table has no end mill row is named, not guessed
    const none = must(toolWearOf({ calculator: 'Machining - Bulk Milling', operation: 'Bulk Milling', run }, context('aluminum', { standardEndMillMm: null })));
    expect(none).toMatchObject({ wearCostUsd: 0 });
    expect(none.notCosted).toContain('no end mill on file');
  });

  it('facing: a face mill wears all its inserts together, so one life of the cutter is one edge of each insert', () => {
    const run = timed('Facing', FACING);
    const use = must(toolWearOf({ calculator: 'Machining - Facing', operation: 'Facing', run }, context('mild_steel', { machine: { id: 'mhr-2', name: 'Haas VF-2', wornToolChangeSec: 60, rateUsdPerHr: RATE_USD } })));
    // the reference prices no face mill; the price table prices one SEKT 1204 insert, four cutting edges
    const price = must(findToolPrice(REFERENCE.prices, { region: 'USA', toolType: 'Face Mill', toolSeries: 'Virtual Face Mill, Carbide', construction: 'Insert-Based', diameterMm: null }));
    expect(price).toMatchObject({ Price: 13.29, LivesPerTool: 4 });
    expect(use).toMatchObject({ toolLifeMin: 83, priceBasis: 'regional', construction: 'Insert-Based' });
    expect(use.toolLifeCostUsd).toBeCloseTo(13.29 / 4, 10);
    // the workbook's face mill has 6 teeth (the Facing calculator's Teeth): six edges are used up in one life
    expect(run.inputs?.Teeth).toBe(6);
    expect(use.wearCostUsd).toBeCloseTo(must(use.minutesInCut) / 83 * (13.29 / 4) * 6, 10);
    expect(use.calculationTrace.find((step) => step.fieldName === 'Inserts in Cut')?.value).toBe(6);
    // a turning insert cuts alone: the count stays at the calculator's 1
    const turning = must(toolWearOf({ calculator: 'Machining - Rough Turning', operation: 'Rough Turning', run: timed('Rough Turning', ROUGH_TURNING) }, context('mild_steel', { location: 'India' })));
    expect(turning.calculationTrace.find((step) => step.fieldName === 'Inserts in Cut')?.value).toBe(1);
  });

  it('centre drilling: a hole wider than the largest centre drill is started with that one', () => {
    const spot = (holeMm: number) => must(toolWearOf(
      { calculator: 'Machining - Center Drilling', operation: 'Center Drilling', run: timed('Center Drilling', { 'Hole Diameter': holeMm, 'Spot Depth': 3, Holes: 2, 'Speed Min': 20, 'Speed Max': 30, Feed: 0.1, 'Max Spindle Speed': 6000 }) },
      context('mild_steel'),
    ));
    // a 6 mm hole: the centre drill of its own size band
    expect(spot(6)).toMatchObject({ diameterMm: 6, toolLifeMin: 45, toolLifeCostUsd: 12.1, notes: [] });
    // a 38 mm hole: no centre drill is that wide; the largest on file (#5, 11.1125 mm body) starts it
    const wide = spot(38);
    expect(wide).toMatchObject({ diameterMm: 11.1125, toolLifeMin: 45, toolLifeCostUsd: 12.2 });
    expect(wide.notCosted).toBeUndefined();
    expect(wide.notes).toEqual(['The Ø38 mm hole is started with the largest Center Drill on file (Ø11.1125 mm).']);
    // a drill is as wide as its hole: one wider than every drill on file has no price
    const drill = must(toolWearOf({ calculator: 'Machining - Drilling', operation: 'Drilling', run: timed('Drilling', { ...DRILLING, 'Hole Diameter': 60 }) }, context('mild_steel')));
    expect(drill.notCosted).toMatch(/no cost of one tool life/);
  });

  it('India reads its own price row first, and says so when it reads the USA figure', () => {
    const india = context('mild_steel', { location: 'India', inrToUsd: 0.012 });
    const turning = must(toolWearOf({ calculator: 'Machining - Rough Turning', operation: 'Rough Turning', run: timed('Rough Turning', ROUGH_TURNING) }, india));
    // a CNMG 120408 at Rs 952.20 before GST, four cutting edges, at the reference table's 35 minutes an edge
    expect(turning).toMatchObject({ priceBasis: 'regional', toolLifeMin: 35 });
    expect(turning.toolLifeCostUsd).toBeCloseTo(952.2 / 4 * 0.012, 10);
    expect(turning.notes).toEqual([]);
    // no Indian price is on file for a tap: the reference table's 6 USD, and the line is told
    const tapping = must(toolWearOf({ calculator: 'Machining - Rigid Tapping', operation: 'Tapping', run: timed('Tapping', TAPPING) }, india));
    expect(tapping).toMatchObject({ priceBasis: 'reference_converted', toolLifeMin: 15, toolLifeCostUsd: 6 });
    expect(tapping.notes).toEqual(['No India price is on file for the Tap: the USA figure is used, converted at the exchange rate.']);
    // with no rupee rate on file the Indian row cannot be read in dollars: the USA figure, said
    const noRate = must(toolWearOf({ calculator: 'Machining - Rough Turning', operation: 'Rough Turning', run: timed('Rough Turning', ROUGH_TURNING) }, { ...india, inrToUsd: null }));
    expect(noRate).toMatchObject({ priceBasis: 'reference_converted', toolLifeCostUsd: 6 });
    expect(noRate.notes[0]).toContain('no exchange rate is on file');
  });

  it('a table with no row for the material still prices the tool when every row says the same: the EDM wire, by the minute', () => {
    const run = timed('Wire EDM', { 'Cut Length': 100, Cuts: 1, 'Rough Feed Rate': 5, 'Finish Feed Rate': 10 });
    const rows = REFERENCE.tables.tblWireEDMing;
    expect(new Set(rows.map((r) => r.cutCode)).size).toBeLessThan(91);
    const titanium = machiningMaterialKey('titanium');
    expect(matchToolRow('tblWireEDMing', rows, titanium, { toolType: 'EDM Wire', diameterMm: null })).toMatchObject({ rung: 'same_on_all_rows' });
    const use = must(toolWearOf({ calculator: 'Machining - Wire EDM', operation: 'Wire EDM', run }, context('titanium', { machine: { id: 'mhr-3', name: 'Fanuc 0id', wornToolChangeSec: 60, rateUsdPerHr: RATE_USD } })));
    expect(use.minutesInCut).toBeCloseTo(30, 10);
    expect(use.wearCostUsd).toBeCloseTo(30 * 0.0675, 10);
    // a wire has no worn tool to replace
    expect(use.changeSecPerPart).toBe(0);
  });

  it('names what it cannot cost, and charges nothing for it', () => {
    const big = must(toolWearOf({ calculator: 'Machining - Drilling', operation: 'Drilling', run: timed('Drilling', { ...DRILLING, 'Hole Diameter': 50 }) }, context('mild_steel')));
    expect(big.notCosted).toContain('tblToolPrice has no Straight Drill row for Ø50 mm');
    expect(big).toMatchObject({ wearCostUsd: 0, changeCostUsd: 0, livesPerPart: 0, ref: null });
    const knurl = must(toolWearOf({ calculator: 'Machining - Knurling', operation: 'Knurling', run: { sec: 10, inputs: {}, outputs: {}, trace: [] } }, context('mild_steel')));
    expect(knurl.notCosted).toBe('Not costed: no tool life is published for a knurling wheel (its price is on file, tblToolPrice).');
    const untimed = must(toolWearOf({ calculator: 'Machining - Drilling', operation: 'Drilling', run: { sec: null, inputs: {}, outputs: {}, trace: [] } }, context('mild_steel')));
    expect(untimed.notCosted).toContain('has no Hole Diameter');
    // a calculator that times no cutting tool has no tool use at all
    expect(toolWearOf({ calculator: 'Machining - Part Setup', operation: 'Part Setup', run: { sec: 30, inputs: {}, outputs: {}, trace: [] } }, context('mild_steel'))).toBeNull();
    expect(toolWearTotal([big, knurl]).notCosted).toHaveLength(2);
  });

  it('charges no worn-tool change on a machine whose file gives no time for one, and says so', () => {
    const run = timed('Rough Turning', ROUGH_TURNING);
    const use = must(toolWearOf({ calculator: 'Machining - Rough Turning', operation: 'Rough Turning', run }, context('mild_steel', { machine: { id: 'mhr-9', name: 'Old Lathe', wornToolChangeSec: null, rateUsdPerHr: RATE_USD } })));
    expect(use.wearCostUsd).toBeGreaterThan(0);
    expect(use).toMatchObject({ changeSecPerPart: 0, changeCostUsd: 0 });
    expect(use.notes).toEqual(['Old Lathe has no time to replace a worn tool on file: the worn-tool changes are not costed.']);
  });

  it('adds a line\'s tools up unrounded', () => {
    const uses = [
      must(toolWearOf({ calculator: 'Machining - Rough Turning', operation: 'Rough Turning', run: timed('Rough Turning', ROUGH_TURNING) }, context('mild_steel'))),
      must(toolWearOf({ calculator: 'Machining - Drilling', operation: 'Drilling', run: timed('Drilling', DRILLING) }, context('mild_steel'))),
    ];
    const total = toolWearTotal(uses);
    expect(total.totalUsd).toBe(uses[0].wearCostUsd + uses[1].wearCostUsd + uses[0].changeCostUsd + uses[1].changeCostUsd);
    expect(total.notCosted).toEqual([]);
  });

  it('gives every input of the Tool Wear run a source the eye can open', () => {
    const runs = [
      must(toolWearOf({ calculator: 'Machining - Rough Turning', operation: 'Rough Turning', run: timed('Rough Turning', ROUGH_TURNING) }, context('mild_steel'))),
      must(toolWearOf({ calculator: 'Machining - Drilling', operation: 'Drilling', run: timed('Drilling', DRILLING) }, context('mild_steel'))),
      must(toolWearOf({ calculator: 'Machining - Rough Milling', operation: 'Rough Milling', run: timed('Rough Milling', ROUGH_MILLING) }, context('aluminum', { location: 'India' }))),
      must(toolWearOf({ calculator: 'Machining - Wire EDM', operation: 'Wire EDM', run: timed('Wire EDM', { 'Cut Length': 100, Cuts: 1, 'Rough Feed Rate': 5, 'Finish Feed Rate': 10 }) }, context('titanium'))),
    ];
    for (const use of runs) expect(use.notCosted).toBeUndefined();
    expect(sourceGaps(runs.map((use) => ({ process: `Tool wear: ${use.operation}`, calculationTrace: use.calculationTrace })))).toEqual({ withoutRef: [], openingNothing: [] });
    // the result is itself a calculation the eye opens: the run's steps
    expect(runs[0].ref).toMatchObject({ kind: 'calculation', name: 'Tool wear: Rough Turning' });
  });
});

describe('tool wear of a tool of the part\'s CAM programs', () => {
  const cam = (over: Partial<CamToolCut>): CamToolCut => ({
    operation: 'Drilling', kind: 'drill', label: 'DRILL D32', diameterMm: 32, teeth: 2,
    cuts: [{ program: 'op-1.nc', name: 'DRILL D32', cutSec: 20 }, { program: 'op-2.nc', name: 'DRILL D32', cutSec: 10 }], ...over,
  });

  it('is costed for the time the programs have the tool at feed, each operation named', () => {
    const use = must(camToolWearOf(cam({}), context('titanium')));
    expect(use).toMatchObject({ operation: 'Drilling', label: 'DRILL D32', featureIds: [], minutesInCut: 0.5 });
    const time = use.calculationTrace.find((step) => step.fieldName === 'Time in Cut');
    expect(time?.value).toBe(0.5);
    const steps = (time?.ref as { steps?: { fieldName: string; value: unknown }[] } | undefined)?.steps ?? [];
    expect(steps.map((x) => [x.fieldName, x.value])).toEqual([['op-1.nc · DRILL D32', 20], ['op-2.nc · DRILL D32', 10], ['Time in Cut', 0.5]]);
    expect(sourceGaps([{ process: 'Tool wear: Drilling', calculationTrace: use.calculationTrace }])).toEqual({ withoutRef: [], openingNothing: [] });
  });

  it('a drill is the reference\'s carbide drill: 15 minutes a life, with inserts from 20 mm and solid below (tblDrilling)', () => {
    const large = must(camToolWearOf(cam({}), context('titanium')));
    expect(large).toMatchObject({ toolType: 'Straight Drill', toolSeries: 'Virtual Drill, Carbide', construction: 'Insert-Based', diameterMm: 32, toolLifeMin: 15, toolLifeCostUsd: 0.9, priceBasis: 'reference' });
    expect(large.wearCostUsd).toBeCloseTo(0.5 / 15 * 0.9, 10);
    const small = must(camToolWearOf(cam({ label: 'DRILL D6', diameterMm: 6 }), context('titanium')));
    expect(small).toMatchObject({ construction: 'Solid', toolLifeMin: 15, toolLifeCostUsd: 2.32, priceBasis: 'reference' });
  });

  it('India prices the drill\'s insert itself, one edge of each of the two it carries; a small solid drill has no India price and says so', () => {
    const india = context('titanium', { location: 'India' });
    const large = must(camToolWearOf(cam({}), india));
    const price = must(findToolPrice(REFERENCE.prices, { region: 'India', toolType: 'Straight Drill', toolSeries: 'Virtual Drill, Carbide', construction: 'Insert-Based', diameterMm: 32 }));
    expect(price).toMatchObject({ Price: 350, Currency: 'INR', LivesPerTool: 1 });
    expect(large).toMatchObject({ priceBasis: 'regional', toolLifeMin: 15 });
    expect(large.toolLifeCostUsd).toBeCloseTo(350 * 0.012, 10);
    expect(large.calculationTrace.find((step) => step.fieldName === 'Inserts in Cut')?.value).toBe(2);
    expect(large.wearCostUsd).toBeCloseTo(0.5 / 15 * 350 * 0.012 * 2, 10);
    // the insert's price is never a solid drill's
    const small = must(camToolWearOf(cam({ label: 'DRILL D6', diameterMm: 6 }), india));
    expect(small).toMatchObject({ priceBasis: 'reference_converted', toolLifeCostUsd: 2.32 });
    expect(small.notes.join(' ')).toContain('No India price is on file for the Straight Drill');
  });

  it('an end mill, a turning insert and a tap are the tools the calculators cost, with the same life and price', () => {
    const milled = must(camToolWearOf(cam({ operation: 'CNC Milling', kind: 'end', label: 'END MILL D10', diameterMm: 10, teeth: 4 }), context('aluminum')));
    const byCalculator = must(toolWearOf({ calculator: 'Machining - Rough Milling', operation: 'Rough Milling', run: timed('Rough Milling', ROUGH_MILLING) }, context('aluminum')));
    expect(milled).toMatchObject({ toolType: byCalculator.toolType, toolSeries: byCalculator.toolSeries, toolLifeMin: 83, toolLifeCostUsd: byCalculator.toolLifeCostUsd });
    expect(milled.wearCostUsd).toBeCloseTo(0.5 / 83 * must(byCalculator.toolLifeCostUsd), 10);
    // an insert is priced for any size: the bore's or the tool's diameter is not asked for
    const turned = must(camToolWearOf(cam({ operation: 'ID Turning', kind: 'boring', label: 'boring bar, carbide insert', diameterMm: null, teeth: null }), context('mild_steel')));
    expect(turned).toMatchObject({ toolType: 'Turning Insert', toolLifeMin: 35, diameterMm: null });
    expect(turned.notCosted).toBeUndefined();
    const tapped = must(camToolWearOf(cam({ operation: 'Tapping', kind: 'tap', label: 'TAP M6', diameterMm: 6, teeth: null }), context('mild_steel')));
    expect(tapped).toMatchObject({ toolType: 'Tap', diameterMm: null });
  });

  it('names a tool it cannot cost, and leaves the knurling wheel to the figure its calculator states', () => {
    expect(camToolWearOf(cam({ kind: 'knurling', label: 'form knurling tool' }), context('mild_steel'))).toBeNull();
    const unknown = must(camToolWearOf(cam({ kind: 'laser', label: 'LASER HEAD' }), context('mild_steel')));
    expect(unknown).toMatchObject({ wearCostUsd: 0, notCosted: 'Not costed: no cutting tool is on file for the CAM programs\' LASER HEAD (a tool of kind "laser").' });
    const unsized = must(camToolWearOf(cam({ diameterMm: null }), context('mild_steel')));
    expect(unsized.notCosted).toBe('Not costed: the CAM programs give the DRILL D32 no diameter to choose the Straight Drill by.');
  });
});

describe('tool selection from the reference tool list', () => {
  it('offers every series of a tool type made in the size, for the caller to cost each', () => {
    expect(toolCandidates(REFERENCE.declarations, 'Ream', 10).map((d) => d.ToolSeries).sort()).toEqual(['Virtual Ream, Carbide', 'Virtual Ream, High Speed Steel']);
    expect(toolCandidates(REFERENCE.declarations, 'Face Mill', 20)).toEqual([]);
    expect(toolCandidates(REFERENCE.declarations, 'Face Mill', 80).map((d) => d.ToolSeries)).toEqual(['Virtual Face Mill, Carbide']);
  });

  it('seats a tool in the smallest standard holder that reaches its diameter', () => {
    expect(toolHolder(REFERENCE.holders, 10)).toEqual({ type: 'Virtual Holder Standard', toolDiameterMm: 10, diameterMm: 28 });
    expect(toolHolder(REFERENCE.holders, 11)).toEqual({ type: 'Virtual Holder Standard', toolDiameterMm: 13, diameterMm: 34 });
    expect(toolHolder(REFERENCE.holders, null)).toBeNull();
  });
});

describe('tool wear of the dovetail mill an undercut groove is cut with', () => {
  it('is the reference\'s own dovetail mill: one life of 60 minutes, its price by head diameter (tblDovetailToolParameters)', () => {
    const use = camToolWearOf({
      operation: '5 Axis Mill', kind: 'dovetail', label: 'DOVETAIL MILL D4.7625 NECK D2.58', diameterMm: 4.7625, teeth: 2,
      cuts: [{ program: 'model-setup-3.nc', name: 'FINISH DOVETAIL MILLING - DOVETAIL MILL D4.7625', cutSec: 1200 }],
    }, context('aluminum'));
    expect(use).toMatchObject({ toolType: 'Dovetail Mill', toolSeries: 'Virtual Dovetail Mill, Uncoated', construction: 'Solid', minutesInCut: 20, toolLifeMin: 60, toolLifeCostUsd: 69.71 });
    expect(use?.notCosted).toBeUndefined();
    expect(use?.wearCostUsd).toBeCloseTo(20 / 60 * 69.71, 6);
  });
});
