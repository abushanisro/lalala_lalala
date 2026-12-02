import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';

import { offeredCostedProcessGroups, parseOfferedProcessGroups } from '../../../../modules/bom-items/costing/shared/core/offered-process-groups';
import { appliedCastingFamily, costedProcessGroups } from '../../../../modules/bom-items/costing/shared/core/part-family-process-group';
import { MaterialResolutionService } from '../../../../modules/bom-items/services/material-resolution.service';
import type { BOMItemResponseDto } from '../../../../modules/bom-items/dto/bom-item-response.dto';

// Which process a part is costed as. The Back cover defect: Process set to Die Casting, a plastic left as its material,
// and the cost came back as an injection moulding route under a "Die Casting" heading.
const service = new MaterialResolutionService(null as never);
const resolveWith = (resolver: MaterialResolutionService, item: Partial<BOMItemResponseDto>, grade: string | null, geometryFamily?: string) =>
  resolver.resolveEffectiveFamily({
    item: { ...item, familyClassification: geometryFamily ?? item.familyClassification } as BOMItemResponseDto,
    fg: null, grade, sheetThicknessMm: 0,
  });
const resolve = (item: Partial<BOMItemResponseDto>, grade: string | null, geometryFamily?: string) => resolveWith(service, item, grade, geometryFamily);

