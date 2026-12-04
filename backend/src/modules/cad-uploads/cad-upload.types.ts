// Shared by the upload service and the runner, which must not import each other's modules for these.
export const CAD_BUCKET = 'bom-files';

/**
 * CAD_CORE=rust: the Rust `cad-runner` reads every queued upload (queued -> analysed), and the runner here only creates the BOM
 * items of what it read (analysed -> done). Otherwise the runner here does both.
 */
export const rustCoreAnalyses = (): boolean => process.env.CAD_CORE === 'rust';

export interface CadUploadRow {
  id: string;
  organization_id: string;
  created_by: string;
  /** Null only while a held upload waits for its approval (migration 1170). */
  bom_id: string | null;
  /** Read before it is put in a BOM: analysed, then held at `analysed` until approved (migration 1170). */
  held: boolean;
  approved_at: string | null;
  project_id: string | null;
  file_name: string;
  sha256: string;
  size_bytes: number;
  storage_path: string;
  status: 'queued' | 'running' | 'analysed' | 'materializing' | 'done' | 'failed';
  attempts: number;
  /** Tries at the second step (creating the BOM items) when the Rust core does the analysis; migration 923. */
  materialize_attempts: number;
  error_code: string | null;
  error_detail: string | null;
  result: unknown;
  created_item_ids: string[];
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  /** Set when the stored original was removed to save space; the row and its hash stay. */
  source_deleted_at: string | null;
}
