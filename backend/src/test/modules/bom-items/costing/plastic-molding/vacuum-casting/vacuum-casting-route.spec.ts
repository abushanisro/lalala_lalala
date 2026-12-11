import { loadVacuumCastingCalculatorSpec } from '../../../../../../modules/bom-items/costing/plastic-molding/vacuum-casting/calculators/vacuum-casting-calculator-spec';
import {
  buildVacuumCastingCalculatorsMigrationSql, VACUUM_CASTING_CALCULATORS_MIGRATION,
} from '../../../../../../modules/bom-items/costing/plastic-molding/vacuum-casting/calculators/vacuum-casting-calculators-migration';
import { VACUUM_CASTING_ESTIMATE_KEYS } from '../../../../../../modules/bom-items/costing/plastic-molding/vacuum-casting/vacuum-casting-reference';
import {
  buildVacuumCastingRoute, cavityLayout, MAX_CAVITIES, mouldComplexity, VACUUM_CASTING_CALC, VACUUM_CASTING_CLASS, VACUUM_CASTING_PROCESS,
  VACUUM_CASTING_PROCESS_GROUP, VACUUM_CASTING_PROCESS_ROUTE, wholeQuantity, type VacuumCastingRoute, type VacuumCastingRouteInput,
} from '../../../../../../modules/bom-items/costing/plastic-molding/vacuum-casting/vacuum-casting-route';
import { runsAsLines, sourceGaps } from '../../source-ref-guard';
import {
  builtRate, castingResin, ESTIMATES, FRONT_COVER, INR_PER_USD, MACHINE_FIGURES, MACHINES_SQL, routeInput, TWELVE_INSERTS, vacuumCastingReference,
} from './vacuum-casting-test-data';

import * as fs from 'fs';
import * as path from 'path';

const priced = (input: VacuumCastingRouteInput): VacuumCastingRoute => {
  const out = buildVacuumCastingRoute(input);
  if (!out.ok) throw new Error(`not priced: ${out.reasons.join('; ')}`);
  return out.route;
};
const refused = (input: VacuumCastingRouteInput): string => {
  const out = buildVacuumCastingRoute(input);
  if (out.ok) throw new Error('priced, but a refusal was expected');
  return out.reasons.join(' | ');
};
const quantityOf = (quantity: number, inserts = TWELVE_INSERTS) => ({ batchSize: quantity, quantity, quantitySource: 'batch' as const, inserts });
const line = (route: VacuumCastingRoute, process: string) => {
  const found = route.lines.find((l) => l.process === process);
  if (!found) throw new Error(`no ${process} line`);
  return found;
};
const tool = (route: VacuumCastingRoute, key: string) => route.tooling.find((t) => t.key === key)!;
const cents = (n: number) => Math.round(n * 100) / 100;
/** A line's cost as the engine keeps it: to 0.0001 (casting-finishing roundLineCost). */
const perPart = (n: number) => Math.round(n * 10000) / 10000;
/** A range of the lookup table vcPublishedRanges (migration 1179) by what it is of. */
const published = (what: string) => {
  const range = vacuumCastingReference().publishedRanges.find((r) => r.what === what);
  if (!range) throw new Error(`no published range for ${what}`);
  return range;
};

