import * as fs from 'fs';
import * as path from 'path';

import {
  AP_MAX_MM,
  AP_SHARE,
  ROUGHING_END_MILLS_MM,
  roughingDepthOfCutMm,
  widestRoughingEndMill,
} from '../../../../../modules/bom-items/costing/cam/planner-cutting-data';

describe("the calculators' roughing data is the CAM planner's", () => {
  const plannerFile = path.resolve(
    __dirname,
    '../../../../../../../cad-engine/cam/generate.py',
  );
  const planner = fs.existsSync(plannerFile)
    ? fs.readFileSync(plannerFile, 'utf8')
    : null;
  const inPlanner = planner ? it : it.skip;

  inPlanner(
    "holds the planner's roughing end mills, the widest first, down to D6",
    () => {
      const listed = /^END_MILLS = \(([^)]*)\)/m
        .exec(planner!)![1]
        .split(',')
        .map(Number)
        .filter((d) => d >= 6);
      expect([...ROUGHING_END_MILLS_MM]).toEqual(listed);
    },
  );

  inPlanner(
    "holds the planner's greatest depth of cut and each cutting group's depth over the diameter",
    () => {
      expect(AP_MAX_MM).toBe(Number(/^AP_MAX_MM = ([\d.]+)/m.exec(planner!)![1]));
      const groups = [
        ...planner!.matchAll(/^ {4}"(\w+)": \{\s*\n\s*"vc": [^\n]*"ap": ([\d.]+),/gm),
      ].map((m) => [m[1], Number(m[2])] as const);
      expect(groups.length).toBeGreaterThan(0);
      expect(Object.fromEntries(groups)).toEqual(AP_SHARE);
    },
  );

  it('takes the widest roughing end mill that goes into a cut, and none into one narrower than the smallest', () => {
    expect(widestRoughingEndMill(300)).toBe(25);
    expect(widestRoughingEndMill(25)).toBe(25);
    expect(widestRoughingEndMill(24.9)).toBe(20);
    expect(widestRoughingEndMill(11)).toBe(10);
    expect(widestRoughingEndMill(6)).toBe(6);
    expect(widestRoughingEndMill(5.9)).toBeNull();
  });

  it("cuts the cutter's own share of its diameter deep, at most the flute length", () => {
    expect(roughingDepthOfCutMm('aluminium', 10)).toBe(10);
    expect(roughingDepthOfCutMm('aluminium', 25)).toBe(25);
    expect(roughingDepthOfCutMm('stainless', 10)).toBe(7);
    expect(roughingDepthOfCutMm('titanium', 16)).toBe(8);
    expect(roughingDepthOfCutMm('steel', 3)).toBe(3);
  });
});
