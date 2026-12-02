// Editing a message that was already sent, as in a chat assistant: the conversation goes back to just before that message, and the
// message is back in the prompt box, with the files it had, to be changed and sent again (take-back.ts). Pure: what may be edited,
// and the conversation cut back.
import type { Entry } from "./conversation";

export type UserEntry = Extract<Entry, { kind: "user" }>;
/** How a message goes out: to build, to plan, as a question (Ask), or to the chat beside a made part. */
export type SentVia = NonNullable<UserEntry["via"]> | "agent";

/** A message that began a build (Build or Plan): what the build asked and made after it is its own. */
const beganBuild = (entry: Entry): boolean => entry.kind === "user" && !entry.agent && entry.via !== "ask" && entry.to !== "planner";
/** Something a build did on its way to the parts: a question it asked, the creation it began, what it made. */
const ofABuild = (entry: Entry): boolean => entry.kind === "question" || entry.kind === "result" || entry.kind === "model" || (entry.kind === "processes" && entry.from !== "ask")
  || (entry.kind === "step" && entry.key.startsWith("make:"));

/**
 * How the message is sent again: the way it was first sent. A message kept from before that was recorded goes the way the box is
 * set now (`box`), as it would if it were typed again.
 */
export function sentVia(entry: UserEntry, box: NonNullable<UserEntry["via"]>): SentVia {
  return entry.agent ? "agent" : entry.via ?? box;
}

/**
 * Why a sent message cannot be edited, or null when it can. Editing takes the conversation back to before the message, so it is
 * refused where that would leave the conversation or a part in a state the page cannot show truthfully:
 *
 *  - while the conversation is busy;
 *  - a message to the chat beside a part, after which that part's cost was changed: the change is on the server and its Undo would
 *    be cut away with the conversation, so it is undone first;
 *  - a question asked in the middle of a build that went on after it: the build's later question, or what it made, would be cut
 *    away while the build's own message stays;
 *  - while a plan waits to be checked (`planWaits`), any message but the one the plan came from: the box is the plan's then.
 *
 * A message that parts were already made from can be edited: the project made from it is not touched and stays in Projects, and
 * sending the message again makes a new one (`leavesBehind` says so, for the page to tell the person).
 */
export function whyNotEditable(thread: readonly Entry[], entryId: number, working: boolean, planWaits = false): string | null {
  const at = thread.findIndex(entry => entry.id === entryId);
  const entry = thread[at];
  if (entry?.kind !== "user") return "Only a message you sent can be edited.";
  if (working) return "Wait until this is finished, or stop it.";
  // What was said to the planner while it made a plan is one step of that plan: the plan is corrected by saying the next thing.
  if (entry.to === "planner") return "A correction of the plan is not edited. Type the next correction below.";
  // A message with no record of how it was sent (a chat kept from before messages could be edited) is taken back only where it is
  // the first message of the conversation: everything after it then goes with it, whatever way it was sent.
  if (!entry.agent && !entry.via && thread.findIndex(other => other.kind === "user") !== at) {
    return "This message is from an earlier version of the chat and cannot be edited. Send it as a new message.";
  }
  const after = thread.slice(at + 1);
  if (planWaits && !beganBuild(entry) && !after.some(beganBuild)) return "A plan is waiting to be checked. Create the project from it first, or start over.";
  // A part made after the message is left behind with every change made to it. A part made before it stays beside the chat.
  const left = new Set(after.flatMap(later => (later.kind === "result" ? later.result.parts.map(part => part.itemId) : later.kind === "model" ? [later.itemId] : [])));
  if (after.some(later => later.kind === "change" && !later.undone && !left.has(later.itemId))) return "A change was made after this message. Undo that change first.";
  let own = beganBuild(entry);
  for (const later of after) {
    if (beganBuild(later)) own = true;
    else if (!own && ofABuild(later)) return "The build went on after this message, so it cannot be edited. Ask it as a new message.";
  }
  return null;
}

/**
 * Whether something made from the message (or after it) stays on the server when the conversation is taken back to before it: a
 * project that was created, or whose creation was begun. It is not deleted; sending the message again makes a new one.
 */
export function leavesBehind(thread: readonly Entry[], entryId: number): boolean {
  const at = thread.findIndex(entry => entry.id === entryId);
  return at >= 0 && thread.slice(at + 1).some(later => later.kind === "result" || later.kind === "model" || (later.kind === "step" && later.key.startsWith("make:")));
}

/** The conversation as it was just before the message: what the edited message is sent into. */
export function before(thread: readonly Entry[], entryId: number): Entry[] {
  const at = thread.findIndex(entry => entry.id === entryId);
  return at < 0 ? [...thread] : thread.slice(0, at);
}

/** Whether cutting the conversation back to the message takes a build's own message away: that build is then begun again or dropped. */
export function dropsBuild(thread: readonly Entry[], entryId: number): boolean {
  const at = thread.findIndex(entry => entry.id === entryId);
  return at >= 0 && thread.slice(at).some(beganBuild);
}