describe('migrations 1181 and 1182 hold what the engine reads', () => {
  it('stages the twelve estimates the route names, each saying how it was reached and what it is checked against', () => {
    expect(ESTIMATES.map((e) => e.key).sort()).toEqual([...VACUUM_CASTING_ESTIMATE_KEYS].sort());
    for (const e of ESTIMATES) {
      expect(Number(e.value)).toBeGreaterThan(0);
      expect(e.notes).toMatch(/^Estimate\./);
      expect(e.how.length).toBeGreaterThan(10);
      expect(e.check.length).toBeGreaterThan(10);
    }
    expect(MACHINES_SQL).toContain("'basis', 'estimate'");
  });

  it('adds the machine, the oven and the bench for the USA and India with the figures the tests build them from', () => {
    for (const machineClass of [VACUUM_CASTING_CLASS.machine, VACUUM_CASTING_CLASS.oven, VACUUM_CASTING_CLASS.bench]) {
      expect(MACHINES_SQL.split(`'class', '${machineClass}'`)).toHaveLength(3); // twice: the USA and India
    }
    expect(MACHINES_SQL).toContain('machine_inr constant numeric := 450000;');
    expect(MACHINES_SQL).toContain('oven_usa_usd constant numeric := 1574.99;');
    expect(MACHINES_SQL).toContain('oven_india_inr constant numeric := 25000;');
    const usa = MACHINE_FIGURES.USA, india = MACHINE_FIGURES.India;
    for (const f of [usa.machine, india.machine, usa.oven, india.oven]) {
      expect(MACHINES_SQL).toContain(`'refDirect', ${f.refDirect}, 'refPrice', ${f.refPrice}, 'indirect', ${f.indirect}, 'labour', ${f.labour}`);
    }
    for (const f of [usa.bench, india.bench]) expect(MACHINES_SQL).toContain(`'fixedDirect', ${f.direct}, 'indirect', ${f.indirect}, 'labour', ${f.labour}`);
    expect(MACHINES_SQL).toContain("'chamber_litres', 85, 'chamber_basis', 'estimate'");
    expect(MACHINES_SQL).toContain("'chamber_litres', 100, 'chamber_basis', 'listed'");
    // The USA machine has no published price: its record says it is an estimate.
    expect(MACHINES_SQL).toMatch(/'location', 'USA', 'country', 'US', 'class', 'vacuum_casting_machine'[\s\S]*?'price_basis', 'estimate'/);
  });

  it('places the four operations under Plastic Molding -> Vacuum Casting, each on the class its line is costed on', () => {
    const spec = loadVacuumCastingCalculatorSpec();
    expect(spec.processGroup).toBe(VACUUM_CASTING_PROCESS_GROUP);
    expect(spec.calculators.flatMap((c) => c.operations).sort()).toEqual(Object.values(VACUUM_CASTING_PROCESS).sort());
    expect(spec.calculators.map((c) => c.name).sort()).toEqual(Object.values(VACUUM_CASTING_CALC).sort());
    for (const [operation, machineClass] of [
      [VACUUM_CASTING_PROCESS.casting, VACUUM_CASTING_CLASS.machine], [VACUUM_CASTING_PROCESS.oven, VACUUM_CASTING_CLASS.oven],
      [VACUUM_CASTING_PROCESS.demould, VACUUM_CASTING_CLASS.bench], [VACUUM_CASTING_PROCESS.inserts, VACUUM_CASTING_CLASS.bench],
    ] as const) {
      expect(MACHINES_SQL).toMatch(new RegExp(`\\('${operation}',\\s+'${machineClass}',\\s+\\d+\\)`));
    }
    expect(MACHINES_SQL).toContain(`'Plastic Molding', '${VACUUM_CASTING_PROCESS_ROUTE}', v.operation`);
  });

  it('is the calculators migration its spec generates', () => {
    const file = path.join(__dirname, `../../../../../../../migrations/${VACUUM_CASTING_CALCULATORS_MIGRATION}_vacuum_casting_calculators.sql`);
    expect(fs.readFileSync(file, 'utf8')).toBe(buildVacuumCastingCalculatorsMigrationSql());
  });
});

describe('how hard a part is on a silicone mould', () => {
  const plain = castingResin('Sika PX 223 HT'), flame = castingResin('SikaBiresin PX331'), clear = castingResin('SikaBiresin PX522');
  it('is Simple with no undercut, Average with one or two or when the analysis does not say, Complex with three or more', () => {
    expect(mouldComplexity({ undercuts: 0 }, plain).complexity).toBe('Simple');
    expect(mouldComplexity({ undercuts: 2 }, plain)).toEqual({ complexity: 'Average', reason: '2 undercuts' });
    expect(mouldComplexity({ undercuts: null }, plain).complexity).toBe('Average');
    expect(mouldComplexity({ undercuts: 3 }, plain)).toEqual({ complexity: 'Complex', reason: '3 undercuts' });
  });
  it('is Complex for a flame retardant or a clear resin, whatever the part', () => {
    expect(mouldComplexity({ undercuts: 0 }, flame)).toEqual({ complexity: 'Complex', reason: 'a flame retardant resin, which is hard on silicone' });
    expect(mouldComplexity({ undercuts: 0 }, clear).reason).toBe('a clear resin, which is hard on silicone');
  });
});

