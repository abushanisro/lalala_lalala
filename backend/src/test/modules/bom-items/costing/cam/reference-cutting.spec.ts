import {
  referenceCuttingOf,
  type ReferenceCuttingTables,
} from '../../../../../modules/bom-items/costing/cam/reference-cutting';

const tables: ReferenceCuttingTables = {
  tblCuttingMaterialGroup: [
    {
      MaterialClass: 'mild_steel',
      DrillReamMaterial: 'STEEL A',
      HssGroup: 'Mild steels',
      MillingMaterial: 'STEEL A',
    },
    {
      MaterialClass: 'plastic',
      DrillReamMaterial: 'PLASTIC',
      HssGroup: '',
      MillingMaterial: 'PLASTIC',
    },
  ],
  tblMillingConditions: [
    {
      WorkMaterial: 'STEEL A',
      SpeedMinMPerMin: '60',
      SpeedMaxMPerMin: '120',
      FeedPerToothMinMm: '0.08',
      FeedPerToothMaxMm: '0.15',
    },
    {
      WorkMaterial: 'PLASTIC',
      SpeedMinMPerMin: 450,
      SpeedMaxMPerMin: 900,
      FeedPerToothMinMm: 0.1,
      FeedPerToothMaxMm: 0.2,
    },
  ],
  tblDrillReamData: [
    {
      WorkMaterial: 'STEEL A',
      Operation: 'Drilling',
      SpeedMinMPerMin: '9',
      SpeedMaxMPerMin: '25',
      DiameterMaxMm: '6',
      FeedMmPerRev: '0.1',
    },
    {
      WorkMaterial: 'STEEL A',
      Operation: 'Drilling',
      SpeedMinMPerMin: '9',
      SpeedMaxMPerMin: '25',
      DiameterMaxMm: '3',
      FeedMmPerRev: '0.1',
    },
    {
      WorkMaterial: 'STEEL A',
      Operation: 'Drilling',
      SpeedMinMPerMin: '9',
      SpeedMaxMPerMin: '25',
      DiameterMaxMm: '9',
      FeedMmPerRev: '0.23',
    },
    {
      WorkMaterial: 'STEEL A',
      Operation: 'Reaming',
      SpeedMinMPerMin: '9',
      SpeedMaxMPerMin: '25',
      DiameterMaxMm: '9',
      FeedMmPerRev: '0.5',
    },
    {
      WorkMaterial: 'OTHER',
      Operation: 'Drilling',
      SpeedMinMPerMin: '1',
      SpeedMaxMPerMin: '2',
      DiameterMaxMm: '9',
      FeedMmPerRev: '9',
    },
  ],
  tblHssHoleSpeeds: [
    {
      WorkGroup: 'Mild steels',
      Operation: 'Drilling',
      SpeedMinMPerMin: '20',
      SpeedMaxMPerMin: '23',
    },
    {
      WorkGroup: 'Mild steels',
      Operation: 'Tapping',
      SpeedMinMPerMin: '11',
      SpeedMaxMPerMin: '12',
    },
  ],
  tblBallNoseCutData: [
    {
      MillingMaterial: 'STEEL A',
      Teeth: '4',
      DiameterMinMm: '4.76',
      DiameterMaxMm: '12',
      SpeedMPerMin: '150',
      FeedPerToothMm: '0.05',
    },
    {
      MillingMaterial: 'STEEL A',
      Teeth: '4',
      DiameterMinMm: '0',
      DiameterMaxMm: '4.76',
      SpeedMPerMin: '161.5',
      FeedPerToothMm: '0.0254',
    },
    {
      MillingMaterial: 'STEEL A',
      Teeth: '4',
      DiameterMinMm: '12',
      DiameterMaxMm: '',
      SpeedMPerMin: '150',
      FeedPerToothMm: '0.05',
    },
  ],
};

describe("the reference workbook's cutting data for a material", () => {
  it('gives the ranges of the work material the class is, in each table', () => {
    expect(referenceCuttingOf(tables, 'mild_steel')).toEqual({
      material_class: 'mild_steel',
      milling: {
        material: 'STEEL A',
        vc_min: 60,
        vc_max: 120,
        fz_min: 0.08,
        fz_max: 0.15,
      },
      drilling: {
        material: 'STEEL A',
        vc_min: 9,
        vc_max: 25,
        feeds: [
          [3, 0.1],
          [6, 0.1],
          [9, 0.23],
        ],
      },
      tapping: { group: 'Mild steels', vc_min: 11, vc_max: 12 },
      ball_nose: [
        { teeth: 4, d_min: 0, d_max: 4.76, vc: 161.5, fz: 0.0254 },
        { teeth: 4, d_min: 4.76, d_max: 12, vc: 150, fz: 0.05 },
      ],
    });
  });

  it('leaves out what the workbook has no row for, and makes up no figure', () => {
    expect(referenceCuttingOf(tables, 'plastic')).toEqual({
      material_class: 'plastic',
      milling: {
        material: 'PLASTIC',
        vc_min: 450,
        vc_max: 900,
        fz_min: 0.1,
        fz_max: 0.2,
      },
    });
  });

  it('is nothing for a class the workbook does not map, and with no tables staged', () => {
    expect(referenceCuttingOf(tables, 'cast_iron')).toBeNull();
    expect(
      referenceCuttingOf(
        {
          tblCuttingMaterialGroup: null,
          tblMillingConditions: null,
          tblDrillReamData: null,
          tblHssHoleSpeeds: null,
          tblBallNoseCutData: null,
        },
        'mild_steel',
      ),
    ).toBeNull();
  });

  it('a class mapped to a material whose tables are not staged states the class alone', () => {
    expect(
      referenceCuttingOf(
        {
          ...tables,
          tblMillingConditions: null,
          tblDrillReamData: null,
          tblHssHoleSpeeds: null,
          tblBallNoseCutData: null,
        },
        'mild_steel',
      ),
    ).toEqual({ material_class: 'mild_steel' });
  });
});
