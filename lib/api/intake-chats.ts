import { ApiError, apiClient } from './client';

export interface ServerChatSummary {
  id: string;
  title: string;
  named: boolean;
  pinned: boolean;
  made: string | null;
  updatedAt: string;
}
export interface ServerChat extends ServerChatSummary {
  chat: Record<string, unknown>;
}
export interface ServerChatLabel {
  title?: string;
  named?: boolean;
  pinned?: boolean;
  made?: string;
}

export const NOT_KEPT = 'not-kept';

export const intakeChatsApi = {
  list: () => apiClient.get<ServerChatSummary[]>('/intake-chats', { silent: true }),
  get: async (id: string): Promise<ServerChat | null | typeof NOT_KEPT> => {
    try {
      return await apiClient.get<ServerChat>(`/intake-chats/${id}`);
    } catch (error) {
      return error instanceof ApiError && error.statusCode === 404 ? NOT_KEPT : null;
    }
  },
  keep: (
    id: string,
    chat: ServerChatLabel & { title: string; chat: Record<string, unknown> },
  ) =>
    apiClient.put<ServerChatSummary>(`/intake-chats/${id}`, chat, {
      silent: true,
      retry: false,
    }),
  label: (id: string, change: ServerChatLabel) =>
    apiClient.patch<ServerChatSummary>(`/intake-chats/${id}`, change, {
      silent: true,
      retry: false,
    }),
  remove: (id: string) =>
    apiClient.delete<unknown>(`/intake-chats/${id}`, { silent: true, retry: false }),
};
