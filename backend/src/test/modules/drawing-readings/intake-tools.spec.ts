import { NotFoundException } from '@nestjs/common';

import { INTAKE_TOOLS, IntakeToolRunner, MAX_PICKED, MAX_ROWS, pickedCard, pickedFrom, type IntakeToolServices } from '../../../modules/drawing-readings/intake-tools';

const caller = { userId: 'u', accessToken: 't' };
/** The five services, each answering from what the test gives it and recording what it was asked. */
function services(over: Partial<Record<keyof IntakeToolServices, Record<string, jest.Mock>>> = {}) {
  const none = { findAll: jest.fn().mockResolvedValue({}), findOne: jest.fn().mockResolvedValue({}) };
  return { materials: none, rates: none, vendors: none, processes: none, calculators: none, ...over } as unknown as IntakeToolServices & Record<string, Record<string, jest.Mock>>;
}
const read = (content: string) => JSON.parse(content) as Record<string, unknown>;

describe('the Master Data tools', () => {
  it('are five read-only Master Data lookups and one of the work the person picked, each taking only the inputs it names', () => {
    expect(INTAKE_TOOLS.map(tool => tool.name)).toEqual(['search_raw_materials', 'search_machine_rates', 'search_vendors', 'list_processes', 'search_calculators', 'read_your_work']);
    for (const tool of INTAKE_TOOLS) {
      expect(tool.input_schema).toMatchObject({ type: 'object', additionalProperties: false });
      expect(tool.description).toMatch(tool.name === 'read_your_work' ? /the person picked/ : /Master Data/);
      expect(tool.name).not.toMatch(/create|update|delete|set|write/);
    }
  });

  it('gives a material\'s stored cost with its unit, and only the fields that hold something', async () => {
    const materials = { findAll: jest.fn().mockResolvedValue({ total: 31, items: [{ id: 'm1', material: 'Generic ABS', materialGrade: 'High impact', cost: 2.31, currency: 'USD', costUsa: 2.31, costIndia: undefined, densityKgM3: 1050, astmStandard: null, userId: null }] }) };
    const out = await new IntakeToolRunner(services({ materials }), caller).run('search_raw_materials', { search: '  ABS ', limit: 3 });
    expect(materials.findAll).toHaveBeenCalledWith({ limit: 3, search: 'ABS' }, 'u', 't');
    expect(read(out.content)).toEqual({
      unit: 'cost is per kg in `currency`; costUsa and the other country costs are USD per kg', total: 31,
      materials: [{ id: 'm1', material: 'Generic ABS', materialGrade: 'High impact', densityKgM3: 1050, cost: 2.31, currency: 'USD', costUsa: 2.31 }],
    });
    expect(out.looked).toBe('Raw Materials: "ABS", 1 of 31 records');
    expect(out.isError).toBeUndefined();
  });

  it('says a process group is not one with materials, and gives none, when the search names a group no material is linked to', async () => {
    // The search itself drops a filter it cannot apply and answers with every material on record: the model took those for the group's.
    const materials = {
      findAll: jest.fn().mockResolvedValue({ total: 1925, processMaterialGroups: [], items: [{ id: 'm1', material: 'Aluminum, ANSI 1050A' }] }),
      processMaterialGroups: jest.fn().mockResolvedValue([
        { processGroup: 'Plastic Molding', materialGroup: 'Plastic & Rubber' }, { processGroup: 'Die Casting', materialGroup: 'Die Casting' }, { processGroup: 'Plastic Molding', materialGroup: 'Sheet Plastic' },
      ]),
    };
    const out = await new IntakeToolRunner(services({ materials }), caller).run('search_raw_materials', { search: 'polyurethane', processGroup: 'Vacuum Casting' });
    expect(out.isError).toBe(true);
    expect(read(out.content)).toEqual({ error: 'No materials are on record for a process group named "Vacuum Casting", so nothing was searched. Process groups with materials: Die Casting, Plastic Molding.' });
    expect(out.looked).toBe('Raw Materials: "polyurethane" in Vacuum Casting, not a process group with materials');

    // A group that has materials is searched as before, whatever the search finds.
    const known = { findAll: jest.fn().mockResolvedValue({ total: 0, processMaterialGroups: ['Plastic & Rubber'], items: [] }), processMaterialGroups: jest.fn() };
    const found = await new IntakeToolRunner(services({ materials: known }), caller).run('search_raw_materials', { search: 'unobtainium', processGroup: 'Plastic Molding' });
    expect(found.isError).toBeUndefined();
    expect(found.looked).toBe('Raw Materials: "unobtainium" in Plastic Molding, 0 records');
    expect(known.processMaterialGroups).not.toHaveBeenCalled();
  });

  it('gives a machine\'s hour rates with their units, kept to a place and a process group when asked', async () => {
    const rates = { findAll: jest.fn().mockResolvedValue({ total: 1, records: [{ id: 'r1', machineName: 'Toyo TM-180H2', location: 'India', processGroup: 'Plastic Molding', mhrUsdPerHour: 14.2, usdLaborRatePerHr: 3.1, landedMachineCost: 90000, operators: 1 }] }) };
    const out = await new IntakeToolRunner(services({ rates }), caller).run('search_machine_rates', { search: 'toyo', location: 'India', processGroup: 'Plastic Molding' });
    expect(rates.findAll).toHaveBeenCalledWith({ limit: 8, search: 'toyo', location: 'India', processGroup: 'Plastic Molding' }, 'u', 't');
    expect(read(out.content).machines).toEqual([{ id: 'r1', machineName: 'Toyo TM-180H2', location: 'India', processGroup: 'Plastic Molding', mhrUsdPerHour: 14.2, usdLaborRatePerHr: 3.1, operators: 1 }]);
    expect(String(read(out.content).unit)).toMatch(/mhrUsdPerHour is the machine hour rate in USD per hour/);
    expect(out.looked).toBe('HR Rates: "toyo" in Plastic Molding, India, 1 record');
  });

  it('lists vendors and processes, and says so when there are none', async () => {
    const vendors = { findAll: jest.fn().mockResolvedValue({ total: 0, vendors: [] }) };
    const processes = { findAll: jest.fn().mockResolvedValue({ count: 2, processes: [{ id: 'p1', processName: 'Injection Molding', processCategory: 'Plastic Molding', description: null }, { id: 'p2', processName: 'Gate Trimming', processCategory: 'Plastic Molding' }] }) };
    const runner = new IntakeToolRunner(services({ vendors, processes }), caller);
    const none = await runner.run('search_vendors', { country: 'India' });
    expect(vendors.findAll).toHaveBeenCalledWith({ limit: 8, country: 'India' }, 'u', 't');
    expect(read(none.content)).toEqual({ total: 0, vendors: [] });
    expect(none.looked).toBe('Vendors: all in India, 0 records');
    const listed = await runner.run('list_processes', { search: 'mold', category: 'Plastic Molding' });
    expect(read(listed.content).processes).toEqual([{ id: 'p1', processName: 'Injection Molding', processCategory: 'Plastic Molding' }, { id: 'p2', processName: 'Gate Trimming', processCategory: 'Plastic Molding' }]);
    expect(listed.looked).toBe('Process: "mold" in Plastic Molding, 2 records');
  });

  it('finds calculators, and reads one in full with its inputs and formulas', async () => {
    const calculators = {
      findAll: jest.fn().mockResolvedValue({ total: 1, calculators: [{ id: 'c1', name: 'Injection cycle time', description: 'Fill, pack and cooling.', calc_category: 'process', process_groups: ['Plastic Molding'], display_config: {} }] }),
      findOne: jest.fn().mockResolvedValue({ id: 'c1', name: 'Injection cycle time', fields: [{ field_name: 'wall', display_label: 'Nominal wall', unit: 'mm', default_value: null, id: 'f1' }], formulas: [{ formula_name: 'cooling', formula_expression: 'wall * wall / k', output_unit: 's', id: 'x1' }] }),
    };
    const runner = new IntakeToolRunner(services({ calculators }), caller);
    const list = await runner.run('search_calculators', { search: 'cycle' });
    expect(calculators.findAll).toHaveBeenCalledWith({ limit: 8, summary: true, search: 'cycle' }, 'u', 't');
    expect(read(list.content).calculators).toEqual([{ id: 'c1', name: 'Injection cycle time', description: 'Fill, pack and cooling.', calc_category: 'process', process_groups: ['Plastic Molding'] }]);
    const one = await runner.run('search_calculators', { calculatorId: 'c1' });
    expect(calculators.findOne).toHaveBeenCalledWith('c1', 'u', 't');
    expect(read(one.content)).toMatchObject({ inputs: [{ field_name: 'wall', display_label: 'Nominal wall', unit: 'mm' }], formulas: [{ formula_name: 'cooling', formula_expression: 'wall * wall / k', output_unit: 's' }] });
    expect(one.looked).toBe('Calculators: Injection cycle time in full');
  });

  it('keeps a lookup small: at most twelve records, eight unless asked', async () => {
    const materials = { findAll: jest.fn().mockResolvedValue({ total: 0, items: [] }) };
    const runner = new IntakeToolRunner(services({ materials }), caller);
    for (const [asked, taken] of [[undefined, 8], [500, MAX_ROWS], [0, 8], ['many', 8], [5, 5]] as const) {
      await runner.run('search_raw_materials', { limit: asked });
      expect((materials.findAll.mock.calls.at(-1) as [{ limit: number }])[0].limit).toBe(taken);
    }
  });

  it('tells the model a lookup failed, without the server\'s own words unless they were meant for a person', async () => {
    const calculators = { findAll: jest.fn(), findOne: jest.fn().mockRejectedValue(new NotFoundException('Calculator not found')) };
    const rates = { findAll: jest.fn().mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:5432')) };
    const runner = new IntakeToolRunner(services({ calculators, rates }), caller);
    expect(await runner.run('search_calculators', { calculatorId: 'nope' })).toEqual({ content: '{"error":"Calculator not found"}', isError: true, looked: 'search_calculators: not read' });
    expect((await runner.run('search_machine_rates', {})).content).toBe('{"error":"The lookup did not answer."}');
    expect(await runner.run('drop_tables', {})).toMatchObject({ isError: true, content: '{"error":"There is no tool called drop_tables."}' });
  });
});


describe('the work the person picked to compare with', () => {
  const BOM = 'bom:11111111-1111-4111-8111-111111111111', PART = 'part:22222222-2222-4222-8222-222222222222';
  const work = () => ({
    boms: { findOne: jest.fn().mockResolvedValue({ id: '11111111-1111-4111-8111-111111111111', name: 'Liner Archive', totalCost: 412.7, status: 'active' }) },
    items: {
      findOne: jest.fn().mockResolvedValue({ id: '22222222-2222-4222-8222-222222222222', bomId: '11111111-1111-4111-8111-111111111111', name: 'LINEAR BRACKET' }),
      findAll: jest.fn().mockResolvedValue({ items: [
        { id: 'a1', name: 'liner', itemType: 'assembly' },
        { id: '22222222-2222-4222-8222-222222222222', name: 'LINEAR BRACKET', partNumber: 'LB-9', itemType: 'child_part', quantity: 2, annualVolume: 5000, materialGrade: 'Generic Aluminum, AA 380',
          maxLength: 41.2, maxWidth: 90.05, maxHeight: 30, computedCost: 30.41, computedCostCurrency: 'USD', scenarioOverrides: { processGroup: 'Machining' }, file3dPath: 'p.step' },
      ] }),
    },
  });

  it('reads a picked BOM and a picked part as the person, each part with its process, material, true size and stored cost', async () => {
    const w = work();
    const runner = new IntakeToolRunner({ ...services(), work: w } as unknown as IntakeToolServices, { ...caller, picked: [BOM, PART] });
    const bom = await runner.run('read_your_work', { id: BOM });
    expect(w.boms.findOne).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', 'u', 't');
    const bracket = { name: 'LINEAR BRACKET', partNumber: 'LB-9', itemType: 'child_part', quantity: 2, annualVolume: 5000, processGroup: 'Machining', materialGrade: 'Generic Aluminum, AA 380',
      sizeMm: [90.1, 41.2, 30], unitCost: 30.41, currency: 'USD', hasModel: true };
    expect(read(bom.content)).toMatchObject({ bom: { name: 'Liner Archive', totalCost: 412.7 }, parts: [bracket] });   // the assembly is made of its parts
    expect(bom.looked).toBe('Your work: BOM Liner Archive, 1 record');
    const part = await runner.run('read_your_work', { id: PART });
    expect(read(part.content)).toMatchObject({ part: bracket });
  });

  it('reads nothing the person did not pick, and nothing at all without the services', async () => {
    const w = work();
    const runner = new IntakeToolRunner({ ...services(), work: w } as unknown as IntakeToolServices, { ...caller, picked: [PART] });
    const refused = await runner.run('read_your_work', { id: BOM });
    expect(refused.isError).toBe(true);
    expect(w.boms.findOne).not.toHaveBeenCalled();
    expect((await new IntakeToolRunner(services(), { ...caller, picked: [PART] }).run('read_your_work', { id: PART })).isError).toBe(true);
  });

  it('takes the picks a request sends, checked and capped, and tells the model what to do with them', () => {
    const many = Array.from({ length: 8 }, (_, n) => ({ id: `part:00000000-0000-4000-8000-00000000000${n}`, name: `P${n}` }));
    expect(pickedFrom(JSON.stringify([{ id: BOM, name: 'Liner Archive' }, { id: 'bom:not-an-id', name: 'x' }, { id: BOM, name: 'again' }]))).toEqual([{ id: BOM, name: 'Liner Archive' }]);
    expect(pickedFrom(many)).toHaveLength(MAX_PICKED);
    expect(pickedFrom('not json')).toEqual([]);
    const card = pickedCard([{ id: BOM, name: 'Liner Archive' }]).join('\n');
    expect(card).toContain(`- [${BOM}] Liner Archive (a BOM)`);
    expect(card).toContain('never a cost of your own');
    expect(card).toContain('recommend making it the same way');
    expect(pickedCard([])).toEqual([]);
  });
});
