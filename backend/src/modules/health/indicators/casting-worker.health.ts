import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  HealthCheckError,
  HealthIndicator,
  type HealthIndicatorResult,
} from '@nestjs/terminus';
import { connect } from 'node:net';

const PROBE_TIMEOUT_MS = 2_000;

@Injectable()
export class CastingWorkerHealthIndicator extends HealthIndicator {
  constructor(private readonly config: ConfigService) {
    super();
  }

  async check(key: string): Promise<HealthIndicatorResult> {
    const socketPath = this.config.get<string>('CASTING_WORKER_SOCKET', '').trim();
    if (!socketPath || this.config.get<string>('CASTING_ANALYSIS_RUNNER', '') === 'off')
      return this.getStatus(key, true, { configured: false });
    const reason = await probe(socketPath);
    if (reason === null) return this.getStatus(key, true, { configured: true });
    throw new HealthCheckError(
      `${key} is not ready`,
      this.getStatus(key, false, { configured: true, reason }),
    );
  }
}

function probe(socketPath: string): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = connect(socketPath);
    const done = (reason: string | null) => {
      socket.destroy();
      resolve(reason);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => done('timeout'));
    socket.once('connect', () => done(null));
    socket.once('error', () => done('unreachable'));
  });
}
