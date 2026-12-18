export const DEBURR = {
  passes: 1,
  setups: 1,
  angleCutOffDeg: 150,
  loadTable: [
    {
      equipment: 'None',
      weight_kg: 5,
      part_max_dimension_mm: 915,
      load_time_s: 10,
      unload_time_s: 10,
      reorientation_time_s: 10,
    },
    {
      equipment: 'None',
      weight_kg: 20,
      part_max_dimension_mm: 915,
      load_time_s: 15,
      unload_time_s: 15,
      reorientation_time_s: 15,
    },
    {
      equipment: 'Lifting Aid 1',
      weight_kg: 25,
      part_max_dimension_mm: 915,
      load_time_s: 20,
      unload_time_s: 20,
      reorientation_time_s: 20,
    },
    {
      equipment: 'Lifting Aid 2',
      weight_kg: 5000,
      part_max_dimension_mm: 5000,
      load_time_s: 60,
      unload_time_s: 60,
      reorientation_time_s: 60,
    },
  ],
};
