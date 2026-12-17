// What a deburring line is timed with besides the part's edges and the brush's speed, for the specs: the reference's own variables
// (memory/Machining/variables.csv: one pass over an edge, one deburring setup, no burr from 150 degrees) and a made-up loading table.
export const DEBURR = {
  passes: 1,
  setups: 1,
  angleCutOffDeg: 150,
  loadTable: [
    { equipment: 'None', weight_kg: 5, part_max_dimension_mm: 915, load_time_s: 10, unload_time_s: 10, reorientation_time_s: 10 },
    { equipment: 'None', weight_kg: 20, part_max_dimension_mm: 915, load_time_s: 15, unload_time_s: 15, reorientation_time_s: 15 },
    { equipment: 'Lifting Aid 1', weight_kg: 25, part_max_dimension_mm: 915, load_time_s: 20, unload_time_s: 20, reorientation_time_s: 20 },
    { equipment: 'Lifting Aid 2', weight_kg: 5000, part_max_dimension_mm: 5000, load_time_s: 60, unload_time_s: 60, reorientation_time_s: 60 },
  ],
};
