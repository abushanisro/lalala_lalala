// The New page's chats kept with the person's account as well as in the browser, so signing out, another browser or another machine
// does not lose them. The browser's copy (draft-storage.ts) stays the one a chat is opened from where it has it: it holds the files
// that were sent. The server's copy holds the conversation as text, with each file by its name, type and size, and is what a chat
// is opened from anywhere else; its files are then empty stand-ins under their names. Signing out removes the browser's copy only.
import { NOT_KEPT, type ServerChat, type ServerChatLabel, type ServerChatSummary } from "@/lib/api/intake-chats";

import type { Entry } from "./conversation";
import type { BuildState, ChatLabel, ChatSummary, DraftStorage, SavedDraft } from "./draft";

/** What the server is asked (lib/api/intake-chats.ts): null where it did not answer, NOT_KEPT where it answered that it has no such chat. */
export interface ChatServer {
  list(): Promise<ServerChatSummary[] | null>;
  get(id: string): Promise<ServerChat | null | typeof NOT_KEPT>;
  keep(id: string, chat: ServerChatLabel & { title: string; chat: Record<string, unknown> }): Promise<ServerChatSummary | null>;
  label(id: string, change: ServerChatLabel): Promise<ServerChatSummary | null>;
  remove(id: string): Promise<unknown>;
}

/** Changes come a keystroke at a time: the server is written once they pause this long. */
const WAIT_MS = 1_000;
/** The server's copy is taken over the browser's only when it is newer by more than this (it was changed elsewhere). */
const NEWER_MS = 2_000;

interface FileName { name: string; type: string; size: number }
const named = (files: readonly File[]): FileName[] => files.map(f => ({ name: f.name, type: f.type, size: f.size }));
const standIns = (files: unknown): File[] =>
  Array.isArray(files) ? (files as FileName[]).filter(f => typeof f.name === "string").map(f => new File([], f.name, { type: f.type })) : [];

/** The conversation as the server keeps it: files by name, nothing waiting in the box that has files. */
export function toServer(draft: Omit<SavedDraft, "savedAt">): Record<string, unknown> {
  const thread = draft.thread.map(e => (e.kind === "user" ? { ...e, files: named(e.files) } : e));
  const build = draft.build ? { ...draft.build, files: named(draft.build.files) } : null;
  return { note: draft.note, thread, build, working: draft.working };
}

/** A chat as the server kept it, made a draft again: each file an empty stand-in under its name. */
export function fromServer(kept: ServerChat): SavedDraft {
  const chat = kept.chat as { note?: unknown; thread?: unknown; build?: unknown; working?: unknown };
  const thread = (Array.isArray(chat.thread) ? chat.thread as Entry[] : []).map(e => (e.kind === "user" ? { ...e, files: standIns(e.files) } : e));
  const build = chat.build && typeof chat.build === "object" ? { ...(chat.build as BuildState), files: standIns((chat.build as { files?: unknown }).files) } : null;
  return {
    title: kept.title, ...(kept.named ? { named: true } : {}), ...(kept.pinned ? { pinned: true } : {}), ...(kept.made ? { made: kept.made } : {}),
    note: typeof chat.note === "string" ? chat.note : "", files: [], thread, build, working: chat.working === true, savedAt: Date.parse(kept.updatedAt),
  };
}

const summaryOf = (kept: ServerChatSummary): ChatSummary => ({
  id: kept.id, title: kept.title, updatedAt: Date.parse(kept.updatedAt),
  ...(kept.named ? { named: true } : {}), ...(kept.pinned ? { pinned: true } : {}), ...(kept.made ? { made: kept.made } : {}),
});
const labelOf = (draft: ChatLabel): ServerChatLabel & { title: string } => ({
  title: draft.title.trim() === "" ? "New chat" : draft.title.slice(0, 200), named: draft.named === true, pinned: draft.pinned === true, ...(draft.made ? { made: draft.made } : {}),
});

/** Chat ids the server answered it does not keep. */
export interface NotKept { has(id: string): boolean; add(id: string): void; delete(id: string): void }

/**
 * The ids the server said it does not keep, remembered for the tab's session (sessionStorage under `key`). The chat a tab has open
 * is usually one nothing was sent in, which the server never has: without this it was asked for, and answered 404, on every page
 * (QA BUG-08). Where sessionStorage can't be used, they are remembered for as long as the page is open.
 */
export function sessionNotKept(key: string, storage: Pick<Storage, "getItem" | "setItem"> | null = typeof window !== "undefined" ? window.sessionStorage : null): NotKept {
  let ids = new Set<string>();
  try {
    const stored: unknown = JSON.parse(storage?.getItem(key) ?? "[]");
    if (Array.isArray(stored)) ids = new Set(stored.filter((id): id is string => typeof id === "string"));
  } catch { /* nothing usable stored: start empty */ }
  const write = (): void => { try { storage?.setItem(key, JSON.stringify([...ids])); } catch { /* full or blocked: kept in memory */ } };
  return {
    has: id => ids.has(id),
    add: id => { if (!ids.has(id)) { ids.add(id); write(); } },
    delete: id => { if (ids.delete(id)) write(); },
  };
}

