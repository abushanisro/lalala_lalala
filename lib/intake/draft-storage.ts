// Where the New page's chats are kept across a reload: the browser's own database (IndexedDB), which holds files as they are. One
// record a chat, under the signed-in person's id, so whoever signs in next in the same browser is not given them. The chat a tab
// has open is named in the tab's session storage, so a reload finds it and another tab starts its own. A chat a month old is
// deleted, and so is the oldest beyond fifty. Nothing here leaves the browser.
import type { ChatLabel, ChatSummary, DraftStorage, SavedDraft } from "./draft";

const DATABASE = "emithran-intake";
const STORE = "drafts";
const OPEN_KEY = "intake.chat.open";
const KEEP_MS = 30 * 24 * 3_600_000;
const KEEP_CHATS = 50;
/** Changes come a keystroke at a time: they are written once they pause this long. */
const WAIT_MS = 150;

function opened(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
    request.onsuccess = () => { resolve(request.result); };
    request.onerror = () => { reject(request.error ?? new Error("The browser's database did not open.")); };
  });
}
const finished = (transaction: IDBTransaction): Promise<void> => new Promise((resolve, reject) => {
  transaction.oncomplete = () => { resolve(); };
  transaction.onerror = transaction.onabort = () => { reject(transaction.error ?? new Error("The chat was not written.")); };
});
const answered = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => { resolve(request.result); };
  request.onerror = () => { reject(request.error ?? new Error("The chat was not read.")); };
});
const nothingIn = (draft: Omit<SavedDraft, "savedAt">): boolean => draft.note === "" && draft.files.length === 0 && draft.thread.length === 0;

/** The storage of `owner` (the signed-in person's id) in this tab, or null where there is none to use (on the server, or a browser that refuses storage). */
export function browserDraftStorage(owner: string, now: () => number = Date.now): DraftStorage | null {
  let open: string;
  try {
    if (typeof indexedDB === "undefined") return null;
    open = sessionStorage.getItem(`${OPEN_KEY}:${owner}`) ?? crypto.randomUUID();
    sessionStorage.setItem(`${OPEN_KEY}:${owner}`, open);
  } catch {
    return null;
  }
  const keyOf = (chat: string): string => `${owner}:${chat}`;
  const mine = IDBKeyRange.bound(`${owner}:`, `${owner}:￿`);
  const turnTo = (chat: string): void => {
    open = chat;
    try { sessionStorage.setItem(`${OPEN_KEY}:${owner}`, chat); } catch { /* the tab then forgets which chat it had on a reload */ }
  };
  let waiting: Omit<SavedDraft, "savedAt"> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  /** Writes what is waiting, under the chat that was open when it was called: a change of chat straight after does not move it. */
  const write = async (): Promise<void> => {
    const draft = waiting, key = keyOf(open);
    waiting = null;
    if (timer) clearTimeout(timer);
    timer = null;
    if (!draft) return;
    try {
      const database = await opened();
      const transaction = database.transaction(STORE, "readwrite");
      if (nothingIn(draft)) transaction.objectStore(STORE).delete(key);
      else transaction.objectStore(STORE).put({ ...draft, savedAt: now() } satisfies SavedDraft, key);
      await finished(transaction);
      database.close();
    } catch { /* the chat is then kept for this visit only */ }
  };
  // What is still waiting is written as the page goes (a reload straight after a change).
  window.addEventListener("pagehide", () => { void write(); });

  const read = async (chat: string): Promise<SavedDraft | null> => {
    try {
      const database = await opened();
      const saved = await answered(database.transaction(STORE, "readonly").objectStore(STORE).get(keyOf(chat)) as IDBRequest<SavedDraft | undefined>);
      database.close();
      return saved ?? null;
    } catch {
      return null;
    }
  };

  return {
    get open() { return open; },
    load: () => read(open),
    read,
    save: draft => {
      waiting = draft;
      if (nothingIn(draft)) void write();              // a cleared chat is removed at once: it must not come back after a reload
      else timer ??= setTimeout(() => { void write(); }, WAIT_MS);
    },
    chats: async () => {
      try {
        const database = await opened();
        const transaction = database.transaction(STORE, "readwrite");
        const store = transaction.objectStore(STORE);
        const found: (ChatSummary & { key: string })[] = [];
        await new Promise<void>((resolve, reject) => {
          const walk = store.openCursor(mine);
          walk.onsuccess = () => {
            const cursor = walk.result;
            if (!cursor) { resolve(); return; }
            const saved = cursor.value as SavedDraft, key = cursor.key;
            if (now() - saved.savedAt > KEEP_MS) cursor.delete();
            else if (typeof key === "string" && saved.thread.length > 0) {
              found.push({
                key, id: key.slice(owner.length + 1), title: saved.title, updatedAt: saved.savedAt,
                ...(saved.named ? { named: true } : {}), ...(saved.pinned ? { pinned: true } : {}), ...(saved.made ? { made: saved.made } : {}),
              });
            }
            cursor.continue();
          };
          walk.onerror = () => { reject(walk.error ?? new Error("The chats were not read.")); };
        });
        // The oldest beyond the limit go, but never a pinned chat.
        found.sort((a, b) => Number(b.pinned ?? false) - Number(a.pinned ?? false) || b.updatedAt - a.updatedAt);
        for (const old of found.slice(KEEP_CHATS)) store.delete(old.key);
        await finished(transaction);
        database.close();
        return found.slice(0, KEEP_CHATS).map(({ key: _key, ...summary }) => summary);
      } catch {
        return [];
      }
    },
    turnTo: async chat => {
      await write();                                   // what the tab had is written under its own chat first
      turnTo(chat);
      return read(chat);
    },
    fresh: () => {
      void write();
      turnTo(crypto.randomUUID());
    },
    remove: async chat => {
      try {
        const database = await opened();
        const transaction = database.transaction(STORE, "readwrite");
        transaction.objectStore(STORE).delete(keyOf(chat));
        await finished(transaction);
        database.close();
      } catch { /* it stays until it is a month old */ }
    },
    label: async (chat, change: Partial<ChatLabel>) => {
      // The open chat's own text and conversation may be waiting to be written: they go first, so this does not write over them.
      if (chat === open) await write();
      try {
        const database = await opened();
        const transaction = database.transaction(STORE, "readwrite");
        const store = transaction.objectStore(STORE);
        const saved = await answered(store.get(keyOf(chat)) as IDBRequest<SavedDraft | undefined>);
        if (saved) store.put({ ...saved, ...change } satisfies SavedDraft, keyOf(chat));
        await finished(transaction);
        database.close();
      } catch { /* the list keeps the change for this visit only */ }
    },
    forget: async () => {
      waiting = null;
      try {
        const database = await opened();
        const transaction = database.transaction(STORE, "readwrite");
        transaction.objectStore(STORE).delete(mine);
        await finished(transaction);
        database.close();
      } catch { /* they stay until they are a month old */ }
    },
  };
}
