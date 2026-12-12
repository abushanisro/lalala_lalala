// The New page prompt's state that outlives the page: what is typed and added, the conversation so far, and a build that is under
// way. It lives outside the page, so it is all still there when the person goes elsewhere in the app and comes back, and a build
// that is running or waiting for an answer goes on. It is also kept by the browser for the person (`keepIn`, given
// draft-storage.ts by the page; the text in session storage as well, so it is there at the first paint), so a reload brings it
// back: the text, the files, the conversation and an open question. Work that was under way when the page was reloaded cannot go
// on, and the conversation says so (`settled`).
//
// Each conversation is kept as a chat of its own. The tab has one open (the draft below); `intakeChats` is the list of the
// person's kept chats, to go back to one or start a new one. The build's functions write to the open chat, so a chat is not left
// while it is busy.
import { provideAiSubject } from "@/lib/ai/subject";
import type { IntakeBrief, ProcessFamily } from "@/lib/api/drawing-readings";
import type { AssemblyContext, PlanSource, PlanWork } from "@/lib/api/intake-plans";

import { NEED_KINDS, type Entry } from "./conversation";
import { hasOwnCad, type IntakePlan } from "./plan";
import { bomPath, partPath, type Made } from "./run";

/** A build between its first reading and its result: the plan as far as it is known, and the questions that are closed. */
export interface BuildState {
  plan: IntakePlan;
  files: File[];
  /** What each drawing itself indicated as its process (by file name), for the question about it. */
  reads: Record<string, { family: ProcessFamily; reason: string } | null>;
  /** The questions closed without changing the plan: skipped, or answered with what it already was (conversation.ts needKey). */
  closed: string[];
  /** What the person's own words state that a cost needs (how many, for how long, where, how it is made): not asked again. */
  stated?: IntakeBrief;
  /**
   * Plan mode: nothing is created until the person has checked the plan. "asking" while questions are open or it is being made;
   * "ready" once the plan is theirs to check and correct.
   */
  review?: "asking" | "ready";
  /**
   * Set when Plan mode's planner makes the plan (planner.ts), in place of the fixed questions: the web searches the plan has used and
   * the pages they returned, and what the planner looked up and searched (`work`), all of which go back with each turn.
   */
  planner?: { searchesUsed: number; sources: PlanSource[]; work?: PlanWork };
  /** A CAD file read before anything is created (cad-uploads, held): its parts as the planner is told them. */
  cad?: { uploadId: string; context: AssemblyContext };
  /**
   * What the build made before it asked anything, when it was given a CAD file: the project and its BOM, with the file imported into
   * it, so its parts stand beside the chat while the questions are asked (run.ts beginIntake). The build carries on with these.
   */
  made?: Made;
  /** The processes of its parts were put to the person to review (or could not be): they are not suggested a second time. */
  reviewed?: true;
}

export interface IntakeDraft {
  note: string;
  files: File[];
  thread: Entry[];
  build: BuildState | null;
  /** The engine is busy (reading, creating, answering): the prompt waits. False while a question is open for the person. */
  working: boolean;
  /** The person pressed Stop while parts were being created: it ends after the step in hand. */
  stopping: boolean;
}

/** What the list knows of a chat besides when it was last changed. */
export interface ChatLabel {
  /** What the list calls it. */
  title: string;
  /** The title was given (by the model, or typed by the person): it is kept, where the first line sent would otherwise name the chat. */
  named?: boolean;
  /** Kept at the top of the list. */
  pinned?: boolean;
  /** The page of what the chat made (the part's Manufacturing Intelligence page, else its BOM), once it made something. */
  made?: string;
}
/** A chat as the browser keeps it. */
export interface SavedDraft extends ChatLabel { note: string; files: File[]; thread: Entry[]; build: BuildState | null; working: boolean; savedAt: number }
/** A kept chat in the list: only chats in which something was sent are listed. */
export interface ChatSummary extends ChatLabel { id: string; updatedAt: number }
export interface DraftStorage {
  /** The id of the chat this tab has open. */
  readonly open: string;
  /** The open chat as it was kept, if it was. */
  load(): Promise<SavedDraft | null>;
  /** Keeps the open chat (the latest given wins); a chat with nothing in it removes what was kept. */
  save(draft: Omit<SavedDraft, "savedAt">): void;
  /** The person's kept chats, the newest first. */
  chats(): Promise<ChatSummary[]>;
  /** A kept chat as it was kept, without opening it. */
  read?(chat: string): Promise<SavedDraft | null>;
  /** Makes another kept chat the open one, and gives it as it was kept. */
  turnTo(chat: string): Promise<SavedDraft | null>;
  /** Opens a new, empty chat: what the tab had stays kept. */
  fresh(): void;
  remove(chat: string): Promise<void>;
  /** Changes how a kept chat is listed (its title, whether it is pinned), leaving the rest of it as it is. */
  label(chat: string, change: Partial<ChatLabel>): Promise<void>;
  /** Removes every chat of the person from this browser. */
  forget(): Promise<void>;
}

