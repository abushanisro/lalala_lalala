// Edit, pressed on a sent message (edit.ts says when it may be): the message is back in the prompt box, with the files it had, to
// be changed and sent again, and the page shows the conversation as it was before it. The conversation itself is cut back only when
// the message is sent again, so the page stays where it is and Cancel has nothing to undo but the box. Sending it again replaces the
// message and everything after it, as in a chat assistant: it is never added below the old conversation. Outside React like the
// build (build.ts), so it is tested without a page.
import { intakeDraft, type IntakeDraft } from "./draft";
import { before, dropsBuild, leavesBehind, sentVia, whyNotEditable, type SentVia, type UserEntry } from "./edit";

export interface TakenBack {
  /** The message that is being edited. */
  entry: UserEntry;
  /** How it was sent, so the box can be set to send it again the same way. */
  via: SentVia;
  /** A project was already made from the message: it is not touched and stays in Projects, and sending makes a new one. */
  left: boolean;
  /** What was in the prompt box: Cancel puts it back. */
  was: Pick<IntakeDraft, "note" | "files">;
}

/**
 * Takes a sent message back for editing: its words and files go into the prompt box. `box` is how the prompt box is set now: a
 * message kept from before the way it was sent was recorded is sent again that way. Returns null, and changes nothing, when the
 * message may not be edited.
 */
export function takeBack(entry: UserEntry, box: NonNullable<UserEntry["via"]>): TakenBack | null {
  const now = intakeDraft.get();
  if (whyNotEditable(now.thread, entry.id, now.working, now.build?.review === "ready") !== null) return null;
  intakeDraft.setNote(entry.text);
  intakeDraft.setFiles(entry.files);
  return { entry, via: sentVia(entry, box), left: leavesBehind(now.thread, entry.id), was: { note: now.note, files: now.files } };
}

/** Edits that were sent or cancelled: a late Send or Cancel of one does nothing. */
const finished = new WeakSet<TakenBack>();

/**
 * Whether the message is still being edited in `now`: it was neither sent nor cancelled, the conversation is not busy, and the very
 * message is still in it and may still be edited. What else changed in the conversation meanwhile (a step's state, a title, a
 * result marked as kept) does not end the edit: ending it there left the old conversation on the page and sent the edited message
 * below it, a duplicate of the conversation.
 */
export function holdsIn(taken: TakenBack, now: Pick<IntakeDraft, "thread" | "working" | "build">): boolean {
  return !finished.has(taken) && !now.working && now.thread.includes(taken.entry)
    && whyNotEditable(now.thread, taken.entry.id, false, now.build?.review === "ready") === null;
}

/** Whether the message is still being edited, as the conversation stands now. */
export const holds = (taken: TakenBack): boolean => holdsIn(taken, intakeDraft.get());

/** Cancel: the prompt box is as it was before the message was taken back. The conversation was never touched. */
export function putBack(taken: TakenBack): boolean {
  if (!holds(taken)) return false;
  finished.add(taken);
  intakeDraft.setNote(taken.was.note);
  intakeDraft.setFiles(taken.was.files);
  return true;
}

/**
 * Send, pressed while the message is edited: the conversation is cut back to before the message, so that what the box sends next
 * goes into the conversation as it was then. A build whose own message goes with the cut is gone with it. The box still holds the
 * message at this point, so a chat cut back to its first message is never seen with nothing in it, and keeps its place, its title
 * and its pin in the list of chats (draft.ts). Returns false, and cuts nothing, when the message is no longer being edited.
 */
export function cutBack(taken: TakenBack): boolean {
  if (!holds(taken)) return false;
  finished.add(taken);
  if (dropsBuild(intakeDraft.get().thread, taken.entry.id)) intakeDraft.setBuild(null);
  intakeDraft.setThread(thread => before(thread, taken.entry.id));
  return true;
}
