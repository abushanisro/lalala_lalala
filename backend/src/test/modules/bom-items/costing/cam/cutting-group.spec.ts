import { cuttingGroupOf, maxSpindleRpm } from '../../../../../modules/bom-items/costing/cam/cutting-group';

describe('the cutting-data group a generated NC program cuts a material with', () => {
  it.each([
    ['Aluminium 6061-T6', 'aluminium'], ['AL 7075', 'aluminium'], ['LM6', 'aluminium'],
    ['Stainless Steel 304', 'stainless'], ['SS316L', 'stainless'], ['17-4 PH', 'stainless'],
    ['Titanium Grade 5', 'titanium'], ['Ti-6Al-4V', 'titanium'], ['Inconel 718', 'titanium'],
    ['Grey Cast Iron FG 260', 'cast_iron'], ['Ductile Iron', 'cast_iron'], ['EN-GJS-400-15', 'cast_iron'],
    ['EN8', 'steel'], ['42CrMo4', 'steel'], ['C45', 'steel'],
  ])('%s is cut as %s', (text, group) => {
    expect(cuttingGroupOf(text)).toBe(group);
  });

  it('reads the grade and the material together, and cuts an unnamed or unknown material as steel', () => {
    expect(cuttingGroupOf(null, 'Aluminium')).toBe('aluminium');
    expect(cuttingGroupOf('6082', undefined)).toBe('aluminium');
    expect(cuttingGroupOf(undefined, '')).toBe('steel');
    expect(cuttingGroupOf('Unobtainium')).toBe('steel');
  });

  it('the top spindle speed is the machine record\'s own, or none', () => {
    expect(maxSpindleRpm({ spindle_speed_rpm: 8000 })).toBe(8000);
    expect(maxSpindleRpm({ spindle_speed_rpm: '12000' })).toBe(12000);
    expect(maxSpindleRpm({})).toBeNull();
    expect(maxSpindleRpm(null)).toBeNull();
    expect(maxSpindleRpm({ spindle_speed_rpm: 0 })).toBeNull();
  });
});
