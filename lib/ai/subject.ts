export interface AiSubject {
  chatId?: string | null;
  bomId?: string | null;
}

export const AI_CHAT_HEADER = 'x-ai-chat-id';
export const AI_BOM_HEADER = 'x-ai-bom-id';

let subject: (() => AiSubject) | null = null;

export function provideAiSubject(read: (() => AiSubject) | null): void {
  subject = read;
}

export function aiSubject(): AiSubject {
  return subject?.() ?? {};
}

export function aiSubjectHeaders(): Record<string, string> {
  const { chatId, bomId } = aiSubject();
  return {
    ...(chatId ? { [AI_CHAT_HEADER]: chatId } : {}),
    ...(bomId ? { [AI_BOM_HEADER]: bomId } : {}),
  };
}