describe('the process a part is costed as', () => {
  it('is the Process the engineer chose, whatever the material', () => {
    const r = resolve({ scenarioOverrides: { processGroup: 'Die Casting' } }, 'Generic ABS, Fittings', 'die_cast');
    expect(r).toEqual({ family: 'die_cast', familySource: 'process', warning: null });
  });

  it('is the chosen Process even before the part is re-analysed as it', () => {
    expect(resolve({ scenarioOverrides: { processGroup: 'Casting Investment' } }, 'Aluminium 6061', 'milled').family).toBe('investment_cast');
  });

  it('keeps the geometry family among the families of the chosen Process (Machining: milled / turned)', () => {
    expect(resolve({ scenarioOverrides: { processGroup: 'Machining' } }, 'Aluminium 6061', 'turned').family).toBe('turned');
    expect(resolve({ scenarioOverrides: { processGroup: 'Machining' } }, 'Nylon, Type 66', 'sheet_metal').family).toBe('milled');
  });

  it('is the family override before the chosen Process', () => {
    const r = resolve({ manufacturingFamilyOverride: 'milled', scenarioOverrides: { processGroup: 'Die Casting' } }, 'ABS', 'die_cast');
    expect(r.familySource).toBe('override');
    expect(r.family).toBe('milled');
  });

  it('follows the material, then the geometry, when no Process with a cost model is chosen', () => {
    const plastic = resolve({}, 'Generic ABS, Fittings', 'die_cast');
    expect(plastic.family).toBe('plastic_molded');
    expect(plastic.familySource).toBe('material');
    expect(plastic.warning).toContain('thermoplastic');
    expect(resolve({}, 'Aluminium 6061', 'milled')).toEqual({ family: 'milled', familySource: 'geometry', warning: null });
  });

  it('is not costed when the chosen Process has no cost model, and names the processes that have one', () => {
    const r = resolve({ scenarioOverrides: { processGroup: 'Sheet Plastic' } }, 'Generic ABS, Fittings', 'milled');
    expect(r.family).toBe('unknown');
    expect(r.familySource).toBe('process');
    expect(r.warning).toBe('The Process "Sheet Plastic" has no cost model yet, so this part is not costed. Set its Process to one that has: 2-Model Machining, Additive Manufacturing, Assembly, Assembly Molding, Assembly Plastic Molding, Bar and Tube Fabrication, Casting, Casting Investment, Composites, Die Casting, Forging, Machining, Multi-Spindle Machining, PCB, Part Assembly, Plastic Molding, Powder Metal, Rapid Prototyping, Roto & Blow Molding, Sand Casting, Sheet Metal, Sheet Metal - Hydroforming, Sheet Metal Roll Forming, Stock Machining.');
  });

  it('a Powder Metal part is a powder metal part, whatever its material or last analysis', () => {
    expect(resolve({ scenarioOverrides: { processGroup: 'Powder Metal' } }, 'F-0005', 'milled')).toEqual({ family: 'powder_metal', familySource: 'process', warning: null });
  });

  it('a 2-Model Machining part is machined from its source component, whatever its material or last analysis', () => {
    expect(resolve({ scenarioOverrides: { processGroup: '2-Model Machining' } }, 'Aluminum, A356', 'sand_cast')).toEqual({ family: 'two_model', familySource: 'process', warning: null });
  });

  it('an Assembly item is costed as its assembly work: by its Process, or by being an assembly in the BOM when it has no Process', () => {
    expect(resolve({ scenarioOverrides: { processGroup: 'Assembly' } }, null, 'milled')).toEqual({ family: 'assembly', familySource: 'process', warning: null });
    expect(resolve({ itemType: 'assembly' as never }, null)).toEqual({ family: 'assembly', familySource: 'process', warning: null });
    expect(resolve({ itemType: 'sub_assembly' as never }, null)).toEqual({ family: 'assembly', familySource: 'process', warning: null });
    // A Process the engineer chose wins: an assembly set to Part Assembly is costed as its welding, one set to an uncosted Process says so.
    expect(resolve({ itemType: 'assembly' as never, scenarioOverrides: { processGroup: 'Part Assembly' } }, null)).toEqual({ family: 'part_assembly', familySource: 'process', warning: null });
    expect(resolve({ itemType: 'assembly' as never, scenarioOverrides: { processGroup: 'Sheet Plastic' } }, null).family).toBe('unknown');
    expect(resolve({ itemType: 'child_part' as never }, null, 'milled').family).toBe('milled');
  });

  it('a Part Assembly part is costed as its welding, whatever its material or last analysis', () => {
    expect(resolve({ scenarioOverrides: { processGroup: 'Part Assembly' } }, 'Steel, Cold Worked, AISI 1020', 'sheet_metal')).toEqual({ family: 'part_assembly', familySource: 'process', warning: null });
  });

  it('a Multi-Spindle Machining part is a turned part (made from bar on a multi-spindle), even when it was last analysed as milled', () => {
    expect(resolve({ scenarioOverrides: { processGroup: 'Multi-Spindle Machining' } }, 'AISI 1006', 'milled')).toEqual({ family: 'turned', familySource: 'process', warning: null });
    expect(resolve({ scenarioOverrides: { processGroup: 'Multi-Spindle Machining' } }, 'AISI 1006', 'turned').family).toBe('turned');
  });

  it('a Stock Machining part is a machined part: the geometry picks among milled, turned and mill-turn, milled when it reads as none of them', () => {
    const stock = { scenarioOverrides: { processGroup: 'Stock Machining' } };
    expect(resolve(stock, 'Aluminum, ANSI 6061', 'turned')).toEqual({ family: 'turned', familySource: 'process', warning: null });
    expect(resolve(stock, 'Aluminum, ANSI 6061', 'mill_turn').family).toBe('mill_turn');
    expect(resolve(stock, 'Aluminum, ANSI 6061', 'milled').family).toBe('milled');
    // Last analysed as another process (a sheet-metal part moved to Stock Machining), or a plastic grade: still a machined part.
    expect(resolve(stock, 'Aluminum, AA 7003', 'sheet_metal').family).toBe('milled');
    expect(resolve(stock, 'Generic ABS, Fittings', 'plastic_molded').family).toBe('milled');
  });

  it('an Assembly Molding part is a molded plastic part (insert molding on the insert presses), whatever its last analysis', () => {
    expect(resolve({ scenarioOverrides: { processGroup: 'Assembly Molding' } }, 'Generic ABS, Fittings', 'milled')).toEqual({ family: 'plastic_molded', familySource: 'process', warning: null });
  });

  it('an Additive Manufacturing part is a printed part, whatever its material or last analysis', () => {
    expect(resolve({ scenarioOverrides: { processGroup: 'Additive Manufacturing' } }, 'Generic Stainless Steel, 17-4PH', 'milled')).toEqual({ family: 'additive', familySource: 'process', warning: null });
  });

  it('a Rapid Prototyping part is a part built layer by layer (priced in the Rapid Prototyping domain), whatever its material or last analysis', () => {
    expect(resolve({ scenarioOverrides: { processGroup: 'Rapid Prototyping' } }, 'Accura 25', 'milled')).toEqual({ family: 'additive', familySource: 'process', warning: null });
  });

  it('a Composites part is a composite laminate, whatever its material or last analysis', () => {
    expect(resolve({ scenarioOverrides: { processGroup: 'Composites' } }, 'Generic Ply Material', 'milled')).toEqual({ family: 'composite', familySource: 'process', warning: null });
  });

  it('a Forging part is a forged part, whatever its material or last analysis', () => {
    expect(resolve({ scenarioOverrides: { processGroup: 'Forging' } }, 'Steel, AISI 4140, Medium-Carbon', 'die_cast')).toEqual({ family: 'forged', familySource: 'process', warning: null });
  });

  // The Back cover part again: Process set to Casting (the generic casting process). It is analysed as a die casting, the casting family whose
  // feature catalog is the widest, and priced by every casting process (casting-process-choice.ts).
  it('a Casting part is a casting family: the one it was analysed as, else die casting', () => {
    const casting = { scenarioOverrides: { processGroup: 'Casting' } };
    expect(resolve(casting, 'ASTM A148 Grade 80-40', 'milled')).toEqual({ family: 'die_cast', familySource: 'process', warning: null });
    expect(resolve(casting, 'ASTM A148 Grade 80-40', 'sand_cast').family).toBe('sand_cast');
  });

  it('a process priced as a route of another group is costed as that group (hydroforming, roll forming: sheet metal)', () => {
    expect(resolve({ scenarioOverrides: { processGroup: 'Sheet Metal - Hydroforming' } }, 'SPCC', 'sheet_metal')).toEqual({ family: 'sheet_metal', familySource: 'process', warning: null });
    expect(resolve({ scenarioOverrides: { processGroup: 'Sheet Metal Roll Forming' } }, 'SPCC', 'milled')).toEqual({ family: 'sheet_metal', familySource: 'process', warning: null });
  });

  // Cannula Holder bottom: Process Casting, analysed as a die casting, quoted and applied as investment casting. Its Design Guidance read the
  // die-casting limits (none for a steel) and the die's cores.
  it('a Casting part is made by the casting process its saved operations are in', () => {
    expect(appliedCastingFamily(['Casting Investment', 'Machining'])).toBe('investment_cast');
    expect(appliedCastingFamily(['Sand Casting'])).toBe('sand_cast');
    expect(appliedCastingFamily(['Die Casting'])).toBe('die_cast');
    expect(appliedCastingFamily(['Machining'])).toBeNull();
    expect(appliedCastingFamily([])).toBeNull();
  });
});

