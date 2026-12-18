import fs from 'node:fs';
import path from 'node:path';

import { loadYaml } from './load-yaml';
import { describe, expect, it } from 'vitest';

const text = fs.readFileSync(path.resolve(process.cwd(), 'docker-compose.yml'), 'utf8');
const compose = loadYaml(text) as {
  services: Record<
    string,
    { ports?: string[]; networks?: string[]; environment?: Record<string, string> }
  >;
  networks: Record<string, { internal?: boolean }>;
};

describe('docker-compose.yml (local development)', () => {
  it('publishes ports on loopback only', () => {
    for (const [name, s] of Object.entries(compose.services)) {
      for (const port of s.ports ?? [])
        expect(String(port), name).toMatch(/^127\.0\.0\.1:/);
    }
  });

  it('keeps the CAD engine on an internal network: no route in from the host, none out to the internet', () => {
    expect(compose.networks['backend-network']?.internal).toBe(true);
    expect(compose.services['cad-engine']?.networks).toEqual(['backend-network']);
    expect(compose.services['cad-engine']?.ports).toBeUndefined();
  });

  it('does not present itself as a production stack', () => {
    expect(text).not.toMatch(/production stack/i);
    expect(compose.services.backend?.environment?.NODE_ENV).toBe(
      '${NODE_ENV:-development}',
    );
  });
});