describe('the cavities of a mould', () => {
  it('lie in the grid whose block is smallest, and in none when no grid fits the longest mould', () => {
    // One cavity: the part and 25 mm of silicone on every side.
    expect(cavityLayout(1, [126, 95, 31], 25, 500)).toEqual({ columns: 1, rows: 1, lengthMm: 176, widthMm: 145, heightMm: 81 });
    // Three: 1 x 3 is 176 x 385 (67,760 mm²), 3 x 1 is 478 x 145 (69,310 mm²), 2 x 2 is 327 x 265 (86,655 mm²).
    expect(cavityLayout(3, [126, 95, 31], 25, 500)).toMatchObject({ columns: 1, rows: 3, lengthMm: 176, widthMm: 385 });
    // Four: 1 x 4 is 505 mm wide and 4 x 1 is 629 mm long, both over 500 mm, so 2 x 2.
    expect(cavityLayout(4, [126, 95, 31], 25, 500)).toMatchObject({ columns: 2, rows: 2 });
    // A part 480 mm long needs a 530 mm mould.
    expect(cavityLayout(1, [480, 95, 31], 25, 500)).toBeNull();
  });
});

describe('the whole quantity', () => {
  it('is the yearly quantity times the years made, and the batch when no yearly quantity is given', () => {
    expect(wholeQuantity(200, 3, 50)).toEqual({ quantity: 600, quantitySource: 'annual_volume' });
    expect(wholeQuantity(200, null, 50)).toEqual({ quantity: 200, quantitySource: 'annual_volume' });
    expect(wholeQuantity(null, 5, 50)).toEqual({ quantity: 50, quantitySource: 'batch' });
    expect(wholeQuantity(0, 5, 50)).toEqual({ quantity: 50, quantitySource: 'batch' });
  });
});

