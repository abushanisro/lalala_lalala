import { provideAiSubject } from '@/lib/ai/subject';
import type { IntakeBrief, ProcessFamily } from '@/lib/api/drawing-readings';
import type { AssemblyContext, PlanSource, PlanWork } from '@/lib/api/intake-plans';

import { NEED_KINDS, type Entry } from './conversation';
import { hasOwnCad, type IntakePlan } from './plan';
import { bomPath, partPath, type Made } from './run';

export interface BuildState {
  plan: IntakePlan;
  files: File[];
  reads: Record<string, { family: ProcessFamily; reason: string } | null>;
  closed: string[];
  stated?: IntakeBrief;
  review?: 'asking' | 'ready';
  planner?: { searchesUsed: number; sources: PlanSource[]; work?: PlanWork };
  cad?: { uploadId: string; context: AssemblyContext };
  made?: Made;
  reviewed?: true;
}

export interface IntakeDraft {
  note: string;
  files: File[];
  thread: Entry[];
  build: BuildState | null;
  working: boolean;
  stopping: boolean;
}

export interface ChatLabel {
  title: string;
  named?: boolean;
  pinned?: boolean;
  made?: string;
}
export interface SavedDraft extends ChatLabel {
  note: string;
  files: File[];
  thread: Entry[];
  build: BuildState | null;
  working: boolean;
  savedAt: number;
}
export interface ChatSummary extends ChatLabel {
  id: string;
  updatedAt: number;
}
export interface DraftStorage {
  readonly open: string;
  load(): Promise<SavedDraft | null>;
  save(draft: Omit<SavedDraft, 'savedAt'>): void;
  chats(): Promise<ChatSummary[]>;
  read?(chat: string): Promise<SavedDraft | null>;
  turnTo(chat: string): Promise<SavedDraft | null>;
  fresh(): void;
  remove(chat: string): Promise<void>;
  label(chat: string, change: Partial<ChatLabel>): Promise<void>;
  forget(): Promise<void>;
}

export function chatTitle(thread: readonly Entry[]): string {
  const sent = thread.find((e) => e.kind === 'user');
  const line = sent?.kind === 'user' ? (sent.text.trim().split('\n')[0] ?? '') : '';
  if (line !== '') return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
  return (sent?.kind === 'user' ? sent.files[0]?.name : undefined) ?? 'New chat';
}

function madeBy(thread: readonly Entry[]): string | undefined {
  const result = thread.filter((e) => e.kind === 'result').at(-1);
  return result?.kind === 'result'
    ? (partPath(result.result) ?? bomPath(result.result))
    : undefined;
}

const ordered = (list: ChatSummary[]): ChatSummary[] =>
  [...list].sort(
    (a, b) =>
      Number(b.pinned ?? false) - Number(a.pinned ?? false) || b.updatedAt - a.updatedAt,
  );

const INTERRUPTED = 'Interrupted: the page was reloaded';
export const NO_MODEL_FROM_PICTURE =
  'This chat was kept from an earlier version, which made a 3D model from a picture or a drawing. That is no longer done: a part is shown and costed from its own CAD file only. What was made stays as it is. To cost the part, send its CAD file (STEP or Parasolid) in a new message.';

function ofAnEarlierVersion(build: BuildState | null, thread: readonly Entry[]): boolean {
  if (!build) return false;
  if (
    thread.some(
      (e) =>
        e.kind === 'question' &&
        e.answer === null &&
        !NEED_KINDS.includes(e.question.need.kind),
    )
  )
    return true;
  if (
    Object.keys(
      (build.made as { items?: Record<string, string> } | undefined)?.items ?? {},
    ).length > 0
  )
    return true;
  return (
    build.planner !== undefined &&
    build.cad === undefined &&
    !build.plan.parts.some(hasOwnCad)
  );
}

