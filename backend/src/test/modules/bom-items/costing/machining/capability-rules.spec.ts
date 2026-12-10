/**
 * capability-rules.ts resolves the finishing-process thresholds from the
 * staged reference rows. Checked against the real memory/Machining files
 * (variables.csv, lookup/tblGtolProcessCapabilities.csv): the same rows
 * migrations 639 and 747 stage.
 */
import { resolveMachiningCapabilityRules } from '../../../../../modules/bom-items/costing/machining/capability-rules';
import { realCapabilityRules } from './real-reference-tables';

describe('resolveMachiningCapabilityRules', () => {
  it('reads every threshold from the real reference files', () => {
    expect(realCapabilityRules()).toEqual({
      finishGrindingDepthMm: 0.1,        // variables finishGrindingDepth
      jigBorePositionToleranceMm: 0.0254, // variables jigBoreMaxPosTol (tblGtol rounds it to 0.026)
      grindingRaTriggerUm: 0.4,           // tblGtol Turning / Milling Fine roughness Best Achievable
      jigBoringRepetitions: 3,            // tblGtol Jig Boring positionTolerance
      jigGrindRepetitions: 4,             // tblGtol Jig Grind positionTolerance (its roughness row says 1.5)
      grindingCam: null,                  // not in the workbook: migration 1246 stages it
    });
  });

  it('reads the grinding stock and motion when all are staged, and none of it when one is missing', () => {
    const base = [{ key: 'finishGrindingDepth', value: '0.1' }, { key: 'jigBoreMaxPosTol', value: '0.0254' }];
    const gtol = [
      { Process: 'Turning', GtolCategory: 'roughness', 'Best Achievable': 0.4 },
      { Process: 'Milling Fine', GtolCategory: 'roughness', 'Best Achievable': 0.4 },
      { Process: 'Jig Boring', GtolCategory: 'positionTolerance', 'Num Repetitions': 3 },
      { Process: 'Jig Grind', GtolCategory: 'positionTolerance', 'Num Repetitions': 4 },
    ];
    const cam = [
      { key: 'surfaceGrindingStock', value: '0.2' }, { key: 'internalGrindingStock', value: '0.2' }, { key: 'cylindricalGrindingStock', value: '0.15' },
      { key: 'grindingOvertravel', value: '10' }, { key: 'grindingSparkOutPasses', value: '2' },
    ];
    expect(resolveMachiningCapabilityRules([...base, ...cam], gtol).rules?.grindingCam).toEqual({
      surfaceStockMm: 0.2, internalStockMm: 0.2, cylindricalStockMm: 0.15, overtravelMm: 10, sparkOutPasses: 2,
    });
    const { rules, missing } = resolveMachiningCapabilityRules([...base, ...cam.slice(1)], gtol);
    expect(rules?.grindingCam).toBeNull();
    expect(missing).toEqual([]);
  });

  it('returns no rule and names each absent value', () => {
    const { rules, missing } = resolveMachiningCapabilityRules([{ key: 'finishGrindingDepth', value: '0.1' }], []);
    expect(rules).toBeNull();
    expect(missing).toEqual([
      'variables: jigBoreMaxPosTol',
      'tblGtolProcessCapabilities: Turning roughness Best Achievable',
      'tblGtolProcessCapabilities: Milling Fine roughness Best Achievable',
      'tblGtolProcessCapabilities: Jig Boring positionTolerance Num Repetitions',
      'tblGtolProcessCapabilities: Jig Grind positionTolerance Num Repetitions',
    ]);
  });
});
