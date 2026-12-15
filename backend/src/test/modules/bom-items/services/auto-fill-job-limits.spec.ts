import { HttpStatus, Logger } from '@nestjs/common';

import { runWithRequestAuth } from '../../../../common/request-context/request-auth-context';
import { RESOURCE_LIMITS } from '../../../../common/resource-limits';
import { AutoFillService } from '../../../../modules/bom-items/services/auto-fill.service';

// A background analysis holds its file and a call to the shared CAD engine until it ends, so one organization may have only so many
// at once and the process only so many in all; the share comes back when a job ends, however it ends.

interface Priv { analyzeAndSuggest: jest.Mock }

function service(): { svc: AutoFillService; analyse: jest.Mock } {
  const svc = new AutoFillService({} as never, {} as never, {} as never);
  const analyse = jest.fn();
  (svc as unknown as Priv).analyzeAndSuggest = analyse;
  return { svc, analyse };
}

const as = <T>(org: string, user: string, fn: () => T): T => runWithRequestAuth({ accessToken: 't', userId: user, organizationId: org }, fn);
const start = (svc: AutoFillService, org: string, user = 'u1') => as(org, user, () => svc.startAnalysis(Buffer.from('x'), 'a.step', user, 't'));
const never = () => new Promise<never>(() => undefined);
const refusal = (fn: () => unknown) => { try { fn(); } catch (e) { return e as { getStatus(): number; retryAfterSeconds: number }; } throw new Error('not refused'); };
const settle = () => new Promise((r) => setImmediate(r));

jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

describe('background analysis job limits', () => {
  const perTenant = RESOURCE_LIMITS.analysisJobs.maxPerTenant;

  it('refuses a start beyond the organization share with 429 and Retry-After', () => {
    const { svc, analyse } = service();
    analyse.mockImplementation(never);
    for (let i = 0; i < perTenant; i++) start(svc, 'orgA');
    const e = refusal(() => start(svc, 'orgA', 'other-user-same-org'));
    expect(e.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(e.retryAfterSeconds).toBe(RESOURCE_LIMITS.analysisJobs.retryAfterSeconds);
  });

  it('leaves another organization its own share', () => {
    const { svc, analyse } = service();
    analyse.mockImplementation(never);
    for (let i = 0; i < perTenant; i++) start(svc, 'orgA');
    expect(() => start(svc, 'orgB')).not.toThrow();
  });

  it('gives the share back when a job finishes or fails', async () => {
    const { svc, analyse } = service();
    analyse.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('engine down'));
    start(svc, 'orgA');
    start(svc, 'orgA');
    await settle();
    analyse.mockImplementation(never);
    for (let i = 0; i < perTenant; i++) start(svc, 'orgA'); // all slots free again
    expect(() => start(svc, 'orgA')).toThrow();
  });

  it('counts a job whose file conversion fails', async () => {
    const { svc } = service();
    const failing = () => as('orgA', 'u1', () => svc.startAnalysis(Buffer.from('x'), 'a.x_t', 'u1', 't', undefined, undefined, () => Promise.reject(new Error('bad file'))));
    for (let i = 0; i < perTenant * 2; i++) { failing(); await settle(); } // never accumulates past the share
  });

  it('refuses with 503 when the process is full, whoever asks', () => {
    const { svc, analyse } = service();
    analyse.mockImplementation(never);
    const orgs = Math.ceil(RESOURCE_LIMITS.analysisJobs.maxConcurrent / perTenant);
    let started = 0;
    for (let o = 0; started < RESOURCE_LIMITS.analysisJobs.maxConcurrent; o++) {
      for (let i = 0; i < perTenant && started < RESOURCE_LIMITS.analysisJobs.maxConcurrent; i++, started++) start(svc, `org${o}`);
    }
    expect(orgs).toBeGreaterThan(0);
    expect(refusal(() => start(svc, 'fresh-org')).getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
  });
});