export function settled(saved: Omit<SavedDraft, 'savedAt'>): IntakeDraft {
  if (ofAnEarlierVersion(saved.build, saved.thread)) {
    const closed: Entry[] = saved.thread.map((e) =>
      e.kind === 'question' && e.answer === null
        ? { ...e, answer: { action: 'skip' as const } }
        : e,
    );
    const back = settled({ ...saved, thread: closed, build: null, working: false });
    return {
      ...back,
      thread: [
        ...back.thread,
        { kind: 'say', id: Date.now(), text: NO_MODEL_FROM_PICTURE },
      ],
    };
  }
  const thread: Entry[] = saved.thread.map((e) =>
    e.kind === 'step' && e.state === 'running'
      ? { ...e, state: 'failed', detail: INTERRUPTED }
      : e.kind === 'result'
        ? { ...e, restored: true }
        : e.kind === 'agent' && e.streaming
          ? { ...e, streaming: false }
          : e,
  );
  const asked = thread.some(
    (e) =>
      (e.kind === 'question' && e.answer === null) ||
      (e.kind === 'processes' && e.from !== 'ask' && !e.approved),
  );
  const settledDraft = { thread, working: false, stopping: false };
  if (!saved.working)
    return {
      ...settledDraft,
      note: saved.note,
      files: saved.files,
      build: asked || saved.build?.review === 'ready' ? saved.build : null,
    };

  const sent = saved.thread.filter((e) => e.kind === 'user').at(-1);
  const since = sent ? saved.thread.slice(saved.thread.indexOf(sent)) : saved.thread;
  if (sent?.agent) {
    const say =
      'The page was reloaded while this was being answered, so it stopped. If a change was being made, it may have been applied: the preview shows the part as it is now.';
    return {
      ...settledDraft,
      thread: [...thread, { kind: 'say', id: Date.now(), text: say }],
      note: saved.note,
      files: saved.files,
      build: asked || saved.build?.review === 'ready' ? saved.build : null,
    };
  }
  const creating = since.some((e) => e.kind === 'step' && e.key.startsWith('make:'));
  if (creating) {
    const kept = since.some((e) => e.kind === 'result');
    const say = kept
      ? 'The page was reloaded while the parts were being costed, so it stopped here. Every part is in its BOM above: the ones not costed say so, and Cost again costs them.'
      : 'The page was reloaded while this was being created, so it stopped here. What was already made is in Projects: look there before sending it again.';
    return {
      ...settledDraft,
      thread: [...thread, { kind: 'say', id: Date.now(), text: say }],
      note: saved.note,
      files: saved.files,
      build: null,
    };
  }
  const back =
    saved.note === '' && saved.files.length === 0 && sent
      ? { note: sent.text, files: sent.files }
      : { note: saved.note, files: saved.files };
  const say = `The page was reloaded while this was being worked on, so it stopped. Nothing was created.${back.files.length > 0 || back.note !== '' ? ' What you sent is back in the box below: send it again.' : ''}`;
  return {
    ...settledDraft,
    thread: [...thread, { kind: 'say', id: Date.now(), text: say }],
    ...back,
    build: null,
  };
}

const NOTE_KEY = 'intake.draft.note';
const EMPTY: IntakeDraft = {
  note: '',
  files: [],
  thread: [],
  build: null,
  working: false,
  stopping: false,
};

const savedNote = (): string => {
  try {
    return sessionStorage.getItem(NOTE_KEY) ?? '';
  } catch {
    return '';
  }
};
const saveNote = (note: string): void => {
  try {
    if (note === '') sessionStorage.removeItem(NOTE_KEY);
    else sessionStorage.setItem(NOTE_KEY, note);
  } catch {
    /* the text is then kept for this visit only */
  }
};

let draft: IntakeDraft | null = null;
const listeners = new Set<() => void>();
let storage: DraftStorage | null = null;
let restoring: Promise<void> | null = null;
let chats: ChatSummary[] = [];
const chatListeners = new Set<() => void>();
function setChats(next: ChatSummary[]): void {
  chats = next;
  for (const listener of chatListeners) listener();
}
type Change<T> = T | ((current: T) => T);
const applied = <T>(change: Change<T>, current: T): T =>
  typeof change === 'function' ? (change as (current: T) => T)(current) : change;

