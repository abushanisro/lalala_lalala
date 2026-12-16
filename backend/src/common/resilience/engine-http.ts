// The HTTP client for the Python CAD engine. Its transport runs every request through the process-wide cad-engine
// circuit breaker, so a call site only swaps `axios` for `cadEngineHttp` and keeps its own timeout, headers and error
// handling. A 4xx answer still reaches the caller as before; only an outage (no answer, timeout, 5xx) opens the breaker.
//
// The engine allows a few calls a minute per caller and answers 429 beyond that. The backend is its only caller, so a burst
// (a zip of parts, each converted and analysed) must wait for the window to reopen, not fail: a rate-limited call is retried.
import { setTimeout as sleep } from 'node:timers/promises';

import axios, { isAxiosError, type AxiosAdapter } from 'axios';

import { breakerFor, CAD_ENGINE, isServiceUnavailable } from './circuit-breaker';

const transport: AxiosAdapter = axios.getAdapter(axios.defaults.adapter);

/** The waits before each retry. The engine's limit is a fixed minute and it sends no Retry-After, so together they must outlast it. */
const RETRY_DELAYS_MS = [15_000, 20_000, 30_000];
const MAX_RETRY_AFTER_MS = 60_000;

/**
 * Whether a failed engine call may succeed when asked again later: the engine did not answer (down, restarting, a timeout, the circuit
 * open) or said it is busy (429) or not ready (502, 503, 504). Anything else is its answer to this request (a model it cannot read, an
 * error of its own on this model), which asking again does not change.
 */
export function engineMayAnswerLater(error: unknown): boolean {
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  return typeof status !== 'number' || status === 429 || status === 502 || status === 503 || status === 504;
}

/** Runs `attempt`, and again after a wait each time the engine answers 429 (its Retry-After when it sends one). Any other failure is the caller's. */
export async function retryOnRateLimit<T>(
  attempt: () => Promise<T>,
  delaysMs: readonly number[] = RETRY_DELAYS_MS,
  wait: (ms: number) => Promise<unknown> = sleep,
): Promise<T> {
  for (let retry = 0; ; retry++) {
    try {
      return await attempt();
    } catch (error) {
      if (!isAxiosError(error) || error.response?.status !== 429 || retry >= delaysMs.length) throw error;
      const retryAfterS = Number(error.response.headers['retry-after']);
      await wait(retryAfterS > 0 ? Math.min(retryAfterS * 1000, MAX_RETRY_AFTER_MS) : delaysMs[retry]);
    }
  }
}

interface MultipartBody {
  getBuffer(): Buffer;
  getHeaders(): Record<string, string>;
}

const isMultipart = (data: unknown): data is MultipartBody =>
  typeof data === 'object' && data !== null && typeof (data as MultipartBody).getBuffer === 'function';

/**
 * A long engine call is watched while it is waited for. The engine works for minutes on one request (a large model, CAM programs), so
 * those calls are given ten minutes, and a call to an engine that is no longer there sat out all ten: a process that died behind a
 * socket that stays open (a development reloader, a frozen or rebooted machine, a lost network path) refuses nothing and answers
 * nothing. One analysis run then waited 10 minutes three times over on an engine that had been dead for the whole of it (2026-12-14).
 *
 * While such a call waits, the engine's /health is asked every `everyMs`. It answers within seconds while the engine works: the heavy
 * handlers run in its threadpool, and the longest it was held silent planning the CAM of a 2,400-face part was 2.2 s. Once it has not
 * answered for `silentMs` the call is ended with EngineSilentError, which is an outage like a timeout: the circuit breaker counts it and
 * the caller's retry follows. Ending a call the engine is in fact still working on loses nothing: the engine gives a long piece of work
 * it has already begun to the next request for it (kept_results.once).
 */
export interface EngineWatch {
  /** Calls given at least this long are watched; a shorter one ends by its own timeout before a watch could say anything. */
  fromTimeoutMs: number;
  everyMs: number;
  probeTimeoutMs: number;
  silentMs: number;
}