// A customer's own server that costs Machining and Forging only (PROCESS_GROUPS). Every costing path asks this one function, so a part
// that points anywhere else, by a stored Process, its material or its shape, is not costed, and is never priced as another process.
describe('the process a part is costed as, where the deployment costs Machining and Forging only', () => {
  let limited: MaterialResolutionService;
  const resolveLimited = (item: Partial<BOMItemResponseDto>, grade: string | null, geometryFamily?: string) => resolveWith(limited, item, grade, geometryFamily);
  const OFFERED = 'Forging, Machining, Multi-Spindle Machining, Stock Machining';

  beforeAll(() => {
    process.env.PROCESS_GROUPS = 'Machining,Forging';
    limited = new MaterialResolutionService(null as never);
    delete process.env.PROCESS_GROUPS;
  });

  it('costs machined and forged parts exactly as everywhere else', () => {
    const cases: [Partial<BOMItemResponseDto>, string | null, string | undefined][] = [
      [{}, 'Aluminium 6061', 'milled'],
      [{}, 'Steel 4140', 'turned'],
      [{ scenarioOverrides: { processGroup: 'Machining' } }, 'Aluminium 6061', 'turned'],
      [{ scenarioOverrides: { processGroup: 'Stock Machining' } }, 'Aluminium 6061', 'mill_turn'],
      [{ scenarioOverrides: { processGroup: 'Multi-Spindle Machining' } }, 'Steel 12L14', 'milled'],
      [{ scenarioOverrides: { processGroup: 'Forging' } }, 'Steel 4140', 'milled'],
      [{ manufacturingFamilyOverride: 'turned' }, 'Steel 4140', 'milled'],
    ];
    for (const [item, grade, geometry] of cases) expect(resolveLimited(item, grade, geometry)).toEqual(resolve(item, grade, geometry));
  });

  it('does not cost a part whose shape reads as another process, and says which Processes it can be set to', () => {
    const r = resolveLimited({}, 'Steel CR4', 'sheet_metal');
    expect(r.family).toBe('unknown');
    expect(r.familySource).toBe('geometry');
    expect(r.warning).toBe(
      `This part is a Sheet Metal part by its shape, and this installation does not cost Sheet Metal, so it is not costed. If it is made another way, set its Process to one of: ${OFFERED}.`,
    );
  });

  it('does not cost a thermoplastic as a molded part: the material no longer routes it to a process this deployment lacks', () => {
    const r = resolveLimited({}, 'Generic ABS, Fittings', 'milled');
    expect(r).toMatchObject({ family: 'unknown', familySource: 'material' });
    expect(r.warning).toContain('is a Plastic Molding part by its material');
    // set to Machining by the engineer, the same plastic part is costed as a machined part
    expect(resolveLimited({ scenarioOverrides: { processGroup: 'Machining' } }, 'Generic ABS, Fittings', 'milled')).toEqual({ family: 'milled', familySource: 'process', warning: null });
  });

  it('does not cost a part whose stored Process is one this deployment does not offer', () => {
    for (const group of ['Die Casting', 'Casting', 'Sheet Metal', 'Sheet Metal - Hydroforming', 'Plastic Molding', '2-Model Machining', 'Additive Manufacturing', 'Assembly']) {
      const r = resolveLimited({ scenarioOverrides: { processGroup: group } }, 'Aluminium 6061', 'milled');
      expect([group, r.family, r.familySource]).toEqual([group, 'unknown', 'process']);
      expect(r.warning).toContain(`is a ${group} part by its Process, and this installation does not cost ${group}`);
      expect(r.warning).toContain(OFFERED);
    }
  });

  it('does not cost an assembly\'s own assembly work, nor a part forced to another family', () => {
    expect(resolveLimited({ itemType: 'assembly' as never }, null)).toMatchObject({ family: 'unknown', familySource: 'process' });
    const forced = resolveLimited({ manufacturingFamilyOverride: 'sheet_metal' }, 'Steel CR4', 'milled');
    expect(forced).toMatchObject({ family: 'unknown', familySource: 'override' });
    expect(forced.warning).toContain('by its family override');
  });

  it('names only the Processes it offers when the chosen one has no cost model at all', () => {
    const r = resolveLimited({ scenarioOverrides: { processGroup: 'Sheet Plastic' } }, 'Generic ABS, Fittings', 'milled');
    expect(r.warning).toBe(`The Process "Sheet Plastic" has no cost model yet, so this part is not costed. Set its Process to one that has: ${OFFERED}.`);
  });

  it('leaves a part whose family is not known yet as it is everywhere: unknown, with no word about the deployment', () => {
    expect(resolveLimited({}, 'Aluminium 6061')).toEqual(resolve({}, 'Aluminium 6061'));
  });

  // A cost run can name the family itself: a route comparison (forged, die cast), or each casting process of a part set to the generic
  // Casting. Those never asked the part's own family, so the same rule is applied to the family they name.
  it('prices a named family only when the deployment costs it, and the generic Casting only with every casting process', () => {
    const own = { family: 'milled', familySource: 'geometry' as const, warning: null };
    expect(limited.familyToPrice(undefined, own)).toBe(own);
    expect(limited.familyToPrice('forged', own)).toEqual({ ...own, family: 'forged' });
    expect(limited.familyToPrice('turned', own)).toEqual({ ...own, family: 'turned' });
    const refused = limited.familyToPrice('die_cast', own);
    expect(refused).toMatchObject({ family: 'unknown', familySource: 'geometry' });
    expect(refused.warning).toBe(`This installation does not cost Die Casting, so this part is not costed as it. It costs: ${OFFERED}.`);
    // a part that is already "not costed" keeps its own reason
    const already = { family: 'unknown', familySource: 'process' as const, warning: 'its own reason' };
    expect(limited.familyToPrice('sand_cast', already)).toEqual(already);

    expect(limited.costsProcessGroup('Casting')).toBe(false);
    expect(limited.costsProcessGroup('Forging')).toBe(true);
    expect(limited.costsProcessGroup('Stock Machining')).toBe(true);
  });

  it('prices any named family and Casting where the deployment costs everything', () => {
    const own = { family: 'milled', familySource: 'geometry' as const, warning: null };
    expect(service.familyToPrice('die_cast', own)).toEqual({ ...own, family: 'die_cast' });
    expect(service.familyToPrice(undefined, own)).toBe(own);
    expect(service.costsProcessGroup('Casting')).toBe(true);
  });

  it('does not start on a list that offers nothing (a mistyped name): every part would silently be "not costed"', () => {
    const start = (groups: string) => () => {
      process.env.PROCESS_GROUPS = groups;
      try {
        return new MaterialResolutionService(null as never);
      } finally {
        delete process.env.PROCESS_GROUPS;
      }
    };
    expect(start('Machning')).toThrow(/PROCESS_GROUPS names no process group that has a cost model \(Machning\)/);
    expect(start('Heat Treatment, Surface Treatment')).toThrow(/PROCESS_GROUPS/);
    expect(start('Machining')).not.toThrow();
    expect(start('')).not.toThrow();
  });

  it('offers these four Processes and no other for PROCESS_GROUPS=Machining,Forging', () => {
    expect(offeredCostedProcessGroups(parseOfferedProcessGroups('Machining,Forging'))).toEqual(OFFERED.split(', '));
  });

  it('is not what the on-premises template asks for: its PROCESS_GROUPS line is blank, so every process is costed on a customer\'s server', () => {
    const template = readFileSync(resolvePath(__dirname, '../../../../../../env/onprem.env.example'), 'utf8');
    const line = template.split('\n').find((l) => l.startsWith('PROCESS_GROUPS='));
    expect(line).toBe('PROCESS_GROUPS=');
    expect(parseOfferedProcessGroups(line?.slice('PROCESS_GROUPS='.length))).toBeNull();
    expect(offeredCostedProcessGroups(parseOfferedProcessGroups(line?.slice('PROCESS_GROUPS='.length)))).toEqual(costedProcessGroups());
  });
});

