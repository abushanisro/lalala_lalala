/**
 * The Digital Factory a part is costed in until one is saved for it: the same country a new job on the New page starts in
 * (lib/intake/start-in.ts: India, in rupees, unless the deployment names another with NEXT_PUBLIC_DEFAULT_FACTORY). Before, the
 * Manufacturing Intelligence page started every unsaved part at "USA" in dollars while the New page costed it in India (2026-12-10).
 *
 * A deployment that asks for the place each time ("ask") has no country to start in; a part page still needs one, so it is India.
 */
import { CONFIGURED_START } from "@/lib/intake/start-in";

const FALLBACK_FACTORY = "India";

export function defaultFactoryOf(configured: string): string {
  const named = configured.trim();
  return named === "" || named.toLowerCase() === "ask" ? FALLBACK_FACTORY : named;
}

export const DEFAULT_FACTORY = defaultFactoryOf(CONFIGURED_START.location);