function envMs(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** ENGINE_SILENT_MS tunes how long the engine may stay silent; ENGINE_WATCH_EVERY_MS how often it is asked. */
export const engineWatch = (): EngineWatch => {
  const silentMs = envMs('ENGINE_SILENT_MS', 90_000);
  return { fromTimeoutMs: 60_000, everyMs: envMs('ENGINE_WATCH_EVERY_MS', 10_000), probeTimeoutMs: Math.min(5_000, silentMs), silentMs };
};

export class EngineSilentError extends Error {
  readonly code = 'ENGINE_SILENT';
  constructor(readonly silentMs: number) {
    super(`the CAD engine has not answered for ${Math.round(silentMs / 1000)} s`);
    this.name = 'EngineSilentError';
  }
}

/**
 * Runs `call`, asking `answers` (whether the engine answers at all, right now) every `watch.everyMs` while it waits, and ends it with
 * EngineSilentError once the engine has been silent for `watch.silentMs`. `call` is given the signal that ends it.
 */
export async function watched<T>(
  call: (signal: AbortSignal) => Promise<T>,
  answers: () => Promise<boolean>,
  watch: EngineWatch,
  now: () => number = Date.now,
): Promise<T> {
  const ending = new AbortController();
  let heardAt = now();
  // Held in an object: it is set from the timer, where the compiler does not follow an assignment to a local.
  const ended: { silent: EngineSilentError | null } = { silent: null };
  let asking = false;
  const timer = setInterval(() => {
    if (asking) return;                      // one question at a time: a slow answer is not asked over
    asking = true;
    void answers().then((heard) => heard, () => false).then((heard) => {
      asking = false;
      if (heard) heardAt = now();
      else if (!ended.silent && now() - heardAt >= watch.silentMs) {
        ended.silent = new EngineSilentError(now() - heardAt);
        ending.abort(ended.silent);
      }
    });
  }, watch.everyMs);
  timer.unref();
  try {
    return await call(ending.signal);
  } catch (error) {
    // The transport reports its own cancellation; what the caller is told is why the call was ended.
    throw ended.silent ?? error;
  } finally {
    clearInterval(timer);
  }
}

/** Whether the engine at `url`'s origin answers a plain request now: any HTTP answer counts, whatever its status. */
async function engineAnswers(url: string, headers: Record<string, unknown>, timeoutMs: number): Promise<boolean> {
  const apiKey = Object.entries(headers).find(([name]) => name.toLowerCase() === 'x-api-key')?.[1];
  await axios.get(new URL('/health', url).toString(), {
    adapter: transport, timeout: timeoutMs, validateStatus: () => true, ...(typeof apiKey === 'string' ? { headers: { 'X-API-Key': apiKey } } : {}),
  });
  return true;
}

/** The transport, with the watch on a call that is given long enough to need one. */
const sent: AxiosAdapter = (config) => {
  const watch = engineWatch();
  const url = config.url ? axios.getUri(config) : '';
  if (!/^https?:/i.test(url) || !(typeof config.timeout === 'number' && config.timeout >= watch.fromTimeoutMs)) return transport(config);
  const own = config.signal as AbortSignal | undefined;
  return watched(
    (signal) => transport({ ...config, signal: own ? AbortSignal.any([own, signal]) : signal }),
    () => engineAnswers(url, config.headers.toJSON() as Record<string, unknown>, watch.probeTimeoutMs),
    watch,
  );
};

export const cadEngineHttp = axios.create({
  adapter: (config) => {
    const send = () => breakerFor(CAD_ENGINE).exec(() => sent(config), isServiceUnavailable);
    if (!isMultipart(config.data)) return retryOnRateLimit(send);
    // A multipart body is a one-shot stream. As a Buffer (same boundary) it can be sent again; the form's own headers
    // are set first because axios only adds them for a form object. A part that is a stream cannot be buffered: send once.
    try {
      const form = config.data;
      config.headers.set(form.getHeaders());
      config.data = form.getBuffer();
    } catch {
      return send();
    }
    return retryOnRateLimit(send);
  },
});
