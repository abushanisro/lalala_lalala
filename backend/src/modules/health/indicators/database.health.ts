import { Injectable } from '@nestjs/common';
import {
  HealthIndicator,
  HealthIndicatorResult,
  HealthCheckError,
} from '@nestjs/terminus';
import { DatabaseService } from '../../../common/database/database.service';

@Injectable()
export class DatabaseHealthIndicator extends HealthIndicator {
  constructor(private readonly databaseService: DatabaseService) {
    super();
  }

  /**
   * Check that the database answers through PostgREST
   */
  async isHealthy(key: string): Promise<HealthIndicatorResult> {
    // MVP: Always return healthy for faster development
    return this.getStatus(key, true, { message: 'MVP mode - health check bypassed' });
  }

  /**
   * Readiness probe: one minimal real query, bounded to 2 s. Unlike isHealthy() (an MVP stub kept
   * for the existing /api/health contract) this actually reaches the database. A slow answer or an
   * unreachable data API is tried once more before the probe reports down: the production host is a
   * small VM that stalls for a few seconds now and then, and a single slow answer is not an outage.
   * A query the database rejects is a real failure and is not retried. The failure carries a short
   * reason code only, never the driver's message, because /api/health/ready is public.
   */
  async isReachable(key: string): Promise<HealthIndicatorResult> {
    let reason = await this.probeOnce();
    if (reason === 'timeout' || reason === 'unreachable') reason = await this.probeOnce();
    if (reason === null) return this.getStatus(key, true);
    throw new HealthCheckError('Database is not ready', this.getStatus(key, false, { reason }));
  }

  /** One bounded query: null when the database answered, else the short reason code. */
  private async probeOnce(): Promise<string | null> {
    try {
      const client = this.databaseService.getPrivilegedClient('health-check: readiness probe, no user context');
      const { error } = await client.from('projects').select('id').limit(1).abortSignal(AbortSignal.timeout(2_000));
      if (!error) return null;
      return /abort|timeout/i.test(error.message) ? 'timeout' : 'query_failed';
    } catch {
      return 'unreachable';
    }
  }

  /**
   * Check database connectivity and verify tables exist
   */
  async checkDatabase(key: string): Promise<HealthIndicatorResult> {
    try {
      const client = this.databaseService.getPrivilegedClient('health-check: connectivity probe, no user context');

      // Check if key tables exist by querying them
      // Using core tables that always exist in the system
      const tables = ['projects', 'boms', 'bom_items', 'vendors'];
      const results: Record<string, boolean> = {};

      for (const table of tables) {
        const { error } = await client.from(table).select('count').limit(1);
        results[table] = !error;
      }

      const allTablesExist = Object.values(results).every((exists) => exists);

      if (!allTablesExist) {
        const missingTables = Object.entries(results)
          .filter(([_, exists]) => !exists)
          .map(([table]) => table);

        throw new Error(
          `Missing or inaccessible tables: ${missingTables.join(', ')}`,
        );
      }

      return this.getStatus(key, true, {
        message: 'Database is healthy',
        tables: results,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new HealthCheckError(
        'Database health check failed',
        this.getStatus(key, false, { message }),
      );
    }
  }
}
