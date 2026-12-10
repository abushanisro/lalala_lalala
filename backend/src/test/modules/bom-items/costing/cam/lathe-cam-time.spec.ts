// A turned part's lathe programs set its lathe lines (user decision 2026-12-09, "CAM for every machine"): each operation of the program
// times the line that makes the same work, on each lathe re-timed; what the programs do not make keeps its calculators.
import * as fs from 'fs';
import * as path from 'path';

import {
  latheCamTimeOf, latheCamTimeOn, latheLineOf, withoutHoleLines, type LatheCamTime, type StoredNcProgram,
} from '../../../../../modules/bom-items/costing/cam/cam-time';
import { specAsCalculators } from '../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import { computeTurningCostSummary, type MachineClassId, type MachiningCostInput } from '../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';
import { realCapabilityRules, realGroovingTable, realPartoffTable } from '../machining/real-reference-tables';
import { workbookFixture } from '../machining/workbook-fixture';

const lathe = (file: string, totalS: number, ops: [string, number][], extra: Partial<StoredNcProgram> = {}): StoredNcProgram => ({
  file_name: file, kind: 'lathe', machine: { name: 'Test Lathe' },
  result: { total_s: totalS, complete: true, operations: ops.map(([label, s]) => ({ label, total_s: s })) },
  ...extra,
});
// The two holdings cam/turning.py writes for a bored shaft: each faces, roughs and finishes its end, drills and bores the centreline.
const FRONT = lathe('model-setup-1-op-1-front.nc', 216, [['FACE', 10], ['ROUGH OD', 38], ['FINISH OD', 19], ['DRILL D32', 5], ['ROUGH BORE', 121], ['FINISH BORE', 22]]);
const BACK = lathe('model-setup-2-op-2-back-turned-round.nc', 198, [['FACE', 10], ['ROUGH OD', 37], ['FINISH OD', 19], ['DRILL D32', 5], ['ROUGH BORE', 109], ['FINISH BORE', 18]]);

describe('latheLineOf: the lathe line an operation of a lathe program is', () => {
  it.each([
    ['FACE', 'End Facing'], ['ROUGH OD', 'Rough Turning'], ['FINISH OD', 'Finish Turning'], ['DRILL D32', 'Drilling'],
    ['ROUGH BORE', 'ID Turning'], ['FINISH BORE', 'ID Turning'], ['GROOVE OD', null], ['PART OFF', null],
  ])('%s -> %s', (label, line) => { expect(latheLineOf(label)).toBe(line); });
});

