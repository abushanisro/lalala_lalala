export const PCB_GEOMETRY_VERSION = 'pcb_v1';

export interface PcbGeometrySummary {
  extractionVersion: typeof PCB_GEOMETRY_VERSION;
  source: 'board_files';
  sourceName: string;
  graph: Record<string, unknown>;
  filesReport: { name: string; role: string; status: string; note: string }[];
}

export const PCB_MODEL_VERSION = 'pcb-step-1';

export interface PcbModelGeometry {
  extractionVersion: string;
  board: {
    thickness_mm: number;
    length_mm: number;
    width_mm: number;
    area_mm2: number;
    perimeter_mm: number;
  } | null;
  holes: { diameter_mm: number; count: number }[];
  cutouts: { perimeter_mm: number }[];
  components: { top: number; bottom: number } | null;
  unresolved: string[];
}