describe('the front cover as a vacuum casting in the USA, 50 pieces', () => {
  const route = priced(routeInput());
  // The rates the migration builds, worked here from its header's figures.
  const usa = MACHINE_FIGURES.USA;
  const benchRate = usa.bench.direct + usa.bench.indirect + usa.bench.labour;            // 0.15 + 14.17 + 34.48 = 48.80 USD/h
  const machineRate = builtRate(usa.machine) + usa.machine.labour;                         // 0.5069 + 13.91 + 34.48 = 48.8969 USD/h
  const ovenRate = builtRate(usa.oven);                                                    // 0.0991 + 14.22 = 14.3191 USD/h, nobody attends it

  it('is cast in the flame retardant resin: 18 castings a cavity, three cavities, one mould, 75 minutes in the mould', () => {
    expect(benchRate).toBeCloseTo(48.8, 6);
    expect(machineRate).toBeCloseTo(48.8969, 4);
    expect(ovenRate).toBeCloseTo(14.3191, 4);
    expect(route.complexity).toBe('Complex');
    expect(route.castingsPerMould).toBe(18);
    // Three cavities cost least with the tooling: 18 x 3 = 54 castings from one mould cover the 50.
    expect(route.cavities).toBe(3);
    expect(route.layout).toEqual({ columns: 1, rows: 3 });
    expect(route.moulds).toBe(1);
    // The 2.3 mm wall is under the 3 mm limit: the sheet's longer time.
    expect(route.timeInMouldMin).toBe(75);
    expect(route.quantity).toBe(50);
    expect(route.complete).toBe(true);
    expect(route.warnings).toEqual([]);
  });

  it('takes 64 g of resin a casting: the 44 g part, 30 % in the gate and cup, 12 % lost in mixing', () => {
    const partKg = 32599 * 1350 / 1e9;                    // 0.04400865 kg
    const resinKg = partKg * 1.30 * 1.12;                 // 0.0640766 kg
    expect(route.material.partKg).toBeCloseTo(partKg, 4);
    expect(route.material.massKg).toBeCloseTo(resinKg, 4);
    expect(route.material.costUsd).toBeCloseTo(resinKg * 68.5, 6);   // 4.39 USD
    expect(cents(route.material.costUsd)).toBe(4.39);
  });

  it('costs each step on its machine', () => {
    // Insert Placing: 12 inserts x 8 s (componentLoadTime, Manual, to 0.2 kg) x 1.15 handling x 1.2 insertion = 132.48 s at the bench.
    const inserts = line(route, VACUUM_CASTING_PROCESS.inserts);
    expect(inserts.cycleTimeMin).toBeCloseTo(12 * 8 * 1.15 * 1.2 / 60, 3);
    expect(inserts.totalCost).toBeCloseTo(12 * 8 * 1.15 * 1.2 / 3600 * benchRate, 4);          // 1.7958
    // Vacuum Casting: max(10 degas, 8 preparation) + 2 mix + 3 pour = 15 min a pour, over 3 cavities; the 0.5 h setup over the batch of 50.
    const casting = line(route, VACUUM_CASTING_PROCESS.casting);
    expect(casting.cycleTimeMin).toBe(5);
    expect(casting.runCost).toBe(perPart(5 / 60 * machineRate));                              // 4.07
    expect(casting.setupCost).toBe(perPart(0.5 * machineRate / 50));                          // 0.49
    expect(casting.formsPartFeatures).toBe(true);
    // Oven Cure: 75 min over 3 cavities x 1 mould cured (the job has one) = 25 min of the oven, nobody attending.
    const oven = line(route, VACUUM_CASTING_PROCESS.oven);
    expect(route.mouldsCuredTogether).toBe(1);
    expect(oven.cycleTimeMin).toBe(25);
    expect(oven.totalCost).toBe(perPart(25 / 60 * ovenRate));                                 // 5.97
    expect(oven.operators).toBe(0);
    // Demould and Trim: 5 min a mould over 3 cavities + 8 min a casting = 9.667 min at the bench.
    const demould = line(route, VACUUM_CASTING_PROCESS.demould);
    expect(demould.cycleTimeMin).toBeCloseTo(5 / 3 + 8, 3);
    expect(demould.totalCost).toBe(perPart((5 / 3 + 8) / 60 * benchRate));                    // 7.86
    for (const l of route.lines) {
      expect(l.processGroup).toBe(VACUUM_CASTING_PROCESS_GROUP);
      expect(l.processRoute).toBe(VACUUM_CASTING_PROCESS_ROUTE);
      expect(l.mhrId).toBeTruthy();
    }
    // The piece cost: the resin and the four lines.
    expect(route.totalUsd).toBe(cents(route.material.costUsd + route.lines.reduce((s, l) => s + l.totalCost, 0)));
    expect(route.totalUsd).toBe(24.58);
  });

  it('prices one mould of three cavities: 6.04 kg of silicone and 95 minutes at the bench', () => {
    // The block: 126 + 2 x 25 long, 3 x 95 + 4 x 25 wide, 31 + 2 x 25 high.
    expect(route.mould).toMatchObject({ lengthMm: 176, widthMm: 385, heightMm: 81 });
    const siliconeKg = (176 * 385 * 81 - 3 * 32599) * 1120 / 1e9;                           // 6.0377 kg
    expect(route.mould.siliconeKg).toBeCloseTo(siliconeKg, 3);
    const mouldUsd = siliconeKg * 28.89 + (45 + 20 + 30) / 60 * benchRate;                  // 174.43 + 77.27
    expect(route.mould.costUsd).toBe(cents(mouldUsd));
    expect(tool(route, 'silicone-moulds')).toMatchObject({ costUsd: cents(mouldUsd), amortizationParts: 50, perPartUsd: Math.round(cents(mouldUsd) / 50 * 10000) / 10000 });
    expect(tool(route, 'silicone-moulds').description).toBe('Silicone mould (1, 3 cavities each)');
  });

  it('prices three master patterns: printed on the cheapest stereolithography machine that takes the part, hand finished', () => {
    // Rapid Prototyping - Stereolithography on the Viper (bed 250 mm, wiper 10.42 mm/s, layer delay 18 s, 5,000 mm/s, beam 0.25 mm):
    // 310 layers of 0.1 mm x (250 / 10.42 + 18) s + 32,599 / (5,000 x 0.25 x 0.1) s of scanning + 300 s of preprocessing.
    const buildSec = Math.ceil(31 / 0.1) * (250 / 10.42 + 18) + 32599 / (5000 * 0.25 * 0.1) + 300;
    const buildUsd = buildSec / 3600 * (9.14 + 14.28 + 3.18);                               // the Viper's overheads and its laser
    const printResinUsd = 32599 * 1100 / 1e9 * 175;                                         // the reference's default stereolithography resin
    const finishingUsd = 51000 / 10000 * 15 / 60 * benchRate;                               // 5.1 dm² x 15 min a dm² at the bench
    const one = buildUsd + printResinUsd + finishingUsd;
    const master = tool(route, 'master-pattern');
    expect(master.costUsd).toBeCloseTo(3 * one, 1);
    expect(master.description).toBe('Master patterns (3)');
    expect(master.detail).toContain('on Viper');
    expect(master.detail).toContain("The print's supports are not measured and not in the price.");
    expect(one).toBeGreaterThan(published('Master pattern').low);
    expect(one).toBeLessThan(published('Master pattern').high);
  });

  it('gives the cost a part with the tooling, inside the published 35 to 85 USD for a housing of this size', () => {
    expect(route.toolingUsd).toBe(cents(tool(route, 'master-pattern').costUsd! + tool(route, 'silicone-moulds').costUsd!));
    expect(route.costPerPartWithToolingUsd).toBeCloseTo(route.totalUsd! + route.toolingUsd! / 50, 3);
    const housing = published('Casting of a 50 g housing');
    expect(route.costPerPartWithToolingUsd!).toBeGreaterThanOrEqual(housing.low);
    expect(route.costPerPartWithToolingUsd!).toBeLessThanOrEqual(housing.high);
    expect(route.costPerPartWithToolingUsd).toBeCloseTo(39.74, 1);
  });

  it('rests on estimates whose results sit inside what is published: the mould, and the labour of a casting', () => {
    const mould = published('Silicone mould');
    expect(route.mould.costUsd).toBeGreaterThanOrEqual(mould.low);
    expect(route.mould.costUsd).toBeLessThanOrEqual(mould.high);
    // The operator's share of the pour, of taking the casting out and trimming it, and of placing its inserts.
    const labour = route.lines.reduce((s, l) => s + (l.laborCostPerPart ?? 0), 0);
    expect(labour).toBeGreaterThanOrEqual(published('Labour a casting (pour, demould, trim, finish)').low);
    expect(labour).toBeLessThanOrEqual(published('Labour a casting (pour, demould, trim, finish)').high);
  });

  it('says where every calculator input came from', () => {
    const runs = runsAsLines({ resin: route.material.run, master: tool(route, 'master-pattern').run, mould: tool(route, 'silicone-moulds').run });
    expect(sourceGaps([...route.lines, ...runs])).toEqual({ withoutRef: [], openingNothing: [] });
    // An estimate is said to be one where it is shown; a published figure names its source.
    const casting = line(route, VACUUM_CASTING_PROCESS.casting).calculationTrace ?? [];
    expect(casting.find((s) => s.fieldName === 'Mould Preparation')?.source).toContain('an estimate, no source publishes it');
    expect(casting.find((s) => s.fieldName === 'Degassing Time')?.source).toContain('SikaBiresin PX331 product data sheet');
  });
});

