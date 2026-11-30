import { describe, expect, it } from "vitest";

import type { AssemblyReport } from "@/lib/api/cad-uploads";
import type { WrittenAssemblyPlan } from "@/lib/api/intake-plans";
import { assemblyContext, assemblyWords, MOST_PLANNED_PARTS, planForPart } from "@/lib/intake/assembly";

/** A liner: a sleeve and two flanges in one assembly, as the engine reads it (camel-cased by the API). */
const report = (): AssemblyReport => ({
  status: "complete", inputs: [{ file: "liner.step", status: "ok", inside: null }], problems: [],
  parts: [
    { id: "0:2", name: "Sleeve", quantityTotal: 1, volumeMm3: 450_000, boundingBox: { length: 120, width: 180, height: 120 } },
    { id: "0:3", name: "Flange", quantityTotal: 2, volumeMm3: 300_000, boundingBox: { length: 160, width: 160, height: 20 } },
  ],
  assembly: [{ definition: "0:1", name: "Liner", kind: "assembly", quantity: 1, file: "liner.step", children: [
    { definition: "0:2", name: "Sleeve", kind: "part", quantity: 1, file: "liner.step", children: [] },
    { definition: "0:3", name: "Flange", kind: "part", quantity: 2, file: "liner.step", children: [] },
  ] }],
});

describe("a CAD file as the planner is told it", () => {
  it("lists each distinct part by its definition, the most used first, its size largest side first, and the assembly it sits in", () => {
    expect(assemblyContext("liner.zip", report())).toEqual({
      file: "liner.zip", partsTotal: 2,
      parts: [
        { key: "0:3", name: "Flange", quantity: 2, sizeMm: [160, 160, 20], volumeMm3: 300_000, within: "Liner" },
        { key: "0:2", name: "Sleeve", quantity: 1, sizeMm: [180, 120, 120], volumeMm3: 450_000, within: "Liner" },
      ],
    });
  });

  it("caps the list and keeps the total, and leaves out a size or volume the engine could not measure", () => {
    const many: AssemblyReport = { ...report(), parts: Array.from({ length: 80 }, (_, n) => ({ id: `0:${n}`, name: `P${n}`, quantityTotal: 1, boundingBox: null })) };
    const context = assemblyContext("big.zip", many);
    expect(context.parts).toHaveLength(MOST_PLANNED_PARTS);
    expect(context.partsTotal).toBe(80);
    expect(context.parts[0]).toMatchObject({ sizeMm: null, volumeMm3: null, within: "" });
  });

  it("is said in a sentence: how many parts, the largest and the most used", () => {
    expect(assemblyWords(assemblyContext("liner.zip", report()))).toBe("Read liner.zip: 2 distinct parts, with their true sizes from the CAD. The largest is Sleeve (180 × 120 × 120 mm). The most used is Flange, 2 per product.");
  });
});

describe("the plan's choice for a part", () => {
  const plan: WrittenAssemblyPlan = {
    name: "Liner", location: "India", annualVolume: 5000, productionLifeYears: 5, fallback: { processGroup: "Machining", materialGrade: "Aluminum, ANSI 6061" },
    parts: [{ key: "0:2", processGroup: "Sand Casting", materialGrade: "Generic Aluminum, AA 380", why: "A thick sleeve is cast." }],
    understood: "", decisions: [], costing: "", open: [], sources: [],
  };
  it("is its own when the plan named it, else the fallback", () => {
    expect(planForPart(plan, "0:2")).toEqual({ processGroup: "Sand Casting", materialGrade: "Generic Aluminum, AA 380", why: "A thick sleeve is cast." });
    expect(planForPart(plan, "0:3")).toEqual({ processGroup: "Machining", materialGrade: "Aluminum, ANSI 6061", why: "As the plan's other parts." });
  });
});
