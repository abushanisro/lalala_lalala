// A part's two models in the preview: its look (a mesh an open model made from the part's picture, shown only) and its costed model
// (the solid the cost is computed from). Which one is shown, what is said about the look, and what can be asked for. Pure.
import type { ShownFeatures } from "@/lib/api/cost-studio-turns";
import type { LookState } from "@/lib/api/look-models";

export type ModelView = "look" | "costed";

/** How often a look being made is asked after. */
export const LOOK_POLL_MS = 4_000;

/**
 * The model the preview shows. With no look there is only the costed model. A feature that is lit up belongs to the costed model (its
 * faces are that solid's), so lighting one turns the preview to it. Otherwise it is the person's choice, and the look until they choose.
 */
export function viewOf(state: LookState | null | undefined, chosen: ModelView | null, shown: ShownFeatures | null): ModelView {
  if (!state?.look) return "costed";
  if (shown && shown.faces.length > 0) return "costed";
  return chosen ?? "look";
}

/** The pause before a look is asked after again, or false when none is being made. */
export function lookPolls(state: LookState | null | undefined): number | false {
  return state?.attempt?.status === "generating" ? LOOK_POLL_MS : false;
}

/** What can be asked for: a first look, another one, or nothing (no generator, no picture, or one is being made now). */
export function lookOffer(state: LookState | null | undefined): { label: string; again: boolean } | null {
  if (!state?.enabled || !state.picture || state.attempt?.status === "generating") return null;
  return state.look ? { label: "Make the 3D look again", again: true } : { label: "Make the 3D look", again: false };
}

export interface LookLine { text: string; tone: "plain" | "busy" | "problem" }

/** What is said under the preview about the look, or null when there is nothing to say. */
export function lookLine(state: LookState | null | undefined, view: ModelView): LookLine | null {
  if (!state) return null;
  if (state.attempt?.status === "generating") return { text: "The 3D look is being made from your picture. It takes a few minutes.", tone: "busy" };
  if (state.attempt?.status === "failed") return { text: state.attempt.failure ?? "The 3D look could not be made.", tone: "problem" };
  if (state.look && view === "look") {
    // Says what the look can and cannot tell, and nothing about where the cost comes from: that depends on the part (a solid part
    // may be costed from this shape rebuilt at the stated size, a hollow one never), and the cost panel says which.
    return { text: `Made by AI from your picture: its hidden sides and hole sizes are estimated, not measured.${state.look.stale ? " It shows the earlier picture." : ""}`, tone: "plain" };
  }
  if (state.look) return { text: "The costed model: what the cost is computed from.", tone: "plain" };
  return null;
}