describe('the quantity decides the cavities and the moulds', () => {
  it('casts 5 pieces in one single-cavity mould: a second master would cost more than it saves', () => {
    const route = priced(routeInput({ scenario: quantityOf(5) }));
    expect([route.cavities, route.moulds]).toEqual([1, 1]);
    expect(route.mould).toMatchObject({ lengthMm: 176, widthMm: 145, heightMm: 81 });
  });

  it('counts the moulds from the whole quantity: 1,000 pieces wear out seven moulds of nine cavities', () => {
    const route = priced(routeInput({ scenario: { ...quantityOf(1000), batchSize: 100 } }));
    expect(route.cavities).toBe(9);
    expect(route.moulds).toBe(Math.ceil(1000 / (18 * 9)));
    expect(route.cavities).toBeLessThanOrEqual(MAX_CAVITIES);
    // The tooling is spread over the whole quantity, the setup over the batch.
    expect(tool(route, 'silicone-moulds').amortizationParts).toBe(1000);
    expect(line(route, VACUUM_CASTING_PROCESS.casting).setupCost).toBeGreaterThan(0);
  });

  it('never has more cavities than pieces', () => {
    expect(priced(routeInput({ scenario: quantityOf(2) })).cavities).toBeLessThanOrEqual(2);
  });

  it('costs less a part with the tooling as the quantity grows', () => {
    const at = (n: number) => priced(routeInput({ scenario: quantityOf(n) })).costPerPartWithToolingUsd!;
    expect(at(20)).toBeGreaterThan(at(50));
    expect(at(50)).toBeGreaterThan(at(200));
  });
});

