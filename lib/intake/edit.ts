import type { Entry } from './conversation';

export type UserEntry = Extract<Entry, { kind: 'user' }>;
export type SentVia = NonNullable<UserEntry['via']> | 'agent';

const beganBuild = (entry: Entry): boolean =>
  entry.kind === 'user' && !entry.agent && entry.via !== 'ask' && entry.to !== 'planner';
const ofABuild = (entry: Entry): boolean =>
  entry.kind === 'question' ||
  entry.kind === 'result' ||
  entry.kind === 'model' ||
  (entry.kind === 'processes' && entry.from !== 'ask') ||
  (entry.kind === 'step' && entry.key.startsWith('make:'));

export function sentVia(entry: UserEntry, box: NonNullable<UserEntry['via']>): SentVia {
  return entry.agent ? 'agent' : (entry.via ?? box);
}

export function whyNotEditable(
  thread: readonly Entry[],
  entryId: number,
  working: boolean,
  planWaits = false,
): string | null {
  const at = thread.findIndex((entry) => entry.id === entryId);
  const entry = thread[at];
  if (entry?.kind !== 'user') return 'Only a message you sent can be edited.';
  if (working) return 'Wait until this is finished, or stop it.';
  if (entry.to === 'planner')
    return 'A correction of the plan is not edited. Type the next correction below.';
  if (
    !entry.agent &&
    !entry.via &&
    thread.findIndex((other) => other.kind === 'user') !== at
  ) {
    return 'This message is from an earlier version of the chat and cannot be edited. Send it as a new message.';
  }
  const after = thread.slice(at + 1);
  if (planWaits && !beganBuild(entry) && !after.some(beganBuild))
    return 'A plan is waiting to be checked. Create the project from it first, or start over.';
  const left = new Set(
    after.flatMap((later) =>
      later.kind === 'result'
        ? later.result.parts.map((part) => part.itemId)
        : later.kind === 'model'
          ? [later.itemId]
          : [],
    ),
  );
  if (
    after.some(
      (later) => later.kind === 'change' && !later.undone && !left.has(later.itemId),
    )
  )
    return 'A change was made after this message. Undo that change first.';
  let own = beganBuild(entry);
  for (const later of after) {
    if (beganBuild(later)) own = true;
    else if (!own && ofABuild(later))
      return 'The build went on after this message, so it cannot be edited. Ask it as a new message.';
  }
  return null;
}

export function leavesBehind(thread: readonly Entry[], entryId: number): boolean {
  const at = thread.findIndex((entry) => entry.id === entryId);
  return (
    at >= 0 &&
    thread
      .slice(at + 1)
      .some(
        (later) =>
          later.kind === 'result' ||
          later.kind === 'model' ||
          (later.kind === 'step' && later.key.startsWith('make:')),
      )
  );
}

export function before(thread: readonly Entry[], entryId: number): Entry[] {
  const at = thread.findIndex((entry) => entry.id === entryId);
  return at < 0 ? [...thread] : thread.slice(0, at);
}

export function dropsBuild(thread: readonly Entry[], entryId: number): boolean {
  const at = thread.findIndex((entry) => entry.id === entryId);
  return at >= 0 && thread.slice(at).some(beganBuild);
}
