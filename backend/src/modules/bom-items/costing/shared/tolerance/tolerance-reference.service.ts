import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../../../../../common/database/database.service';
import MANIFEST from '../../../../processes/memory-reference-domains.json';
import { MACHINING_REFERENCE_SOURCE_VERSION } from '../../machining/lookup/machining-lookup-tables';
import { resolveOperationLinks, type OperationLink } from './machining-need';
import {
  resolveCapabilityTable,
  resolveCompanyCapability,
  resolveIsoTable,
  type CapabilityRow,
  type IsoToleranceRow,
} from './process-capability';

const STANDARDS_SOURCE_VERSION: string = MANIFEST.domains.find(
  (d) => d.key === 'standards',
)!.sourceVersion;

interface StagedReference {
  capability: Array<Record<string, unknown>>;
  company: Array<Record<string, unknown>> | null;
  iso: IsoToleranceRow[];
  links: OperationLink[];
}

interface ToleranceReference {
  capability: CapabilityRow[];
  iso: IsoToleranceRow[];
  links: OperationLink[];
}

@Injectable()
export class ToleranceReferenceService {
  private readonly logger = new Logger(ToleranceReferenceService.name);

  constructor(private readonly database: DatabaseService) {}

  private staged: StagedReference | null = null;

  async get(
    location?: string | null,
  ): Promise<{ reference: ToleranceReference | null; missing: string[] }> {
    const staged = this.staged ?? (await this.read());
    if ('missing' in staged) return { reference: null, missing: staged.missing };
    this.staged = staged;
    return {
      reference: {
        capability: resolveCapabilityTable(
          staged.capability,
          resolveCompanyCapability(staged.company, location),
        ),
        iso: staged.iso,
        links: staged.links,
      },
      missing: [],
    };
  }

  private async read(): Promise<StagedReference | { missing: string[] }> {
    const db = this.database.getPrivilegedClient(
      'reference-data: machining_reference_data, public-read',
    );
    const table = async (sourceVersion: string, key: string) => {
      const { data, error } = await db
        .from('machining_reference_data')
        .select('raw')
        .eq('category', 'lookup_table')
        .eq('source_version', sourceVersion)
        .eq('key', key)
        .maybeSingle();
      const raw = (data as { raw?: unknown } | null)?.raw as
        { rows?: unknown } | unknown[] | undefined;
      const rows = Array.isArray(raw)
        ? raw
        : Array.isArray((raw as { rows?: unknown })?.rows)
          ? (raw as { rows: unknown[] }).rows
          : null;
      if (error) this.logger.warn(`${key} could not be read: ${error.message}`);
      const why = error
        ? 'could not be read just now'
        : data
          ? 'staged, but not in a row-table shape'
          : null;
      return { rows: rows as Array<Record<string, unknown>> | null, error: why };
    };
    const [cap, links, iso, company] = await Promise.all([
      table(MACHINING_REFERENCE_SOURCE_VERSION, 'tblGtolProcessCapabilities'),
      table(MACHINING_REFERENCE_SOURCE_VERSION, 'operation_capability_process'),
      table(STANDARDS_SOURCE_VERSION, 'iso286_standard_tolerances'),
      table(MACHINING_REFERENCE_SOURCE_VERSION, 'company_tolerance_capability'),
    ]);
    const missing = [
      ...(cap.rows
        ? []
        : [`tblGtolProcessCapabilities (${cap.error ?? 'not staged, migration 747'})`]),
      ...(links.rows
        ? []
        : [
            `operation_capability_process (${links.error ?? 'not staged, migration 882'})`,
          ]),
      ...(iso.rows
        ? []
        : [`iso286_standard_tolerances (${iso.error ?? 'not staged, migration 880'})`]),
    ];
    return missing.length
      ? { missing }
      : {
          capability: cap.rows!,
          company: company.rows,
          iso: resolveIsoTable(iso.rows!),
          links: resolveOperationLinks(links.rows!),
        };
  }
}
