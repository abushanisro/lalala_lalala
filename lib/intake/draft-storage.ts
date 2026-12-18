import type { ChatLabel, ChatSummary, DraftStorage, SavedDraft } from './draft';

const DATABASE = 'emithran-intake';
const STORE = 'drafts';
const OPEN_KEY = 'intake.chat.open';
const KEEP_MS = 30 * 24 * 3_600_000;
const KEEP_CHATS = 50;
const WAIT_MS = 150;

function opened(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error("The browser's database did not open."));
    };
  });
}
const finished = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => {
      resolve();
    };
    transaction.onerror = transaction.onabort = () => {
      reject(transaction.error ?? new Error('The chat was not written.'));
    };
  });
const answered = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error('The chat was not read.'));
    };
  });
const nothingIn = (draft: Omit<SavedDraft, 'savedAt'>): boolean =>
  draft.note === '' && draft.files.length === 0 && draft.thread.length === 0;

export function browserDraftStorage(
  owner: string,
  now: () => number = Date.now,
): DraftStorage | null {
  let open: string;
  try {
    if (typeof indexedDB === 'undefined') return null;
    open = sessionStorage.getItem(`${OPEN_KEY}:${owner}`) ?? crypto.randomUUID();
    sessionStorage.setItem(`${OPEN_KEY}:${owner}`, open);
  } catch {
    return null;
  }
  const keyOf = (chat: string): string => `${owner}:${chat}`;
  const mine = IDBKeyRange.bound(`${owner}:`, `${owner}:￿`);
  const turnTo = (chat: string): void => {
    open = chat;
    try {
      sessionStorage.setItem(`${OPEN_KEY}:${owner}`, chat);
    } catch {
      /* the tab then forgets which chat it had on a reload */
    }
  };
  let waiting: Omit<SavedDraft, 'savedAt'> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const write = async (): Promise<void> => {
    const draft = waiting,
      key = keyOf(open);
    waiting = null;
    if (timer) clearTimeout(timer);
    timer = null;
    if (!draft) return;
    try {
      const database = await opened();
      const transaction = database.transaction(STORE, 'readwrite');
      if (nothingIn(draft)) transaction.objectStore(STORE).delete(key);
      else
        transaction
          .objectStore(STORE)
          .put({ ...draft, savedAt: now() } satisfies SavedDraft, key);
      await finished(transaction);
      database.close();
    } catch {
      /* the chat is then kept for this visit only */
    }
  };
  window.addEventListener('pagehide', () => {
    void write();
  });

  const read = async (chat: string): Promise<SavedDraft | null> => {
    try {
      const database = await opened();
      const saved = await answered(
        database
          .transaction(STORE, 'readonly')
          .objectStore(STORE)
          .get(keyOf(chat)) as IDBRequest<SavedDraft | undefined>,
      );
      database.close();
      return saved ?? null;
    } catch {
      return null;
    }
  };

  return {
    get open() {
      return open;
    },
    load: () => read(open),
    read,
    save: (draft) => {
      waiting = draft;
      if (nothingIn(draft)) void write();
      else
        timer ??= setTimeout(() => {
          void write();
        }, WAIT_MS);
    },
    chats: async () => {
      try {
        const database = await opened();
        const transaction = database.transaction(STORE, 'readwrite');
        const store = transaction.objectStore(STORE);
        const found: (ChatSummary & { key: string })[] = [];
        await new Promise<void>((resolve, reject) => {
          const walk = store.openCursor(mine);
          walk.onsuccess = () => {
            const cursor = walk.result;
            if (!cursor) {
              resolve();
              return;
            }
            const saved = cursor.value as SavedDraft,
              key = cursor.key;
            if (now() - saved.savedAt > KEEP_MS) cursor.delete();
            else if (typeof key === 'string' && saved.thread.length > 0) {
              found.push({
                key,
                id: key.slice(owner.length + 1),
                title: saved.title,
                updatedAt: saved.savedAt,
                ...(saved.named ? { named: true } : {}),
                ...(saved.pinned ? { pinned: true } : {}),
                ...(saved.made ? { made: saved.made } : {}),
              });
            }
            cursor.continue();
          };
          walk.onerror = () => {
            reject(walk.error ?? new Error('The chats were not read.'));
          };
        });
        found.sort(
          (a, b) =>
            Number(b.pinned ?? false) - Number(a.pinned ?? false) ||
            b.updatedAt - a.updatedAt,
        );
        for (const old of found.slice(KEEP_CHATS)) store.delete(old.key);
        await finished(transaction);
        database.close();
        return found.slice(0, KEEP_CHATS).map(({ key: _key, ...summary }) => summary);
      } catch {
        return [];
      }
    },
    turnTo: async (chat) => {
      await write();
      turnTo(chat);
      return read(chat);
    },
    fresh: () => {
      void write();
      turnTo(crypto.randomUUID());
    },
    remove: async (chat) => {
      try {
        const database = await opened();
        const transaction = database.transaction(STORE, 'readwrite');
        transaction.objectStore(STORE).delete(keyOf(chat));
        await finished(transaction);
        database.close();
      } catch {
        /* it stays until it is a month old */
      }
    },
    label: async (chat, change: Partial<ChatLabel>) => {
      if (chat === open) await write();
      try {
        const database = await opened();
        const transaction = database.transaction(STORE, 'readwrite');
        const store = transaction.objectStore(STORE);
        const saved = await answered(
          store.get(keyOf(chat)) as IDBRequest<SavedDraft | undefined>,
        );
        if (saved) store.put({ ...saved, ...change } satisfies SavedDraft, keyOf(chat));
        await finished(transaction);
        database.close();
      } catch {
        /* the list keeps the change for this visit only */
      }
    },
    forget: async () => {
      waiting = null;
      try {
        const database = await opened();
        const transaction = database.transaction(STORE, 'readwrite');
        transaction.objectStore(STORE).delete(mine);
        await finished(transaction);
        database.close();
      } catch {
        /* they stay until they are a month old */
      }
    },
  };
}
