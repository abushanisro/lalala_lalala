import axios, { type AxiosInstance } from 'axios';
import FormData from 'form-data';

import { GeneratorError, type GenerationState, type ImageTo3dProvider } from './image-to-3d.provider';

import type { PictureType } from './look-model';

const HEALTH_TIMEOUT_MS = 4_000;
const SUBMIT_TIMEOUT_MS = 30_000;
const ASK_TIMEOUT_MS = 8_000;
const MESH_TIMEOUT_MS = 90_000;

/** What is kept as a request's id: the worker that has it and the worker's own id of it, so any backend can ask after it later. */
const KEPT_ID = /^(https?:\/\/[^|\s]+)\|([0-9a-zA-Z_-]{8,80})$/;
const NOT_KEPT = 'The 3D generator no longer has this look. Make the 3D look again.';
/** How many more times a send is repeated to the same worker when its answer was lost, and how long to wait before each. */
const RESEND_WAITS_MS = [1_000, 3_000];
/** A send that never reached the worker (nothing listens there, no such host): the next worker can be asked, as no look was made. */
const NEVER_REACHED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);

const pause = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });
/** Whether a send that failed with this error certainly made no look: the connection was never made. */
export function neverReached(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && NEVER_REACHED.has(code);
}
const NOT_MADE = 'The 3D generator could not make a model from this picture. Try another picture of the part.';

interface Health { status?: unknown; model?: unknown; waiting?: unknown }
const said = (data: unknown): string => {
  const detail = (data as { detail?: unknown } | null)?.detail;
  return (typeof detail === 'string' ? detail : JSON.stringify(detail ?? data ?? '')).slice(0, 300);
};

/** The address of one worker as it is configured: http or https, with nothing after the host but a path, and no trailing slash. */
export function workerAddress(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) return null;
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

/**
 * Our own look engine (look-engine/): an open image-to-3D model run on machines of our own, asked over HTTP. There is no fee per look
 * and the picture never leaves our machines.
 *
 * A worker makes one look at a time and keeps the others waiting, so more looks an hour means more workers: LOOK_ENGINE_URL lists
 * them (separated by commas), a new request goes to the worker with the fewest looks waiting, and the request's kept id says which
 * worker has it. The backend sends its key (X-API-Key) to the listed workers only, follows no redirect, and fetches a mesh only from
 * the worker that made it.
 */
export class LookEngineImageTo3d implements ImageTo3dProvider {
  readonly name = 'look-engine';
  private readonly workers: string[];
  private readonly http: AxiosInstance;

  constructor(addresses: string[], private readonly apiKey: string, http?: AxiosInstance, private readonly resendWaitsMs: readonly number[] = RESEND_WAITS_MS) {
    this.workers = addresses.map(workerAddress).filter((address): address is string => address !== null);
    if (this.workers.length === 0 || this.workers.length !== addresses.length) throw new Error('LOOK_ENGINE_URL: one or more http(s) addresses of look engine workers, separated by commas');
    // Every status is read here (the worker says why in the body), and no redirect is followed: the key and the mesh go nowhere else.
    this.http = http ?? axios.create({ validateStatus: () => true, maxRedirects: 0 });
  }

  private get headers(): Record<string, string> {
    return { 'X-API-Key': this.apiKey, Accept: 'application/json' };
  }

  /** The workers that answer now, the one with the fewest looks waiting first. */
  private async ready(): Promise<{ worker: string; model: string; waiting: number }[]> {
    const asked = await Promise.all(this.workers.map(async worker => {
      try {
        const { status, data } = await this.http.get<Health>(`${worker}/health`, { headers: this.headers, timeout: HEALTH_TIMEOUT_MS });
        if (status !== 200 || data?.status !== 'ok' || typeof data.model !== 'string' || !data.model) return null;
        return { worker, model: data.model.slice(0, 120), waiting: typeof data.waiting === 'number' && data.waiting >= 0 ? data.waiting : 0 };
      } catch {
        return null;
      }
    }));
    return asked.filter((one): one is { worker: string; model: string; waiting: number } => one !== null).sort((a, b) => a.waiting - b.waiting);
  }

  async describe(): Promise<{ model: string }> {
    const [first] = await this.ready();
    if (!first) throw new GeneratorError('no look engine worker answered its health check', 'unreachable');
    return { model: first.model };
  }

  /**
   * Sends the picture to the worker with the fewest looks waiting, named by `key` (Idempotency-Key): the worker makes the look under
   * that name, and a second send with it answers the same look. So a send whose answer was lost (a timeout, a dropped connection) is
   * repeated to the same worker, never moved to another, where it would make the look twice. Only a send that never reached a worker
   * (nothing listening, no such host) or that it refused as busy goes on to the next one. When the same worker still cannot be heard,
   * the look is kept as sent to it under its key: the next check finds it there, or finds that it never arrived.
   */
  async start(picture: { bytes: Buffer; type: PictureType }, key: string): Promise<{ requestId: string }> {
    if (!KEPT_ID.test(`http://worker|${key}`)) throw new GeneratorError('a look is sent under an id of 8 to 80 letters, digits, "-" or "_"', 'refused');
    const ready = await this.ready();
    if (ready.length === 0) throw new GeneratorError('no look engine worker answered its health check', 'unreachable');
    let busy = false;
    for (const { worker } of ready) {
      const sent = await this.send(worker, picture, key);
      if (sent === 'not_reached') continue;
      if (sent === 'busy') { busy = true; continue; }
      return { requestId: `${worker}|${sent}` };
    }
    throw busy ? new GeneratorError('every look engine worker has its queue full', 'busy') : new GeneratorError('no look engine worker took the request', 'unreachable');
  }