/** What the list calls a chat: the first line of what was first sent, else the first file sent, else "New chat". */
export function chatTitle(thread: readonly Entry[]): string {
  const sent = thread.find(e => e.kind === "user");
  const line = sent?.kind === "user" ? sent.text.trim().split("\n")[0] ?? "" : "";
  if (line !== "") return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
  return (sent?.kind === "user" ? sent.files[0]?.name : undefined) ?? "New chat";
}

/** The page of what a chat made: its last result's part, else its BOM. */
function madeBy(thread: readonly Entry[]): string | undefined {
  const result = thread.filter(e => e.kind === "result").at(-1);
  return result?.kind === "result" ? partPath(result.result) ?? bomPath(result.result) : undefined;
}

/** The list's order: pinned chats first, then the newest. */
const ordered = (list: ChatSummary[]): ChatSummary[] => [...list].sort((a, b) => Number(b.pinned ?? false) - Number(a.pinned ?? false) || b.updatedAt - a.updatedAt);

const INTERRUPTED = "Interrupted: the page was reloaded";
/** Said in a chat kept from before 3D models stopped being made from pictures and drawings, where its build cannot go on. */
export const NO_MODEL_FROM_PICTURE = "This chat was kept from an earlier version, which made a 3D model from a picture or a drawing. That is no longer done: a part is shown and costed from its own CAD file only. What was made stays as it is. To cost the part, send its CAD file (STEP or Parasolid) in a new message.";

/**
 * A build kept from an earlier version that cannot go on as it was: it was on its way to a 3D model made from a picture or a
 * drawing. It asked for the size or the wall of that model; or it had created its parts first so their models could be generated
 * (`made.items`, which nothing writes now); or its planner was planning a part that has no CAD file.
 */
function ofAnEarlierVersion(build: BuildState | null, thread: readonly Entry[]): boolean {
  if (!build) return false;
  if (thread.some(e => e.kind === "question" && e.answer === null && !NEED_KINDS.includes(e.question.need.kind))) return true;
  if (Object.keys((build.made as { items?: Record<string, string> } | undefined)?.items ?? {}).length > 0) return true;
  return build.planner !== undefined && build.cad === undefined && !build.plan.parts.some(hasOwnCad);
}

/**
 * A saved draft as the page takes it back after a reload. What was said and asked comes back as it was, and an open question can be
 * answered and the build goes on. Work that was under way (a reading, an answer, parts being created) ended with the page: its
 * step says so, and the conversation says what that means. A reading or an answer is simply sent again, so what was sent goes back
 * into the box; parts being created may or may not have been made, so nothing is repeated and the person is pointed to Projects.
 * A result that comes back is marked, so the page shows it and does not open it again.
 */
