import type {
  ShownFeatures,
  StudioAbout,
  StudioErrorCode,
  StudioEvent,
  StudioMessage,
  TurnCostChange,
} from '@/lib/api/cost-studio-turns';
import type { Entry } from '@/lib/intake/conversation';
import { intakeDraft, newEntryId as newId } from '@/lib/intake/draft';

import { aboutOf, aboutWords } from './features';
import { displayOf, money } from './mini-mi';
import { inChat, viewWords } from './view';

import type { WorkspacePart } from './workspace';

export interface AgentDeps {
  turn(
    body: { bomItemId: string; messages: StudioMessage[]; about?: StudioAbout },
    onEvent: (event: StudioEvent) => void,
    signal: AbortSignal,
  ): Promise<void>;
  restore(checkpointId: string, force?: boolean): Promise<TurnCostChange>;
  changed(itemId: string): void;
  show(itemId: string, shown: ShownFeatures): void;
  view(itemId: string, entryId: number): void;
}

export const MAX_MESSAGES = 12;
export const MAX_MESSAGE_CHARS = 4000;

const WHY: Record<StudioErrorCode, string> = {
  rate_limited: 'The AI is busy just now. Try again in a moment.',
  budget_exhausted: 'The AI allowance for today is used up.',
  upstream_unavailable: 'The AI could not be reached. Try again in a moment.',
  refused: 'The AI declined to answer that.',
  tool_limit:
    'That took more steps than one message may. What was done so far is kept: say what to do next.',
  cut_short:
    'The answer ran out of room, so what is written above is not whole. What was changed so far is kept: ask for the rest, or ask a narrower question.',
  internal: 'Something went wrong while answering. Nothing more was changed.',
};

const push = (entry: Entry): void => {
  intakeDraft.setThread((thread) => [...thread, entry]);
};
const messageOf = (error: unknown): string =>
  error instanceof Error && error.message
    ? error.message
    : 'The chat could not be reached.';

export function historyOf(thread: readonly Entry[]): StudioMessage[] {
  const said = thread.flatMap((entry): StudioMessage[] => {
    if (entry.kind === 'user')
      return entry.text.trim() ? [{ role: 'user', content: entry.text.trim() }] : [];
    if (entry.kind === 'agent' || entry.kind === 'say')
      return entry.text.trim() ? [{ role: 'assistant', content: entry.text.trim() }] : [];
    if (entry.kind === 'ask') return [{ role: 'assistant', content: entry.text }];
    if (entry.kind === 'change')
      return [
        {
          role: 'assistant',
          content: `(A change was made: ${entry.summary}${entry.undone ? '. It was undone since.' : '.'})`,
        },
      ];
    if (entry.kind === 'view') return [{ role: 'assistant', content: viewWords(entry) }];
    return [];
  });
  return said
    .slice(-MAX_MESSAGES)
    .map((m) => ({ ...m, content: m.content.slice(0, MAX_MESSAGE_CHARS) }));
}

export const RETRY_HINT =
  '(This is a retry: the last attempt at this was interrupted or failed, and a change in it may already have been applied. First read the part as it is now with get_applied_cost. Do only what is not done yet, and never apply a change a second time.)';

export function retryOf(thread: readonly Entry[]): string | null {
  const last = thread.at(-1);
  if (last?.kind !== 'say') return null;
  const sent = thread.filter((e) => e.kind === 'user').at(-1);
  return sent?.kind === 'user' && sent.agent === true && sent.text.trim() !== ''
    ? sent.text.replace(/^Try again: /, '')
    : null;
}

let running: AbortController | null = null;

export const agentBusy = (): boolean => running !== null;

export function stopAgent(): boolean {
  if (!running) return false;
  running.abort();
  return true;
}

