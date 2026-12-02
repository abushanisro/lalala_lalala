// What an AI call is spent on, said by the page that makes it, so a project and a BOM can be shown what they have cost in AI.
//
// The New page spends AI before its project exists: a drawing is read and questions are asked in a chat, and only then are the
// project and the BOM created. So each of its AI calls names the chat it was sent in, and the BOM once the chat has made one; the
// server keeps a chat's calls under the chat until then. A call about a part (Copilot, the chat beside a part) needs none of this:
// it names the part in its own request.

/** The chat of the New page a call is sent in, and the BOM that chat has made. */
export interface AiSubject { chatId?: string | null; bomId?: string | null }

/** The headers the ids travel in. The app's own proxy passes them on to the API (lib/server/bff/forward.ts). */
export const AI_CHAT_HEADER = "x-ai-chat-id";
export const AI_BOM_HEADER = "x-ai-bom-id";

let subject: (() => AiSubject) | null = null;

/** The New page's chat store says how to read what is open now (lib/intake/draft.ts). It is asked at each call, never kept. */
export function provideAiSubject(read: (() => AiSubject) | null): void {
  subject = read;
}

/** What an AI call made now is spent on: nothing, away from a chat. */
export function aiSubject(): AiSubject {
  return subject?.() ?? {};
}

/** The headers for an AI call made now. */
export function aiSubjectHeaders(): Record<string, string> {
  const { chatId, bomId } = aiSubject();
  return { ...(chatId ? { [AI_CHAT_HEADER]: chatId } : {}), ...(bomId ? { [AI_BOM_HEADER]: bomId } : {}) };
}
