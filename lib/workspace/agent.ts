// The chat beside a part that was made: a message goes to the agent with what was said so far, and what the agent says and does
// joins the conversation as it happens (its words, each step, a change with the stored cost before and after, a question). A fixed
// order of work, outside React like the build (lib/intake/build.ts), so it goes on while the page is not on screen. What it calls is
// given as `deps`, so it is tested without a server.
import type { ShownFeatures, StudioAbout, StudioErrorCode, StudioEvent, StudioMessage, TurnCostChange } from "@/lib/api/cost-studio-turns";
import type { Entry } from "@/lib/intake/conversation";
import { intakeDraft, newEntryId as newId } from "@/lib/intake/draft";

import { aboutOf, aboutWords } from "./features";
import { displayOf, money } from "./mini-mi";
import { inChat, viewWords } from "./view";

import type { WorkspacePart } from "./workspace";

export interface AgentDeps {
  turn(body: { bomItemId: string; messages: StudioMessage[]; about?: StudioAbout }, onEvent: (event: StudioEvent) => void, signal: AbortSignal): Promise<void>;
  restore(checkpointId: string, force?: boolean): Promise<TurnCostChange>;
  /** The part's cost was changed on the server: what shows it reads it again. */
  changed(itemId: string): void;
  /** The chat pointed at something of the part: the 3D model beside it lights that up (no faces: clears it). */
  show(itemId: string, shown: ShownFeatures): void;
  /** The chat composed a view for the panel: the panel turns to it. `entryId` is the view's entry in the conversation. A card in the conversation is drawn there and does not turn the panel. */
  view(itemId: string, entryId: number): void;
}

export const MAX_MESSAGES = 12;
export const MAX_MESSAGE_CHARS = 4000;

const WHY: Record<StudioErrorCode, string> = {
  rate_limited: "The AI is busy just now. Try again in a moment.",
  budget_exhausted: "The AI allowance for today is used up.",
  upstream_unavailable: "The AI could not be reached. Try again in a moment.",
  refused: "The AI declined to answer that.",
  tool_limit: "That took more steps than one message may. What was done so far is kept: say what to do next.",
  cut_short: "The answer ran out of room, so what is written above is not whole. What was changed so far is kept: ask for the rest, or ask a narrower question.",
  internal: "Something went wrong while answering. Nothing more was changed.",
};

const push = (entry: Entry): void => { intakeDraft.setThread(thread => [...thread, entry]); };
const messageOf = (error: unknown): string => (error instanceof Error && error.message ? error.message : "The chat could not be reached.");

/**
 * What was said, as the agent is given it: the person's messages and the agent's own words, questions and changes, oldest first,
 * the newest twelve. What the build said while it read the drawing is included, as it says what the part is. Words only.
 */
export function historyOf(thread: readonly Entry[]): StudioMessage[] {
  const said = thread.flatMap((entry): StudioMessage[] => {
    if (entry.kind === "user") return entry.text.trim() ? [{ role: "user", content: entry.text.trim() }] : [];
    if (entry.kind === "agent" || entry.kind === "say") return entry.text.trim() ? [{ role: "assistant", content: entry.text.trim() }] : [];
    if (entry.kind === "ask") return [{ role: "assistant", content: entry.text }];
    if (entry.kind === "change") return [{ role: "assistant", content: `(A change was made: ${entry.summary}${entry.undone ? ". It was undone since." : "."})` }];
    if (entry.kind === "view") return [{ role: "assistant", content: viewWords(entry) }];
    return [];
  });
  return said.slice(-MAX_MESSAGES).map(m => ({ ...m, content: m.content.slice(0, MAX_MESSAGE_CHARS) }));
}

/** What a retry adds to the message it repeats, for the agent only. */
export const RETRY_HINT = "(This is a retry: the last attempt at this was interrupted or failed, and a change in it may already have been applied. First read the part as it is now with get_applied_cost. Do only what is not done yet, and never apply a change a second time.)";

/**
 * The message a retry repeats: the person's last message to the agent, when the turn after it ended with the agent saying why it
 * could not answer (an error, a stop, a reload). Null when the last turn was answered, or has not ended.
 */
export function retryOf(thread: readonly Entry[]): string | null {
  const last = thread.at(-1);
  if (last?.kind !== "say") return null;
  const sent = thread.filter(e => e.kind === "user").at(-1);
  return sent?.kind === "user" && sent.agent === true && sent.text.trim() !== "" ? sent.text.replace(/^Try again: /, "") : null;
}

/** The turn under way, if any: Stop ends it. */
let running: AbortController | null = null;

/** True while the chat beside a part is answering. */
export const agentBusy = (): boolean => running !== null;

/**
 * Stop, pressed while the agent answers: the stream is ended. A change that was already being written on the server finishes there,
 * so the preview reads the part again. Returns false when no turn was under way (the build's own Stop is then the one meant).
 */
export function stopAgent(): boolean {
  if (!running) return false;
  running.abort();
  return true;
}

/**
 * Sends the person's message about the part to the agent, and lets what comes back join the conversation. `selected` is what is lit
 * up in the 3D model as the message is sent: the message is about it, and says so under its bubble.
 */