export async function sendToAgent(
  text: string,
  part: Pick<WorkspacePart, 'itemId'>,
  deps: AgentDeps,
  selected: ShownFeatures | null = null,
  retry = false,
): Promise<void> {
  const said = text.trim();
  if (said === '' || running || intakeDraft.get().working) return;
  const run = newId();
  intakeDraft.setThread((thread) =>
    thread.map((e) => (e.kind === 'ask' && !e.answered ? { ...e, answered: true } : e)),
  );
  const about = aboutOf(selected);
  push({
    kind: 'user',
    id: run,
    text: retry ? `Try again: ${said}` : said,
    files: [],
    agent: true,
    ...(about ? { about: aboutWords(selected) } : {}),
  });
  intakeDraft.setNote('');
  intakeDraft.setWorking(true);
  const stop = new AbortController();
  running = stop;
  let words: number | null = null;
  const onEvent = (event: StudioEvent): void => {
    if (event.type === 'text') {
      if (words === null) {
        const id = newId();
        words = id;
        push({ kind: 'agent', id, text: event.delta, streaming: true });
        return;
      }
      const at = words;
      intakeDraft.setThread((thread) =>
        thread.map((e) =>
          e.kind === 'agent' && e.id === at ? { ...e, text: e.text + event.delta } : e,
        ),
      );
    } else if (event.type === 'step') {
      const key = `agent:${run}:${event.id}`,
        detail = event.detail ?? '',
        { title, state } = event;
      intakeDraft.setThread((thread) =>
        thread.some((e) => e.kind === 'step' && e.key === key)
          ? thread.map((e) =>
              e.kind === 'step' && e.key === key ? { ...e, title, state, detail } : e,
            )
          : [...thread, { kind: 'step', id: newId(), key, title, state, detail }],
      );
      words = null;
    } else if (event.type === 'change') {
      const { type: _type, bomItemId, ...change } = event;
      push({ kind: 'change', id: newId(), itemId: bomItemId, ...change });
      deps.changed(bomItemId);
      words = null;
    } else if (event.type === 'question') {
      push({ kind: 'ask', id: newId(), text: event.text, options: event.options });
    } else if (event.type === 'view') {
      const { type: _type, bomItemId, ...view } = event,
        id = newId();
      push({ kind: 'view', id, itemId: bomItemId, ...view });
      if (!inChat(view)) deps.view(bomItemId, id);
      words = null;
    } else if (event.type === 'display') {
      deps.changed(event.bomItemId);
    } else if (event.type === 'show') {
      deps.show(part.itemId, {
        label: event.label,
        faces: event.faces,
        occurrence: event.occurrence,
        ids: event.ids,
      });
    } else if (event.type === 'error') {
      push({ kind: 'say', id: newId(), text: WHY[event.code] });
    }
  };
  try {
    const messages = historyOf(intakeDraft.get().thread);
    const last = messages.at(-1);
    if (retry && last?.role === 'user')
      messages[messages.length - 1] = {
        ...last,
        content: `${last.content}\n\n${RETRY_HINT}`.slice(
          0,
          MAX_MESSAGE_CHARS + RETRY_HINT.length + 2,
        ),
      };
    await deps.turn(
      { bomItemId: part.itemId, messages, ...(about ? { about } : {}) },
      onEvent,
      stop.signal,
    );
  } catch (error) {
    if (!stop.signal.aborted) push({ kind: 'say', id: newId(), text: messageOf(error) });
  } finally {
    const stopped = stop.signal.aborted;
    running = null;
    intakeDraft.setThread((thread) =>
      thread.map((e) =>
        e.kind === 'agent' && e.streaming
          ? { ...e, streaming: false }
          : e.kind === 'step' &&
              e.key.startsWith(`agent:${run}:`) &&
              e.state === 'running'
            ? { ...e, state: 'failed', detail: 'Stopped' }
            : e,
      ),
    );
    if (stopped) {
      push({
        kind: 'say',
        id: newId(),
        text: 'Stopped. If a change was being made, it may have been applied: the preview shows the part as it is now.',
      });
      deps.changed(part.itemId);
    }
    intakeDraft.setWorking(false);
  }
}

export async function undoChange(
  entryId: number,
  deps: AgentDeps,
  force = false,
): Promise<{ why: string; canForce: boolean } | null> {
  const entry = intakeDraft
    .get()
    .thread.find((e) => e.kind === 'change' && e.id === entryId);
  if (entry?.kind !== 'change' || entry.undone || intakeDraft.get().working) return null;
  intakeDraft.setWorking(true);
  try {
    const undone = await deps.restore(entry.checkpointId, force);
    intakeDraft.setThread((thread) =>
      thread.map((e) =>
        e.kind === 'change' && e.itemId === entry.itemId && e.id >= entry.id
          ? { ...e, undone: true }
          : e,
      ),
    );
    push({
      kind: 'say',
      id: newId(),
      text: `Undone: "${entry.summary}". The cost per part is ${money(undone.after.total, displayOf(undone.display?.after))} again.${undone.warnings.length > 0 ? ` ${undone.warnings.join(' ')}` : ''}`,
    });
    deps.changed(entry.itemId);
    return null;
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return { why: messageOf(error), canForce: code === 'checkpoint_superseded' };
  } finally {
    intakeDraft.setWorking(false);
  }
}
