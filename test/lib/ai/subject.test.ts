import { afterEach, describe, expect, it } from 'vitest';

import {
  AI_BOM_HEADER,
  AI_CHAT_HEADER,
  AI_RUN_KIND_HEADER,
  aiSubject,
  aiSubjectHeaders,
  provideAiSubject,
} from '@/lib/ai/subject';

const CHAT = 'c0000000-0000-4000-8000-0000000000c1',
  BOM = 'a0000000-0000-4000-8000-0000000000a2';

afterEach(() => {
  provideAiSubject(null);
});

describe('what an AI call is spent on', () => {
  it('is nothing away from a chat: no header is sent', () => {
    expect(aiSubject()).toEqual({});
    expect(aiSubjectHeaders()).toEqual({});
  });

  it('is the open chat while it has made nothing, and the chat with its BOM once it has', () => {
    let made: string | null = null;
    provideAiSubject(() => ({ chatId: CHAT, bomId: made }));
    expect(aiSubjectHeaders()).toEqual({ [AI_CHAT_HEADER]: CHAT });
    made = BOM;
    expect(aiSubjectHeaders()).toEqual({ [AI_CHAT_HEADER]: CHAT, [AI_BOM_HEADER]: BOM });
  });

  it('sends no header for an id that is not there', () => {
    provideAiSubject(() => ({ chatId: null, bomId: '' }));
    expect(aiSubjectHeaders()).toEqual({});
  });

  it('marks a test run, and says nothing for production', () => {
    provideAiSubject(() => ({ bomId: BOM, runKind: 'test' }));
    expect(aiSubjectHeaders()).toEqual({ [AI_BOM_HEADER]: BOM, [AI_RUN_KIND_HEADER]: 'test' });
    provideAiSubject(() => ({ bomId: BOM, runKind: 'production' }));
    expect(aiSubjectHeaders()).toEqual({ [AI_BOM_HEADER]: BOM });
  });

  it("uses the header names the app's proxy passes on", () => {
    expect([AI_CHAT_HEADER, AI_BOM_HEADER, AI_RUN_KIND_HEADER]).toEqual([
      'x-ai-chat-id',
      'x-ai-bom-id',
      'x-ai-run-kind',
    ]);
  });
});