export async function sendToAgent(text: string, part: Pick<WorkspacePart, "itemId">, deps: AgentDeps, selected: ShownFeatures | null = null, retry = false): Promise<void> {
  const said = text.trim();
  if (said === "" || running || intakeDraft.get().working) return;
  const run = newId();
  // A question the agent asked is answered by this message, whatever way it was sent.
  intakeDraft.setThread(thread => thread.map(e => (e.kind === "ask" && !e.answered ? { ...e, answered: true } : e)));
  const about = aboutOf(selected);
  push({ kind: "user", id: run, text: retry ? `Try again: ${said}` : said, files: [], agent: true, ...(about ? { about: aboutWords(selected) } : {}) });
  intakeDraft.setNote("");
  intakeDraft.setWorking(true);
  const stop = new AbortController();
  running = stop;
  let words: number | null = null;       // the entry the agent's words are being written into
  const onEvent = (event: StudioEvent): void => {
    if (event.type === "text") {
      if (words === null) { const id = newId(); words = id; push({ kind: "agent", id, text: event.delta, streaming: true }); return; }
      const at = words;
      intakeDraft.setThread(thread => thread.map(e => (e.kind === "agent" && e.id === at ? { ...e, text: e.text + event.delta } : e)));
    } else if (event.type === "step") {
      const key = `agent:${run}:${event.id}`, detail = event.detail ?? "", { title, state } = event;
      intakeDraft.setThread(thread => (thread.some(e => e.kind === "step" && e.key === key)
        ? thread.map(e => (e.kind === "step" && e.key === key ? { ...e, title, state, detail } : e))
        : [...thread, { kind: "step", id: newId(), key, title, state, detail }]));
      words = null;                       // what is said after a step is a new paragraph of its own
    } else if (event.type === "change") {
      const { type: _type, bomItemId, ...change } = event;
      push({ kind: "change", id: newId(), itemId: bomItemId, ...change });
      deps.changed(bomItemId);
      words = null;
    } else if (event.type === "question") {
      push({ kind: "ask", id: newId(), text: event.text, options: event.options });
    } else if (event.type === "view") {
      const { type: _type, bomItemId, ...view } = event, id = newId();
      push({ kind: "view", id, itemId: bomItemId, ...view });
      if (!inChat(view)) deps.view(bomItemId, id);
      words = null;
    } else if (event.type === "display") {
      // The cost is shown in another currency: the preview reads the part again. Nothing was costed, so there is no change to undo.
      deps.changed(event.bomItemId);
    } else if (event.type === "show") {
      deps.show(part.itemId, { label: event.label, faces: event.faces, occurrence: event.occurrence, ids: event.ids });
    } else if (event.type === "error") {
      push({ kind: "say", id: newId(), text: WHY[event.code] });
    }
  };
  try {
    // A retry tells the agent what happened, so that it does not repeat what was done: the hint goes with the message, not into the bubble.
    const messages = historyOf(intakeDraft.get().thread);
    const last = messages.at(-1);
    if (retry && last?.role === "user") messages[messages.length - 1] = { ...last, content: `${last.content}\n\n${RETRY_HINT}`.slice(0, MAX_MESSAGE_CHARS + RETRY_HINT.length + 2) };
    await deps.turn({ bomItemId: part.itemId, messages, ...(about ? { about } : {}) }, onEvent, stop.signal);
  } catch (error) {
    if (!stop.signal.aborted) push({ kind: "say", id: newId(), text: messageOf(error) });
  } finally {
    const stopped = stop.signal.aborted;
    running = null;
    // Whatever was being written or done ended with the stream: nothing stays "running" on the page.
    intakeDraft.setThread(thread => thread.map(e => (e.kind === "agent" && e.streaming ? { ...e, streaming: false }
      : e.kind === "step" && e.key.startsWith(`agent:${run}:`) && e.state === "running" ? { ...e, state: "failed", detail: "Stopped" } : e)));
    if (stopped) {
      push({ kind: "say", id: newId(), text: "Stopped. If a change was being made, it may have been applied: the preview shows the part as it is now." });
      deps.changed(part.itemId);
    }
    intakeDraft.setWorking(false);
  }
}

/**
 * Undo, pressed on a change: the inputs go back to what they were before it (and before every later change of that part), and the
 * cost engines compute the cost again. Returns why it could not be done (the page then offers to undo anyway when the part was
 * changed elsewhere since), or null when it was.
 */
export async function undoChange(entryId: number, deps: AgentDeps, force = false): Promise<{ why: string; canForce: boolean } | null> {
  const entry = intakeDraft.get().thread.find(e => e.kind === "change" && e.id === entryId);
  if (entry?.kind !== "change" || entry.undone || intakeDraft.get().working) return null;
  intakeDraft.setWorking(true);
  try {
    const undone = await deps.restore(entry.checkpointId, force);
    // The checkpoint's change and every later change of the same part are no longer in the part.
    intakeDraft.setThread(thread => thread.map(e => (e.kind === "change" && e.itemId === entry.itemId && e.id >= entry.id ? { ...e, undone: true } : e)));
    push({ kind: "say", id: newId(), text: `Undone: "${entry.summary}". The cost per part is ${money(undone.after.total, displayOf(undone.display?.after))} again.${undone.warnings.length > 0 ? ` ${undone.warnings.join(" ")}` : ""}` });
    deps.changed(entry.itemId);
    return null;
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return { why: messageOf(error), canForce: code === "checkpoint_superseded" };
  } finally {
    intakeDraft.setWorking(false);
  }
}
