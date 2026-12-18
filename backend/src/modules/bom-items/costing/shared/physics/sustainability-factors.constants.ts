export const ENERGY_KWH_PER_HR: Record<string, number> = {
  fiber_laser:  12.0,
  turret_punch:  8.0,
  waterjet:     15.0,
  press_brake:   4.5,
  tapping:       1.5,
  deburring:     0.75,
  '3_axis_mill':   7.5,
  '4_axis_mill':   9.0,
  '5_axis_mill':  12.0,
  '2_axis_lathe':  5.5,
  '3_axis_lathe':  5.5,
  '2_axis_bar_feed_lathe_with_sub_spindle': 7.0,
  '3_axis_bar_feed_lathe_with_sub_spindle': 7.0,
  inspection:    0.5,
  cmm:           0.5,
  surface_treatment: 2.5,
  cleaning:      1.0,
};

export const DEFAULT_ENERGY_KWH_PER_HR = 4.0;

export const GRID_CO2_KG_PER_KWH = 0.716;

export const MATERIAL_CO2_KG_PER_KG: Record<string, number> = {
  CRCA:        1.85,
  IS2062:      1.85,
  MS:          1.85,
  SS304:       6.15,
  SS316:       6.80,
  AL6061:      8.50,
  AL5052:      8.20,
  COPPER:      4.50,
  __default__: 2.00,
};

export const MATERIAL_RECYCLABILITY_PCT: Record<string, number> = {
  CRCA:        95,
  IS2062:      95,
  MS:          95,
  SS304:       96,
  SS316:       96,
  AL6061:      92,
  AL5052:      92,
  COPPER:      91,
  __default__: 85,
};

export const SUSTAINABILITY_FACTORS_LABEL = 'Sustainability factors v1 (India 2026, CEA 2023)';
