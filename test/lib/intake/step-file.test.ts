import { describe, expect, it } from "vitest";

import { isOnePartStep } from "@/lib/intake/step-file";

const HEAD = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('part'),'2;1');\nENDSEC;\nDATA;\n";
const ONE_PART = `${HEAD}#10=PRODUCT('Back cover','Back cover','',(#2));\n#20=MANIFOLD_SOLID_BREP('',#21);\nENDSEC;\nEND-ISO-10303-21;\n`;
const ASSEMBLY = `${HEAD}#10=PRODUCT('Housing','Housing','',(#2));\n#11=PRODUCT('Lid','Lid','',(#2));\n#30=NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','Lid','',#12,#13,$);\nENDSEC;\nEND-ISO-10303-21;\n`;

describe("whether a STEP file is one part", () => {
  it("is, when nothing in it places one part inside another", async () => {
    expect(await isOnePartStep(new File([ONE_PART], "Back cover.STEP"))).toBe(true);
  });

  it("is not, for an assembly, however its entity is written", async () => {
    expect(await isOnePartStep(new File([ASSEMBLY], "housing.step"))).toBe(false);
    expect(await isOnePartStep(new File([ASSEMBLY.toLowerCase()], "housing.step"))).toBe(false);
  });

  it("finds the placing where the file is read in pieces and the word is cut in two between them", async () => {
    const piece = 4 * 1024 * 1024;
    const before = `${HEAD}${" ".repeat(piece - HEAD.length - 12)}`;                       // the word begins 12 characters before the first piece ends
    const cut = new File([`${before}#30=NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','Lid','',#12,#13,$);\n`], "large.step");
    expect(cut.size).toBeGreaterThan(piece);
    expect(await isOnePartStep(cut)).toBe(false);
    expect(await isOnePartStep(new File([`${before}${ONE_PART}`], "large-part.step"))).toBe(true);
  });

  it("is not taken as one part when it is empty or cannot be read: it is then imported as it is", async () => {
    expect(await isOnePartStep(new File([], "empty.step"))).toBe(false);
    expect(await isOnePartStep({ size: 10, slice: () => { throw new Error("gone"); } })).toBe(false);
  });
});
