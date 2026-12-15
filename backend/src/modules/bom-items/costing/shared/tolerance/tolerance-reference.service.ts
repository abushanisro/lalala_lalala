import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../../../../../common/database/database.service';
import MANIFEST from '../../../../processes/memory-reference-domains.json';
import { MACHINING_REFERENCE_SOURCE_VERSION } from '../../machining/lookup/machining-lookup-tables';
import { resolveOperationLinks, type OperationLink } from './machining-need';
import { resolveCapabilityTable, resolveCompanyCapability, resolveIsoTable, type CapabilityRow, type IsoToleranceRow } from './process-capability';

const STANDARDS_SOURCE_VERSION: string = MANIFEST.domains.find((d) => d.key === 'standards')!.sourceVersion;

/** The staged tables as read once: the capability rows are resolved per call, since the company's tier depends on the part's location. */
interface StagedReference { capability: Array<Record<string, unknown>>; company: Array<Record<string, unknown>> | null; iso: IsoToleranceRow[]; links: OperationLink[] }

interface ToleranceReference {
  capability: CapabilityRow[];
  iso: IsoToleranceRow[];
  links: OperationLink[];
}

/**
 * The three staged tables tolerance decisions read:
 *   tblGtolProcessCapabilities     memory/Machining/lookup (migration 747)
 *   operation_capability_process   memory/Machining/lookup (migration 882; 1120 adds Obround Slot Milling)
 *   iso286_standard_tolerances     memory/Standards/lookup (migration 880)
 * and the company's own rule on top of the first (company_tolerance_capability, migration 1195): what the operations of a machining centre
 * and a lathe hold in mm, and the ultra-precision grinding tier, which applies only at the locations it is validated for. It is not one of
 * the three: without it the reference stands as it is.
 * The tables are cached per process; a read error or a missing table is not cached. A read error's own words go to the log, never into
 * `missing`: callers show `missing` to the person, and the database's words name its tables and columns.
 */
@Injectable()
export class ToleranceReferenceService {
  private readonly logger = new Logger(ToleranceReferenceService.name);

  constructor(private readonly database: DatabaseService) {}

  private staged: StagedReference | null = null;

  /** `location`: where the part is made (its scenario location), for the tier that applies only where it is validated. */
  async get(location?: string | null): Promise<{ reference: ToleranceReference | null; missing: string[] }> {
    const staged = this.staged ?? await this.read();
    if ('missing' in staged) return { reference: null, missing: staged.missing };
    this.staged = staged;
    return {
      reference: { capability: resolveCapabilityTable(staged.capability, resolveCompanyCapability(staged.company, location)), iso: staged.iso, links: staged.links },
      missing: [],
    };
  }

  private async read(): Promise<StagedReference | { missing: string[] }> {
    const db = this.database.getPrivilegedClient('reference-data: machining_reference_data, public-read');
    const table = async (sourceVersion: string, key: string) => {
      const { data, error } = await db.from('machining_reference_data').select('raw')
        .eq('category', 'lookup_table').eq('source_version', sourceVersion).eq('key', key).maybeSingle();
      // Staged either as a bare row array (migrations 739-751, e.g.
      // tblGtolProcessCapabilities) or as { rows } (809 onward, 823 onward),
      // the same two shapes MachiningLookupService.loadTable reads.
      const raw = (data as { raw?: unknown } | null)?.raw as { rows?: unknown } | unknown[] | undefined;
      const rows = Array.isArray(raw) ? raw : Array.isArray((raw as { rows?: unknown })?.rows) ? (raw as { rows: unknown[] }).rows : null;
      if (error) this.logger.warn(`${key} could not be read: ${error.message}`);
      const why = error ? 'could not be read just now' : data ? 'staged, but not in a row-table shape' : null;
      return { rows: rows as Array<Record<string, unknown>> | null, error: why };
    };
    const [cap, links, iso, company] = await Promise.all([
      table(MACHINING_REFERENCE_SOURCE_VERSION, 'tblGtolProcessCapabilities'),
      table(MACHINING_REFERENCE_SOURCE_VERSION, 'operation_capability_process'),
      table(STANDARDS_SOURCE_VERSION, 'iso286_standard_tolerances'),
      table(MACHINING_REFERENCE_SOURCE_VERSION, 'company_tolerance_capability'),
    ]);
    const missing = [
      ...(cap.rows ? [] : [`tblGtolProcessCapabilities (${cap.error ?? 'not staged, migration 747'})`]),
      ...(links.rows ? [] : [`operation_capability_process (${links.error ?? 'not staged, migration 882'})`]),
      ...(iso.rows ? [] : [`iso286_standard_tolerances (${iso.error ?? 'not staged, migration 880'})`]),
    ];
    return missing.length
      ? { missing }
      : { capability: cap.rows!, company: company.rows, iso: resolveIsoTable(iso.rows!), links: resolveOperationLinks(links.rows!) };
  }
}
