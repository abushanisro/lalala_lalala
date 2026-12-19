export interface AiSubject {
  chatId?: string | null;
  bomId?: string | null;
  runKind?: 'production' | 'test';
}

export const AI_CHAT_HEADER = 'x-ai-chat-id';
export const AI_BOM_HEADER = 'x-ai-bom-id';
export const AI_RUN_KIND_HEADER = 'x-ai-run-kind';

let subject: (() => AiSubject) | null = null;

export function provideAiSubject(read: (() => AiSubject) | null): void {
  subject = read;
}

export function aiSubject(): AiSubject {
  return subject?.() ?? {};
}

export function aiSubjectHeaders(): Record<string, string> {
  const { chatId, bomId, runKind } = aiSubject();
  return {
    ...(chatId ? { [AI_CHAT_HEADER]: chatId } : {}),
    ...(bomId ? { [AI_BOM_HEADER]: bomId } : {}),
    ...(runKind === 'test' ? { [AI_RUN_KIND_HEADER]: 'test' } : {}),
  };
}

export async function spendingOn<T>(
  read: () => AiSubject,
  work: () => Promise<T>,
): Promise<T> {
  const before = subject;
  subject = read;
  try {
    return await work();
  } finally {
    subject = before;
  }
}
