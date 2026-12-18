import { isDesignationOf } from '../../../../modules/bom-items/services/material-resolution.service';

describe("a grade is a material's designation whatever separates its parts", () => {
  it('matches the designation after the comma of a material name, with spaces, hyphens or neither, in any case', () => {
    expect(isDesignationOf('Ti 6Al 4V', 'Titanium, Ti-6Al-4V')).toBe(true);
    expect(isDesignationOf('ti-6al-4v', 'Generic Titanium, Ti-6Al-4V')).toBe(true);
    expect(isDesignationOf('TI6AL4V', 'Titanium, Ti-6Al-4V')).toBe(true);
    expect(isDesignationOf('17 4PH', 'Stainless Steel, 17-4PH')).toBe(true);
  });

  it('matches the whole name too', () => {
    expect(isDesignationOf('Titanium, Ti 6Al 4V', 'Titanium, Ti-6Al-4V')).toBe(true);
    expect(isDesignationOf('SECC', 'SECC')).toBe(true);
  });

  it('is not a material whose designation only starts with it, holds it, or is another', () => {
    expect(isDesignationOf('Ti 6Al 4V', 'Generic Titanium, Ti-6Al-4V (G-TiAl6V4)')).toBe(
      false,
    );
    expect(
      isDesignationOf('Ti 6Al 4V', 'Generic Titanium TI64ELI (Low Interstitial)'),
    ).toBe(false);
    expect(isDesignationOf('Ti 6Al 4V ELI', 'Titanium, Ti-6Al-4V')).toBe(false);
    expect(isDesignationOf('6061', 'Aluminum, ANSI 6061')).toBe(false);
    expect(isDesignationOf('304', 'Stainless Steel, 304L')).toBe(false);
  });

  it('is nothing for an empty grade or a material with no name', () => {
    expect(isDesignationOf('  ', 'Titanium, Ti-6Al-4V')).toBe(false);
    expect(isDesignationOf('Ti 6Al 4V', null)).toBe(false);
  });
});
