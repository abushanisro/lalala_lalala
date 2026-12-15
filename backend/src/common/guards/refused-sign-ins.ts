import { createHash } from 'node:crypto';

/** How often one login may be refused in a minute before further attempts with it are answered 429 without being looked at. */
export const DEFAULT_REFUSED_SIGN_IN_LIMIT = 30;
const WINDOW_MS = 60_000;
export const MAX_LOGINS = 10_000;

/** AUTH_REFUSED_LIMIT_PER_MINUTE, when it is a whole number above zero; else the default (a mistyped value must not switch the limit off). */
export function refusedSignInLimit(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.AUTH_REFUSED_LIMIT_PER_MINUTE);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_REFUSED_SIGN_IN_LIMIT;
}

/**
 * Refused sign-ins, counted per login token.
 *
 * The rate limiter runs once the caller is known, so a request refused at sign-in is never counted by it. A login that is valid at
 * Auth0 but not invited here costs two database calls, and a row in the link log, every time it is tried. Counted here, such a login
 * is looked at a limited number of times a minute; after that it is answered 429 before any verification or database work.
 *
 * The count is per token, not per address: people behind one address (an office) do not lock each other out, and a person who is
 * let in later is not held back by someone else's refusals. Only a digest of the token is kept, never the token.
 */
export class RefusedSignIns {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number = DEFAULT_REFUSED_SIGN_IN_LIMIT,
    private readonly now: () => number = Date.now,
  ) {}

  /** Seconds until a sign-in with this token is looked at again; 0 when it may be tried now. */
  retryAfterSeconds(token: string): number {
    const window = this.windows.get(digest(token));
    if (!window || window.resetAt <= this.now() || window.count < this.limit) return 0;
    return Math.ceil((window.resetAt - this.now()) / 1000);
  }

  /** One more refusal of this token. */
  record(token: string): void {
    const key = digest(token);
    const now = this.now();
    const window = this.windows.get(key);
    if (window && window.resetAt > now) {
      window.count += 1;
      return;
    }
    if (this.windows.size >= MAX_LOGINS) {
      for (const [k, w] of this.windows) if (w.resetAt <= now) this.windows.delete(k);
      // A flood of different tokens must not free the ones already held back: room is made from the oldest logins still under the
      // limit, and when every one held is at it, the new login is not counted (the memory stays bounded either way).
      if (this.windows.size >= MAX_LOGINS) {
        const oldest = [...this.windows].find(([, w]) => w.count < this.limit);
        if (oldest) this.windows.delete(oldest[0]);
        else return;
      }
    }
    this.windows.set(key, { count: 1, resetAt: now + WINDOW_MS });
  }
}

const digest = (token: string): string => createHash('sha256').update(token).digest('hex');