function update(change: (current: IntakeDraft) => IntakeDraft): void {
  const before = intakeDraft.get();
  draft = change(before);
  if (draft.note !== before.note) saveNote(draft.note);
  const { note, files, thread, build, working } = draft;
  if (storage) {
    const open = storage.open,
      listed = chats.find((c) => c.id === open);
    const inTheBox = note !== '' || files.length > 0;
    const made = madeBy(thread);
    const title =
      listed && (listed.named || (thread.length === 0 && inTheBox))
        ? listed.title
        : chatTitle(thread);
    const label: ChatLabel = {
      title,
      ...(listed?.named ? { named: true } : {}),
      ...(listed?.pinned ? { pinned: true } : {}),
      ...(made ? { made } : {}),
    };
    storage.save({ ...label, note, files, thread, build, working });
    if (thread.length === 0) {
      if (listed && !inTheBox) setChats(chats.filter((c) => c.id !== open));
    } else if (thread !== before.thread || !listed)
      setChats(
        ordered([
          { ...label, id: open, updatedAt: Date.now() },
          ...chats.filter((c) => c.id !== open),
        ]),
      );
  }
  for (const listener of listeners) listener();
}

provideAiSubject(() => ({
  chatId: storage?.open ?? null,
  bomId: draft?.build?.made?.bomId ?? null,
}));

let lastEntryId = 0;
export const newEntryId = (): number =>
  (lastEntryId = Math.max(lastEntryId + 1, Date.now()));

export const intakeDraft = {
  empty: EMPTY,
  get: (): IntakeDraft => (draft ??= { ...EMPTY, note: savedNote() }),
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  keepIn: (kept: DraftStorage): Promise<void> =>
    (restoring ??= Promise.all([
      kept.load().catch(() => null),
      kept.chats().catch((): ChatSummary[] => []),
    ]).then(([saved, listed]) => {
      storage = kept;
      setChats(ordered(listed));
      const now = intakeDraft.get();
      if (!saved || now.files.length > 0 || now.thread.length > 0) return;
      const back = settled(saved);
      update(() => ({ ...back, note: now.note !== '' ? now.note : back.note }));
    })),
  setNote: (note: string): void => {
    update((d) => ({ ...d, note }));
  },
  setFiles: (files: Change<File[]>): void => {
    update((d) => ({ ...d, files: applied(files, d.files) }));
  },
  setThread: (thread: Change<Entry[]>): void => {
    update((d) => ({ ...d, thread: applied(thread, d.thread) }));
  },
  setBuild: (build: BuildState | null): void => {
    update((d) => ({ ...d, build }));
  },
  setWorking: (working: boolean): void => {
    update((d) => ({ ...d, working }));
  },
  setStopping: (stopping: boolean): void => {
    update((d) => ({ ...d, stopping }));
  },
  clearInputs: (): void => {
    update((d) => ({ ...d, note: '', files: [] }));
  },
  clear: (): void => {
    update(() => EMPTY);
  },
};

export const intakeChats = {
  none: [] as ChatSummary[],
  get: (): ChatSummary[] => chats,
  subscribe: (listener: () => void): (() => void) => {
    chatListeners.add(listener);
    return () => {
      chatListeners.delete(listener);
    };
  },
  openId: (): string | null => storage?.open ?? null,
  startNew: (): boolean => {
    if (intakeDraft.get().working) return false;
    storage?.fresh();
    update(() => EMPTY);
    return true;
  },
  open: async (chat: string): Promise<boolean> => {
    const kept = storage;
    if (!kept || intakeDraft.get().working) return false;
    if (kept.open === chat) return true;
    const saved = await kept.turnTo(chat);
    update(() => (saved ? settled(saved) : EMPTY));
    return true;
  },
  remove: async (chat: string): Promise<void> => {
    const kept = storage;
    if (!kept) return;
    if (kept.open === chat) {
      if (!intakeChats.startNew()) return;
    }
    await kept.remove(chat);
    setChats(chats.filter((c) => c.id !== chat));
  },
  rename: async (chat: string, title: string): Promise<void> => {
    const name = title.trim().slice(0, 80);
    if (name === '' || !chats.some((c) => c.id === chat)) return;
    setChats(chats.map((c) => (c.id === chat ? { ...c, title: name, named: true } : c)));
    await storage?.label(chat, { title: name, named: true });
  },
  pin: async (chat: string, pinned: boolean): Promise<void> => {
    if (!chats.some((c) => c.id === chat)) return;
    setChats(ordered(chats.map((c) => (c.id === chat ? { ...c, pinned } : c))));
    await storage?.label(chat, { pinned });
  },
  forget: async (): Promise<void> => {
    const kept = storage;
    storage = null;
    restoring = null;
    update(() => EMPTY);
    setChats([]);
    await kept?.forget();
  },
};
