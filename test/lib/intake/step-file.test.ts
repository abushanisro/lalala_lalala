import { describe, expect, it } from "vitest";

import { isOnePartStep, stepMaterial } from "@/lib/intake/step-file";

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

describe("the material a STEP file states for its part", () => {
  // As a CAD system writes a part's material: a property whose representation is a text entry.
  const material = (name: string, at = 100) => `#${at}=PROPERTY_DEFINITION('material property','material name',#5);\n#${at + 1}=PROPERTY_DEFINITION_REPRESENTATION(#${at},#${at + 2});\n`
    + `#${at + 2}=REPRESENTATION('material name',(#${at + 3}),#9);\n#${at + 3}=DESCRIPTIVE_REPRESENTATION_ITEM('${name}','${name}');\n`;
  const part = (inside: string) => `${HEAD}#10=PRODUCT('Bracket','Bracket','',(#2));\n${inside}ENDSEC;\nEND-ISO-10303-21;\n`;

  it("is the value of its material name property, as written", async () => {
    expect(await stepMaterial(new File([part(material("Aluminum 6061 T6"))], "bracket.step"))).toBe("Aluminum 6061 T6");
    expect(await stepMaterial(new File([part(material("Acetal Resin, White"))], "bush.stp"))).toBe("Acetal Resin, White");
    // However the entities are spaced and ordered, and with a quote in the name.
    const loose = part(`#203 = DESCRIPTIVE_REPRESENTATION_ITEM ( 'Steel ''C45''' ,\n  'Steel ''C45''' ) ;\n#202 = REPRESENTATION ( 'material name' , ( #203 ) , #9 ) ;\n`);
    expect(await stepMaterial(new File([loose], "shaft.step"))).toBe("Steel 'C45'");
  });

  it("is none when the file states no material, or only other properties", async () => {
    expect(await stepMaterial(new File([ONE_PART], "Back cover.STEP"))).toBeNull();
    const density = part(`#300=REPRESENTATION('density',(#301),#9);\n#301=MEASURE_REPRESENTATION_ITEM('density measure',POSITIVE_RATIO_MEASURE(2700.),#8);\n#302=DESCRIPTIVE_REPRESENTATION_ITEM('finish','Anodised');\n`);
    expect(await stepMaterial(new File([density], "plate.step"))).toBeNull();
  });

  it("is none when the file states more than one: which part each is of is not read here", async () => {
    expect(await stepMaterial(new File([part(material("Aluminum 6061 T6") + material("Acetal Resin, White", 200))], "two.step"))).toBeNull();
    // The same material stated twice is one material.
    expect(await stepMaterial(new File([part(material("Aluminum 6061 T6") + material("Aluminum 6061 T6", 200))], "twice.step"))).toBe("Aluminum 6061 T6");
  });

  it("is found where the file is read in pieces and an entity is cut in two between them", async () => {
    const piece = 4 * 1024 * 1024;
    const entry = material("Aluminum 6061 T6");
    const before = `${HEAD}${" ".repeat(piece - HEAD.length - entry.length + 30)}`;        // the text entry begins before the first piece ends, and ends after it
    const cut = new File([`${before}${entry}ENDSEC;\n`], "large.step");
    expect(cut.size).toBeGreaterThan(piece);
    expect(await stepMaterial(cut)).toBe("Aluminum 6061 T6");
  });

  it("is none for a file that is empty or cannot be read", async () => {
    expect(await stepMaterial(new File([], "empty.step"))).toBeNull();
    expect(await stepMaterial({ size: 10, slice: () => { throw new Error("gone"); } })).toBeNull();
  });
});