  /** One worker's answer to the picture: the look's id, or that it was not reached or is busy. A lost answer is asked for again. */
  private async send(worker: string, picture: { bytes: Buffer; type: PictureType }, key: string): Promise<string | 'not_reached' | 'busy'> {
    for (let attempt = 0; ; attempt++) {
      const form = new FormData();
      form.append('picture', picture.bytes, { filename: picture.type === 'image/png' ? 'picture.png' : 'picture.jpg', contentType: picture.type });
      let response: { status: number; data: unknown };
      try {
        response = await this.http.post<unknown>(`${worker}/looks`, form, {
          headers: { ...this.headers, ...form.getHeaders(), 'Idempotency-Key': key }, timeout: SUBMIT_TIMEOUT_MS, maxBodyLength: Infinity, maxContentLength: 64 * 1024,
        });
      } catch (error) {
        if (neverReached(error)) return 'not_reached';
        const wait = this.resendWaitsMs[attempt];
        if (wait === undefined) return key;          // still not heard: kept as sent there, and the check settles it
        await pause(wait);
        continue;
      }
      const { status, data } = response;
      if (status === 429 || status === 503) return 'busy';
      if (status === 400 || status === 413 || status === 415 || status === 422) throw new GeneratorError(`the look engine refused the picture (${status}): ${said(data)}`, 'refused');
      if (status !== 200 && status !== 202) throw new GeneratorError(`the look engine answered ${status}: ${said(data)}`, 'bad_answer');
      const id = (data as { id?: unknown } | null)?.id;
      if (typeof id !== 'string' || !KEPT_ID.test(`${worker}|${id}`)) throw new GeneratorError('the look engine answered with no usable id', 'bad_answer');
      return id;
    }
  }

  /** The worker and its id of a kept request, when the worker is still one of ours. */
  private parts(requestId: string): { worker: string; id: string } | null {
    const match = KEPT_ID.exec(requestId);
    const worker = match?.[1], id = match?.[2];
    return worker && id && this.workers.includes(worker) ? { worker, id } : null;
  }

  async check(requestId: string): Promise<GenerationState> {
    const at = this.parts(requestId);
    if (!at) return { state: 'failed', reason: NOT_KEPT };
    const response = await this.http.get<unknown>(`${at.worker}/looks/${at.id}`, { headers: this.headers, timeout: ASK_TIMEOUT_MS, maxContentLength: 64 * 1024 })
      .catch((error: unknown) => { throw new GeneratorError(`the look engine was not reached: ${error instanceof Error ? error.message : String(error)}`, 'unreachable'); });
    if (response.status === 404) return { state: 'failed', reason: NOT_KEPT };
    if (response.status !== 200) throw new GeneratorError(`the look engine answered ${response.status} for a look: ${said(response.data)}`, 'unreachable');
    const state = (response.data as { state?: unknown } | null)?.state;
    if (state === 'done') return { state: 'done', meshUrl: `${at.worker}/looks/${at.id}/mesh` };
    if (state === 'failed') return { state: 'failed', reason: NOT_MADE };
    if (state === 'waiting' || state === 'running') return { state: 'running' };
    throw new GeneratorError(`the look engine told an unknown state: ${said(response.data)}`, 'bad_answer');
  }

  async fetchMesh(meshUrl: string, maxBytes: number): Promise<Buffer> {
    // Only a mesh of one of our own workers is fetched: the address is rebuilt from the worker's, never taken as it came.
    const worker = this.workers.find(one => meshUrl.startsWith(`${one}/looks/`));
    const id = worker ? /^([0-9a-zA-Z_-]{8,80})\/mesh$/.exec(meshUrl.slice(`${worker}/looks/`.length))?.[1] : undefined;
    if (!worker || !id) throw new GeneratorError('the mesh is not on a look engine worker', 'refused');
    const response = await this.http.get<ArrayBuffer>(`${worker}/looks/${id}/mesh`, { headers: { 'X-API-Key': this.apiKey }, responseType: 'arraybuffer', timeout: MESH_TIMEOUT_MS, maxContentLength: maxBytes })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        throw new GeneratorError(`the mesh was not fetched: ${message}`, /maxContentLength/i.test(message) ? 'refused' : 'unreachable');
      });
    if (response.status >= 300 && response.status < 400) throw new GeneratorError('the mesh address redirects', 'refused');
    if (response.status === 404 || response.status === 410) throw new GeneratorError('the mesh is gone', 'refused');
    if (response.status !== 200) throw new GeneratorError(`the mesh answered ${response.status}`, 'unreachable');
    const bytes = Buffer.from(response.data);
    if (bytes.length > maxBytes) throw new GeneratorError('the mesh is larger than is kept', 'refused');
    return bytes;
  }

  async forget(requestId: string): Promise<void> {
    const at = this.parts(requestId);
    if (!at) return;
    await this.http.delete(`${at.worker}/looks/${at.id}`, { headers: this.headers, timeout: ASK_TIMEOUT_MS }).catch(() => undefined);
  }
}