export function settled(saved: Omit<SavedDraft, "savedAt">): IntakeDraft {
  if (ofAnEarlierVersion(saved.build, saved.thread)) {
    // Its open question is closed and its build is let go: nothing here asks for, builds or generates a model any more. The parts
    // it made stay beside the chat (workspace.ts), and the conversation says what to do instead.
    const closed: Entry[] = saved.thread.map(e => (e.kind === "question" && e.answer === null ? { ...e, answer: { action: "skip" as const } } : e));
    const back = settled({ ...saved, thread: closed, build: null, working: false });
    return { ...back, thread: [...back.thread, { kind: "say", id: Date.now(), text: NO_MODEL_FROM_PICTURE }] };
  }
  const thread: Entry[] = saved.thread.map(e => (e.kind === "step" && e.state === "running" ? { ...e, state: "failed", detail: INTERRUPTED }
    : e.kind === "result" ? { ...e, restored: true } : e.kind === "agent" && e.streaming ? { ...e, streaming: false } : e));
  // A review of processes that waits for its OK is the build's too (one after an Ask has no build: it starts one).
  const asked = thread.some(e => (e.kind === "question" && e.answer === null) || (e.kind === "processes" && e.from !== "ask" && !e.approved));
  const settledDraft = { thread, working: false, stopping: false };
  // An open question can still be answered, and a plan that was waiting to be checked still is.
  if (!saved.working) return { ...settledDraft, note: saved.note, files: saved.files, build: asked || saved.build?.review === "ready" ? saved.build : null };

  const sent = saved.thread.filter(e => e.kind === "user").at(-1);
  const since = sent ? saved.thread.slice(saved.thread.indexOf(sent)) : saved.thread;
  if (sent?.agent) {
    // A turn of the chat beside a part: a change it was making may or may not have been applied, so nothing is sent again by itself,
    // and the build the chat belongs to (an open question, a plan to check) is as it was.
    const say = "The page was reloaded while this was being answered, so it stopped. If a change was being made, it may have been applied: the preview shows the part as it is now.";
    return { ...settledDraft, thread: [...thread, { kind: "say", id: Date.now(), text: say }], note: saved.note, files: saved.files, build: asked || saved.build?.review === "ready" ? saved.build : null };
  }
  const creating = since.some(e => e.kind === "step" && e.key.startsWith("make:"));
  if (creating) {
    // What was made is kept in the conversation as it is made (build.ts create): every part already in the BOM is shown, and the ones
    // not costed can be costed again from there. Before any part was in it, what was made is in Projects.
    const kept = since.some(e => e.kind === "result");
    const say = kept
      ? "The page was reloaded while the parts were being costed, so it stopped here. Every part is in its BOM above: the ones not costed say so, and Cost again costs them."
      : "The page was reloaded while this was being created, so it stopped here. What was already made is in Projects: look there before sending it again.";
    return { ...settledDraft, thread: [...thread, { kind: "say", id: Date.now(), text: say }], note: saved.note, files: saved.files, build: null };
  }
  // Nothing was created yet: what was sent goes back into the box, unless the person has put something else there since.
  const back = saved.note === "" && saved.files.length === 0 && sent ? { note: sent.text, files: sent.files } : { note: saved.note, files: saved.files };
  const say = `The page was reloaded while this was being worked on, so it stopped. Nothing was created.${back.files.length > 0 || back.note !== "" ? " What you sent is back in the box below: send it again." : ""}`;
  return { ...settledDraft, thread: [...thread, { kind: "say", id: Date.now(), text: say }], ...back, build: null };
}

const NOTE_KEY = "intake.draft.note";
const EMPTY: IntakeDraft = { note: "", files: [], thread: [], build: null, working: false, stopping: false };

const savedNote = (): string => { try { return sessionStorage.getItem(NOTE_KEY) ?? ""; } catch { return ""; } };
const saveNote = (note: string): void => {
  try {
    if (note === "") sessionStorage.removeItem(NOTE_KEY);
    else sessionStorage.setItem(NOTE_KEY, note);
  } catch { /* the text is then kept for this visit only */ }
};

let draft: IntakeDraft | null = null;
const listeners = new Set<() => void>();
/** Where every change is kept, once what the tab had before has been read from it. */
let storage: DraftStorage | null = null;
let restoring: Promise<void> | null = null;
/** The person's kept chats, the newest first: the same array until the list changes. */
let chats: ChatSummary[] = [];
const chatListeners = new Set<() => void>();
function setChats(next: ChatSummary[]): void {
  chats = next;
  for (const listener of chatListeners) listener();
}
type Change<T> = T | ((current: T) => T);
const applied = <T>(change: Change<T>, current: T): T => (typeof change === "function" ? (change as (current: T) => T)(current) : change);

function update(change: (current: IntakeDraft) => IntakeDraft): void {
  const before = intakeDraft.get();
  draft = change(before);
  if (draft.note !== before.note) saveNote(draft.note);
  const { note, files, thread, build, working } = draft;
  if (storage) {
    // The open chat is in the list once something was sent in it, under the title it was given, else the first line sent. It stays
    // there as it is while its first message is back in the prompt box to be edited (take-back.ts): the conversation is empty then,
    // but the chat is not. It leaves the list once nothing was sent in it and nothing is in the box.
    const open = storage.open, listed = chats.find(c => c.id === open);
    const inTheBox = note !== "" || files.length > 0;
    const made = madeBy(thread);
    const title = listed && (listed.named || (thread.length === 0 && inTheBox)) ? listed.title : chatTitle(thread);
    const label: ChatLabel = { title, ...(listed?.named ? { named: true } : {}), ...(listed?.pinned ? { pinned: true } : {}), ...(made ? { made } : {}) };
    storage.save({ ...label, note, files, thread, build, working });
    if (thread.length === 0) { if (listed && !inTheBox) setChats(chats.filter(c => c.id !== open)); }
    else if (thread !== before.thread || !listed) setChats(ordered([{ ...label, id: open, updatedAt: Date.now() }, ...chats.filter(c => c.id !== open)]));
  }
  for (const listener of listeners) listener();
}

// What the New page's AI calls are spent on (lib/ai/subject.ts): the chat that is open, and the BOM the build under way has made.
// A build that has made nothing yet names only its chat; the server gives the chat's calls to the BOM once there is one.
provideAiSubject(() => ({ chatId: storage?.open ?? null, bomId: draft?.build?.made?.bomId ?? null }));

