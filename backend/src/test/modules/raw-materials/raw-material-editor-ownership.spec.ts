import { ForbiddenException } from '@nestjs/common';

import {
  assertCanEditMaterial,
  changedStockPrices,
  editRefusal,
  RawMaterialEditorService,
} from '../../../modules/raw-materials/services/raw-material-editor.service';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';

describe('assertCanEditMaterial', () => {
  it('lets the owning organization edit its material', () => {
    expect(() => assertCanEditMaterial(ORG_A, ORG_A)).not.toThrow();
  });

  it('refuses a shared catalog material (no organization) to everyone', () => {
    expect(() => assertCanEditMaterial(null, ORG_A)).toThrow(ForbiddenException);
    expect(() => assertCanEditMaterial(null, undefined)).toThrow(ForbiddenException);
  });

  it("refuses another organization's material", () => {
    expect(() => assertCanEditMaterial(ORG_B, ORG_A)).toThrow(ForbiddenException);
  });

  it('refuses a caller whose organization could not be resolved', () => {
    expect(() => assertCanEditMaterial(ORG_A, undefined)).toThrow(ForbiddenException);
  });
});

describe('editRefusal', () => {
  it('names why a shared catalog material cannot be edited, the same words the save refuses with', () => {
    const reason = editRefusal(null, ORG_A);
    expect(reason).toMatch(/shared catalog/i);
    expect(() => {
      assertCanEditMaterial(null, ORG_A);
    }).toThrow(String(reason));
  });

  it("is null for the caller's own organization's material", () => {
    expect(editRefusal(ORG_A, ORG_A)).toBeNull();
  });

  it("names another organization's material", () => {
    expect(editRefusal(ORG_B, ORG_A)).toMatch(/another organization/i);
  });
});

describe('RawMaterialEditorService.load says whether the caller may save', () => {
  const ID = '33333333-3333-4333-8333-333333333333';
  const editorFor = (materialOrganization: string | null, role: string | null) => {
    const single = jest.fn().mockResolvedValue({
      data: { organization_id: materialOrganization },
      error: null,
    });
    const database = {
      getClient: () => ({
        from: () => ({ select: () => ({ eq: () => ({ single }) }) }),
      }),
    };
    const rawMaterials = {
      findOne: jest
        .fn()
        .mockResolvedValue({ id: ID, material: 'Generic Aluminum, ANSI 6061' }),
      getProperties: jest.fn().mockResolvedValue([]),
    };
    const stockPrices = {
      listForMaterial: jest.fn().mockResolvedValue([]),
      stockForms: () => ['round_bar'],
    };
    const access = { organizationRole: jest.fn().mockResolvedValue(role) };
    return new RawMaterialEditorService(
      database as never,
      { log: jest.fn() } as never,
      rawMaterials as never,
      stockPrices as never,
      access as never,
    );
  };

  it('opens a shared catalog material read-only, with the reason', async () => {
    const loaded = await editorFor(null, 'owner').load(ID, 'user', 'token', ORG_A);
    expect(loaded.editable).toBe(false);
    expect(loaded.readOnlyReason).toBe(editRefusal(null, ORG_A));
  });

  it("lets an admin of the owning organization edit the organization's own material", async () => {
    const loaded = await editorFor(ORG_A, 'admin').load(ID, 'user', 'token', ORG_A);
    expect(loaded.editable).toBe(true);
    expect(loaded.readOnlyReason).toBeNull();
  });

  it("opens another organization's material read-only", async () => {
    const loaded = await editorFor(ORG_B, 'admin').load(ID, 'user', 'token', ORG_A);
    expect(loaded.editable).toBe(false);
    expect(loaded.readOnlyReason).toMatch(/another organization/i);
  });

  it('opens read-only for a member below the role the save needs', async () => {
    const loaded = await editorFor(ORG_A, 'member').load(ID, 'user', 'token', ORG_A);
    expect(loaded.editable).toBe(false);
    expect(loaded.readOnlyReason).toMatch(/admin role/);
  });
});

describe('changedStockPrices', () => {
  const stored = [
    { stockForm: 'Sheet', location: 'USA', pricePerKg: 2.5 },
    { stockForm: 'Bar', location: 'USA', pricePerKg: 3 },
  ];

  it('is empty when the submitted prices are the stored ones', () => {
    expect(
      changedStockPrices(stored, [
        { stockForm: 'Sheet', location: 'USA', pricePerKg: 2.5 },
      ]),
    ).toEqual([]);
  });

  it('names a price that was changed or is new, so a shared price cannot be overwritten', () => {
    expect(
      changedStockPrices(stored, [
        { stockForm: 'Sheet', location: 'USA', pricePerKg: 9 },
        { stockForm: 'Tube', location: 'USA', pricePerKg: 4 },
      ]),
    ).toEqual(['Sheet @ USA', 'Tube @ USA']);
  });
});