describe('latheCamTimeOf', () => {
  it('sums each line over the holdings; a program\'s time outside its operations goes on its first line (the setup\'s start)', () => {
    const cam = latheCamTimeOf([FRONT, BACK]);
    if (!cam) throw new Error('expected a lathe CAM time');
    expect(cam.source).toBe('generated');
    expect(cam.programs).toEqual([BACK.file_name, FRONT.file_name].sort());
    // FRONT: 216 - 215 = 1 s outside, on FACE; BACK: 198 - 198 = 0.
    expect(cam.minutes['End Facing']! * 60).toBeCloseTo(21, 6);
    expect(cam.minutes['Rough Turning']! * 60).toBeCloseTo(75, 6);
    expect(cam.minutes['Finish Turning']! * 60).toBeCloseTo(38, 6);
    expect(cam.minutes.Drilling! * 60).toBeCloseTo(10, 6);
    expect(cam.minutes['ID Turning']! * 60).toBeCloseTo(270, 6);
  });

  it('is nothing without a lathe program; a mill program is not a lathe\'s time; the shop\'s own complete program wins', () => {
    expect(latheCamTimeOf([{ ...FRONT, kind: 'mill' }])).toBeNull();
    const shop = lathe('shaft-op10.nc', 300, [['FACE', 20], ['ROUGH OD', 280]]);
    expect(latheCamTimeOf([FRONT, BACK, shop])).toMatchObject({ source: 'uploaded', programs: ['shaft-op10.nc'] });
  });

  it('does not cost by programs of the superseded lathe planner (cam-turn-1: assumed data, faces timed at the spindle limit)', () => {
    const old = (p: StoredNcProgram): StoredNcProgram => ({ ...p, result: { ...p.result, generated: { version: 'cam-turn-1' } } });
    expect(latheCamTimeOf([old(FRONT), old(BACK)])).toBeNull();
    const current = (p: StoredNcProgram): StoredNcProgram => ({ ...p, result: { ...p.result, generated: { version: 'cam-turn-2' } } });
    expect(latheCamTimeOf([current(FRONT), current(BACK)])?.programs).toHaveLength(2);
  });

  it('names an operation no lathe line is, and leaves its time out', () => {
    const grooved = lathe('model-setup-1-op-1-front.nc', 100, [['FACE', 10], ['GROOVE OD', 30], ['ROUGH OD', 60]]);
    const cam = latheCamTimeOf([grooved]);
    expect(cam?.notes.join(' ')).toContain('"GROOVE OD" is no lathe line');
    expect(Object.values(cam?.minutes ?? {}).reduce((a, b) => a + b, 0) * 60).toBeCloseTo(70, 6);
  });

  it('re-times on a lathe from the program\'s own time on it, and is null until every program has one', () => {
    const onIt = (p: StoredNcProgram, s: number): StoredNcProgram => ({
      ...p, result: { ...p.result, byMachine: { m1: { fingerprint: 'f', machineName: 'Small Lathe', total_s: s, complete: true, spindleHeld: false, operations: p.result!.operations!.map((o) => ({ ...o, total_s: (o.total_s ?? 0) * 2 })) } } },
    });
    expect(latheCamTimeOn([onIt(FRONT, 432), BACK], 'm1')).toBeNull();
    const on = latheCamTimeOn([onIt(FRONT, 432), onIt(BACK, 396)], 'm1');
    expect(on?.machineName).toBe('Small Lathe');
    expect(on!.minutes['Rough Turning']! * 60).toBeCloseTo(150, 6);
  });

  it('keeps Drilling and ID Turning on their calculators when the part has holes a live tool makes', () => {
    const cam = withoutHoleLines(latheCamTimeOf([FRONT, BACK])!, '5 holes need a live tool');
    expect(Object.keys(cam.minutes).sort()).toEqual(['End Facing', 'Finish Turning', 'Rough Turning']);
    expect(cam.notes.at(-1)).toBe('Drilling and ID Turning keep their calculators: 5 holes need a live tool');
  });
});

// The golden turned shaft, costed by its calculators and then by lathe programs.
const CASE = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../../golden/cases/machining-turned-steel-shaft.json'), 'utf8')) as {
  input: { part: Omit<MachiningCostInput, 'machiningCalculators' | 'capabilityRules' | 'workbook' | 'partoffTable' | 'groovingTable'> };
};
const turned = (latheCam: LatheCamTime | null) => computeTurningCostSummary({
  ...CASE.input.part, machiningCalculators: specAsCalculators(), capabilityRules: realCapabilityRules(), workbook: workbookFixture(),
  partoffTable: realPartoffTable(), groovingTable: realGroovingTable(), latheCam,
}, '2_axis_lathe' as MachineClassId);

describe('the turning engine with lathe programs', () => {
  it('times each line the programs make by them, keeps the calculators\' minutes beside it, and leaves the other lines as they were', () => {
    const before = turned(null);
    const cam = latheCamTimeOf([lathe('model-setup-1-op-1-front.nc', 90, [['FACE', 12], ['ROUGH OD', 48], ['FINISH OD', 30]])])!;
    const after = turned(cam);
    const line = (cost: ReturnType<typeof turned>, p: string) => cost.processLines.find((l) => l.process === p);
    for (const [p, sec] of [['End Facing', 12], ['Rough Turning', 48], ['Finish Turning', 30]] as const) {
      const was = line(before, p);
      const now = line(after, p);
      if (!was || !now) throw new Error(`expected a ${p} line`);
      expect(now.cycleTimeMin * 60).toBeCloseTo(sec, 6);
      expect(now.camTime).toMatchObject({ source: 'generated', calculatorMin: was.cycleTimeMin });
      // Its trace: the program's operations, then the line's time (the setup's steps follow on the line that carries the setup).
      expect(now.calculationTrace?.find((t) => t.fieldName === `${p} cycle time`)?.value).toBeCloseTo(sec, 6);
    }
    // A line the programs do not make is the calculators', unchanged.
    for (const p of before.processLines.map((l) => l.process).filter((p) => !['End Facing', 'Rough Turning', 'Finish Turning'].includes(p))) {
      expect(line(after, p)?.cycleTimeMin).toBeCloseTo(line(before, p)?.cycleTimeMin ?? NaN, 9);
    }
  });
});