let lastEntryId = 0;
/**
 * A new id for an entry of the conversation. The build, the planner and the chat beside a part all write into one conversation, so
 * they take their ids from one place: two entries made in the same millisecond still have different ids.
 */
export const newEntryId = (): number => (lastEntryId = Math.max(lastEntryId + 1, Date.now()));

export const intakeDraft = {
  /** What a page shows before the browser's own draft is known (on the server, and for the first paint). */
  empty: EMPTY,
  /** The draft as it stands: the same object until something changes it. */
  get: (): IntakeDraft => (draft ??= { ...EMPTY, note: savedNote() }),
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  /**
   * Keeps the draft in `kept` from now on, after taking back what it holds: once, and only into a draft the person has not begun
   * again in the meantime (their newer text, files or conversation win).
   */
  keepIn: (kept: DraftStorage): Promise<void> => (restoring ??= Promise.all([kept.load().catch(() => null), kept.chats().catch((): ChatSummary[] => [])]).then(([saved, listed]) => {
    storage = kept;
    setChats(ordered(listed));
    const now = intakeDraft.get();
    if (!saved || now.files.length > 0 || now.thread.length > 0) return;
    const back = settled(saved);
    update(() => ({ ...back, note: now.note !== "" ? now.note : back.note }));
  })),
  setNote: (note: string): void => { update(d => ({ ...d, note })); },
  setFiles: (files: Change<File[]>): void => { update(d => ({ ...d, files: applied(files, d.files) })); },
  setThread: (thread: Change<Entry[]>): void => { update(d => ({ ...d, thread: applied(thread, d.thread) })); },
  setBuild: (build: BuildState | null): void => { update(d => ({ ...d, build })); },
  setWorking: (working: boolean): void => { update(d => ({ ...d, working })); },
  setStopping: (stopping: boolean): void => { update(d => ({ ...d, stopping })); },
  /** What was typed and added has been sent or used: the conversation stays. */
  clearInputs: (): void => { update(d => ({ ...d, note: "", files: [] })); },
  clear: (): void => { update(() => EMPTY); },
};

/**
 * The person's kept chats, for the list beside the page, and going from one to another. A chat is left only while it is not busy
 * (a build under way writes to the open chat): `startNew` and `open` say false when it is, and nothing changes.
 */
export const intakeChats = {
  none: [] as ChatSummary[],
  /** The kept chats, the newest first. */
  get: (): ChatSummary[] => chats,
  subscribe: (listener: () => void): (() => void) => {
    chatListeners.add(listener);
    return () => { chatListeners.delete(listener); };
  },
  /** The id of the chat that is open, once the browser's storage is in use. */
  openId: (): string | null => storage?.open ?? null,
  /** A new, empty chat. What was open stays in the list, to go back to. */
  startNew: (): boolean => {
    if (intakeDraft.get().working) return false;
    storage?.fresh();
    update(() => EMPTY);
    return true;
  },
  /** Goes back to a kept chat: its text, files and conversation, and its question if one was open. */
  open: async (chat: string): Promise<boolean> => {
    const kept = storage;
    if (!kept || intakeDraft.get().working) return false;
    if (kept.open === chat) return true;
    const saved = await kept.turnTo(chat);
    update(() => (saved ? settled(saved) : EMPTY));
    return true;
  },
  /** Deletes a kept chat. The open one is replaced by a new, empty chat. */
  remove: async (chat: string): Promise<void> => {
    const kept = storage;
    if (!kept) return;
    if (kept.open === chat) { if (!intakeChats.startNew()) return; }
    await kept.remove(chat);
    setChats(chats.filter(c => c.id !== chat));
  },
  /** Gives a kept chat a title of its own (from the model, or typed by the person): it is kept from then on. */
  rename: async (chat: string, title: string): Promise<void> => {
    const name = title.trim().slice(0, 80);
    if (name === "" || !chats.some(c => c.id === chat)) return;
    setChats(chats.map(c => (c.id === chat ? { ...c, title: name, named: true } : c)));
    await storage?.label(chat, { title: name, named: true });
  },
  /** Keeps a chat at the top of the list, or lets it go back among the others. */
  pin: async (chat: string, pinned: boolean): Promise<void> => {
    if (!chats.some(c => c.id === chat)) return;
    setChats(ordered(chats.map(c => (c.id === chat ? { ...c, pinned } : c))));
    await storage?.label(chat, { pinned });
  },
  /** Signing out: nothing of the person's chats stays in this browser. The chats kept with the account stay there. */
  forget: async (): Promise<void> => {
    const kept = storage;
    // Let go of the storage first: emptying the open chat must not be kept as a change to it (it would empty it in the account too).
    storage = null;
    restoring = null;
    update(() => EMPTY);
    setChats([]);
    await kept?.forget();
  },
};