describe('a part with no inserts, and India', () => {
  it('has no Insert Placing line when the part has no inserts', () => {
    const route = priced(routeInput({ scenario: quantityOf(50, []) }));
    expect(route.lines.map((l) => l.process)).toEqual([VACUUM_CASTING_PROCESS.casting, VACUUM_CASTING_PROCESS.oven, VACUUM_CASTING_PROCESS.demould]);
  });

  it('is priced in India on its own machines, silicone and resin prices', () => {
    const route = priced(routeInput({ region: 'India' }));
    // The resin at 3,000 INR/kg and the silicone at 1,300 INR/kg, each at the exchange rate.
    expect(route.material.costUsd).toBeCloseTo(route.material.massKg * 3000 / INR_PER_USD, 2);
    expect(tool(route, 'silicone-moulds').detail).toContain(`${cents(1300 / INR_PER_USD)} USD/kg`);
    expect(line(route, VACUUM_CASTING_PROCESS.oven).machineName).toBe('Hot Air Oven, 100 L');
    // Labour is far cheaper, so one cavity and three moulds cost least: no second master is worth printing.
    expect([route.cavities, route.moulds]).toEqual([1, 3]);
    expect(route.mouldsCuredTogether).toBe(3);
  });
});

describe('what a vacuum casting cannot be, and what is not on file', () => {
  it('refuses a wall thinner than a casting fills, or thicker than the resin is cast in', () => {
    expect(refused(routeInput({ part: { ...FRONT_COVER, wallMm: 0.6, maxWallMm: 0.6 } }))).toContain('thinner than the 1 mm a vacuum casting fills');
    expect(refused(routeInput({ part: { ...FRONT_COVER, maxWallMm: 8 } }))).toContain('thicker than the 5 mm');
  });

  it('refuses a part longer than the mould a machine takes, or heavier than it pours', () => {
    expect(refused(routeInput({ part: { ...FRONT_COVER, box: [480, 95, 31] } }))).toContain('longer than the 500 mm mould');
    // 1,200,000 mm³ at 1,350 kg/m³ with the gate, cup and loss is 2.36 kg.
    expect(refused(routeInput({ part: { ...FRONT_COVER, box: [300, 200, 100], volumeMm3: 1200000, wallMm: 4, maxWallMm: 4 } }))).toContain('more than the 1.5 kg a vacuum casting machine pours');
  });

  it('names what is missing: the measurements, the resin\'s price, the time standards', () => {
    expect(refused(routeInput({ part: { ...FRONT_COVER, volumeMm3: 0 } }))).toContain('starts by itself');
    expect(refused(routeInput({ resin: { ...castingResin('SikaBiresin PX331'), costPerKgUsd: null } }))).toContain('its price per kg');
    expect(refused(routeInput({ machinesByClass: { ...routeInput().machinesByClass, [VACUUM_CASTING_CLASS.bench]: [] } }))).toContain('no vacuum casting bench');
  });

  it('prices the casting but not the tooling when the master pattern cannot be printed, and says so', () => {
    const route = priced(routeInput({ stereolithography: null }));
    expect(route.cavities).toBe(1);
    expect(route.totalUsd).not.toBeNull();
    expect(tool(route, 'master-pattern').costUsd).toBeNull();
    expect(route.toolingUsd).toBeNull();
    expect(route.costPerPartWithToolingUsd).toBeNull();
    expect(route.warnings.join(' ')).toContain('The master pattern is not priced');
  });

  it('leaves a step as a named gap when no machine can do it', () => {
    const route = priced(routeInput({ machinesByClass: { ...routeInput().machinesByClass, [VACUUM_CASTING_CLASS.oven]: [] } }));
    expect(route.complete).toBe(false);
    expect(route.totalUsd).toBeNull();
    expect(line(route, VACUUM_CASTING_PROCESS.oven).physicsGap).toBeDefined();
  });
});
