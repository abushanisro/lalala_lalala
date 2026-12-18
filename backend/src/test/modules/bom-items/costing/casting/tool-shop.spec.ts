import {
  REFERENCE_TOOL_SHOP_LOCATION,
  resolveToolShop,
  toolShopKeysOf,
  toolShopLocationSlug,
  toolShopRowsFor,
} from '../../../../../modules/bom-items/costing/casting/tool-shop';

const usaSettings = [
  {
    name: 'Default',
    designRateUsdPerHr: 64.73,
    machiningRateUsdPerHr: 100.55,
    assemblyRateUsdPerHr: 76.81,
    tryoutRateUsdPerHr: 76.81,
    defaultToolMaterialName: 'AISI P20',
  },
];
const usaSteel = [{ name: 'AISI P20', materialCostUsdPerKg: 1.86, densityKgPerM3: 7850 }];
const indiaSettings = [
  {
    ...usaSettings[0],
    designRateUsdPerHr: 6.4733,
    machiningRateUsdPerHr: 8.0916,
    assemblyRateUsdPerHr: 3.7761,
    tryoutRateUsdPerHr: 16.1833,
  },
];
const indiaSteel = [
  { name: 'AISI P20', materialCostUsdPerKg: 1.942, densityKgPerM3: 7850 },
];
const reference = [
  { key: 'digital_factory_settings_usa', raw: { rows: usaSettings } },
  { key: 'digital_factory_tool_materials_usa', raw: { rows: usaSteel } },
];
const withIndia = [
  ...reference,
  { key: 'digital_factory_settings_india', raw: { rows: indiaSettings } },
  { key: 'digital_factory_tool_materials_india', raw: { rows: indiaSteel } },
];

describe("the staged keys of a location's own tool shop", () => {
  it("are written from the location's name", () => {
    expect(toolShopKeysOf('India')).toEqual({
      settings: 'digital_factory_settings_india',
      materials: 'digital_factory_tool_materials_india',
    });
    expect(toolShopLocationSlug(' W. Europe ')).toBe('w_europe');
  });

  it("are none for the reference's location and for no location", () => {
    expect([
      toolShopKeysOf('USA'),
      toolShopKeysOf('usa'),
      toolShopKeysOf(''),
      toolShopKeysOf(null),
      toolShopKeysOf(undefined),
    ]).toEqual([null, null, null, null, null]);
  });
});

describe('the tool shop of a costing location', () => {
  it("is its own where one is staged, under the reference's key names", () => {
    const own = toolShopRowsFor(withIndia, 'India');
    expect(own.location).toBe('India');
    expect(own.rows['digital_factory_settings_usa']).toBe(indiaSettings);
    expect(own.rows['digital_factory_tool_materials_usa']).toBe(indiaSteel);
    expect(resolveToolShop(own.rows, 'Default', own.location).shop).toMatchObject({
      location: 'India',
      designUsdPerHr: 6.4733,
      machiningUsdPerHr: 8.0916,
      assemblyUsdPerHr: 3.7761,
      tryoutUsdPerHr: 16.1833,
      toolSteel: { name: 'AISI P20', usdPerKg: 1.942 },
    });
  });

  it("is the reference's for the reference's location, for a location with none, and for no location", () => {
    for (const location of ['USA', 'China', null, undefined]) {
      const own = toolShopRowsFor(withIndia, location);
      expect(own.location).toBe(REFERENCE_TOOL_SHOP_LOCATION);
      expect(own.rows['digital_factory_settings_usa']).toBe(usaSettings);
      expect(own.rows['digital_factory_tool_materials_usa']).toBe(usaSteel);
    }
    expect(toolShopRowsFor(reference, 'India').location).toBe('USA');
    expect(resolveToolShop(toolShopRowsFor(reference, 'India').rows).shop).toMatchObject({
      location: 'USA',
      machiningUsdPerHr: 100.55,
    });
  });

  it("takes its own rates with the reference's steel where only the rates are staged, and is the reference's shop where only the steel is", () => {
    const ratesOnly = toolShopRowsFor(
      [
        ...reference,
        { key: 'digital_factory_settings_india', raw: { rows: indiaSettings } },
      ],
      'India',
    );
    expect([
      ratesOnly.location,
      ratesOnly.rows['digital_factory_settings_usa'],
      ratesOnly.rows['digital_factory_tool_materials_usa'],
    ]).toEqual(['India', indiaSettings, usaSteel]);
    const steelOnly = toolShopRowsFor(
      [
        ...reference,
        { key: 'digital_factory_tool_materials_india', raw: { rows: indiaSteel } },
      ],
      'India',
    );
    expect([steelOnly.location, steelOnly.rows['digital_factory_settings_usa']]).toEqual([
      'USA',
      usaSettings,
    ]);
  });

  it('reads a table staged as a bare list, and takes an empty one as not staged', () => {
    expect(
      toolShopRowsFor([{ key: 'digital_factory_settings_usa', raw: usaSettings }], 'USA')
        .rows['digital_factory_settings_usa'],
    ).toBe(usaSettings);
    const empty = toolShopRowsFor(
      [...reference, { key: 'digital_factory_settings_india', raw: { rows: [] } }],
      'India',
    );
    expect([empty.location, empty.rows['digital_factory_settings_usa']]).toEqual([
      'USA',
      usaSettings,
    ]);
    expect(
      toolShopRowsFor([], 'India').rows['digital_factory_settings_usa'],
    ).toBeUndefined();
  });
});
