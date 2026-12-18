import { intakeDraft, type IntakeDraft } from './draft';
import {
  before,
  dropsBuild,
  leavesBehind,
  sentVia,
  whyNotEditable,
  type SentVia,
  type UserEntry,
} from './edit';

export interface TakenBack {
  entry: UserEntry;
  via: SentVia;
  left: boolean;
  was: Pick<IntakeDraft, 'note' | 'files'>;
}

export function takeBack(
  entry: UserEntry,
  box: NonNullable<UserEntry['via']>,
): TakenBack | null {
  const now = intakeDraft.get();
  if (
    whyNotEditable(now.thread, entry.id, now.working, now.build?.review === 'ready') !==
    null
  )
    return null;
  intakeDraft.setNote(entry.text);
  intakeDraft.setFiles(entry.files);
  return {
    entry,
    via: sentVia(entry, box),
    left: leavesBehind(now.thread, entry.id),
    was: { note: now.note, files: now.files },
  };
}

const finished = new WeakSet<TakenBack>();

export function holdsIn(
  taken: TakenBack,
  now: Pick<IntakeDraft, 'thread' | 'working' | 'build'>,
): boolean {
  return (
    !finished.has(taken) &&
    !now.working &&
    now.thread.includes(taken.entry) &&
    whyNotEditable(now.thread, taken.entry.id, false, now.build?.review === 'ready') ===
      null
  );
}

export const holds = (taken: TakenBack): boolean => holdsIn(taken, intakeDraft.get());

export function putBack(taken: TakenBack): boolean {
  if (!holds(taken)) return false;
  finished.add(taken);
  intakeDraft.setNote(taken.was.note);
  intakeDraft.setFiles(taken.was.files);
  return true;
}

export function cutBack(taken: TakenBack): boolean {
  if (!holds(taken)) return false;
  finished.add(taken);
  if (dropsBuild(intakeDraft.get().thread, taken.entry.id)) intakeDraft.setBuild(null);
  intakeDraft.setThread((thread) => before(thread, taken.entry.id));
  return true;
}
