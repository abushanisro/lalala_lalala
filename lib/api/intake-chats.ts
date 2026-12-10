import { ApiError, apiClient } from "./client";

/** A chat of the New page as the server keeps it (backend modules/intake-chats): how it is listed. */
export interface ServerChatSummary { id: string; title: string; named: boolean; pinned: boolean; made: string | null; updatedAt: string }
/** A chat with its conversation: text only, its files by name, type and size. */
export interface ServerChat extends ServerChatSummary { chat: Record<string, unknown> }
export interface ServerChatLabel { title?: string; named?: boolean; pinned?: boolean; made?: string }

/** The server's answer for a chat it does not keep (404), told apart from one it could not give just now (null). */
export const NOT_KEPT = "not-kept";

/** Every call is silent: a chat the server did not keep is still kept by the browser, so a failure here is not the person's to see (null). */
export const intakeChatsApi = {
  list: () => apiClient.get<ServerChatSummary[]>("/intake-chats", { silent: true }),
  get: async (id: string): Promise<ServerChat | null | typeof NOT_KEPT> => {
    try {
      return await apiClient.get<ServerChat>(`/intake-chats/${id}`);
    } catch (error) {
      return error instanceof ApiError && error.statusCode === 404 ? NOT_KEPT : null;
    }
  },
  keep: (id: string, chat: ServerChatLabel & { title: string; chat: Record<string, unknown> }) =>
    apiClient.put<ServerChatSummary>(`/intake-chats/${id}`, chat, { silent: true, retry: false }),
  label: (id: string, change: ServerChatLabel) => apiClient.patch<ServerChatSummary>(`/intake-chats/${id}`, change, { silent: true, retry: false }),
  remove: (id: string) => apiClient.delete<unknown>(`/intake-chats/${id}`, { silent: true, retry: false }),
};