/**
 * The person's chats kept in `browser` (null where the browser keeps nothing) and on `server`. A chat is written to the server once
 * something was sent in it; one the browser had from before this is written there the first time the list is read.
 */
export function keptWithAccount(browser: DraftStorage | null, server: ChatServer, notKept: NotKept = sessionNotKept("intake-chats-not-kept", null)): DraftStorage {
  let ownOpen = crypto.randomUUID();
  const openNow = (): string => browser?.open ?? ownOpen;
  /** The chats the server is known to have: a chat emptied out is removed there only if it is one of them. */
  const onServer = new Set<string>();
  const waiting = new Map<string, Omit<SavedDraft, "savedAt">>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const writeOne = async (id: string, draft: Omit<SavedDraft, "savedAt">): Promise<void> => {
    if (draft.thread.length === 0) {
      // Nothing sent: a chat with nothing at all in it is gone; one whose first message is back in the box to be edited stays as it was.
      if (draft.note === "" && draft.files.length === 0 && onServer.has(id)) { onServer.delete(id); await server.remove(id); }
      return;
    }
    if (await server.keep(id, { ...labelOf(draft), chat: toServer(draft) })) { onServer.add(id); notKept.delete(id); }
  };
  const flush = async (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = null;
    const all = [...waiting];
    waiting.clear();
    await Promise.all(all.map(([id, draft]) => writeOne(id, draft)));
  };
  if (typeof window !== "undefined") window.addEventListener("pagehide", () => { void flush(); });

  /** The browser's copy, unless the server's is newer by more than a moment (the chat went on elsewhere); either where only one has it. */
  const newer = async (id: string, local: SavedDraft | null): Promise<SavedDraft | null> => {
    // Already answered "not kept" in this tab: until this browser writes it there, the server still does not have it.
    if (notKept.has(id)) return local;
    const kept = await server.get(id);
    if (kept === NOT_KEPT) { notKept.add(id); return local; }
    if (kept) onServer.add(id);
    if (!kept) return local;
    const remote = fromServer(kept);
    return !local || remote.savedAt > local.savedAt + NEWER_MS ? remote : local;
  };

  return {
    get open() { return openNow(); },
    load: async () => newer(openNow(), browser ? await browser.load() : null),
    save: draft => {
      browser?.save(draft);
      waiting.set(openNow(), draft);
      if (draft.thread.length === 0 && draft.note === "" && draft.files.length === 0) void flush();
      else timer ??= setTimeout(() => { void flush(); }, WAIT_MS);
    },
    chats: async () => {
      const [local, remote] = await Promise.all([browser ? browser.chats() : Promise.resolve([]), server.list()]);
      if (!remote) return local;
      for (const kept of remote) { onServer.add(kept.id); notKept.delete(kept.id); }
      const byId = new Map<string, ChatSummary>(remote.map(kept => [kept.id, summaryOf(kept)]));
      for (const chat of local) {
        const there = byId.get(chat.id);
        if (!there || chat.updatedAt >= there.updatedAt) byId.set(chat.id, chat);
        // Kept by this browser only (from before chats were kept with the account): it is written to the server now.
        if (!there) void copyUp(chat.id);
      }
      return [...byId.values()].sort((a, b) => Number(b.pinned ?? false) - Number(a.pinned ?? false) || b.updatedAt - a.updatedAt);
    },
    turnTo: async chat => {
      await flush();
      const local = browser ? await browser.turnTo(chat) : null;
      if (!browser) ownOpen = chat;
      return newer(chat, local);
    },
    fresh: () => {
      void flush();
      if (browser) browser.fresh();
      else ownOpen = crypto.randomUUID();
    },
    remove: async chat => {
      waiting.delete(chat);
      onServer.delete(chat);
      await Promise.all([browser?.remove(chat), server.remove(chat)]);
    },
    label: async (chat, change) => {
      await flush();
      await Promise.all([
        browser?.label(chat, change),
        onServer.has(chat) ? server.label(chat, { ...change, ...(change.title !== undefined ? { title: change.title.slice(0, 200) } : {}) }) : null,
      ]);
    },
    // Signing out: the browser's copy goes, so the next person to use this browser is not given them; the account's copy stays.
    forget: async () => {
      waiting.clear();
      if (timer) clearTimeout(timer);
      timer = null;
      await browser?.forget();
    },
  };

  /** Writes a chat the browser alone has to the server, as the browser has it. */
  async function copyUp(id: string): Promise<void> {
    const local = await browser?.read?.(id) ?? null;
    if (local) await writeOne(id, local);
  }
}
