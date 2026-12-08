import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, apiClient } from "@/lib/api/client";
import { intakeChatsApi, NOT_KEPT } from "@/lib/api/intake-chats";

afterEach(() => { vi.restoreAllMocks(); });

// BUG-08: a 404 ("the server does not keep this chat") is told apart from a failure, so only the former is remembered.
describe("intakeChatsApi.get", () => {
  it("answers NOT_KEPT for a chat the server does not keep (404)", async () => {
    vi.spyOn(apiClient, "get").mockRejectedValue(new ApiError("Not found", 404, "NOT_FOUND"));
    expect(await intakeChatsApi.get("c1")).toBe(NOT_KEPT);
  });

  it("answers null for any other failure", async () => {
    vi.spyOn(apiClient, "get").mockRejectedValue(new ApiError("Down", 503, "SERVICE_UNAVAILABLE"));
    expect(await intakeChatsApi.get("c1")).toBeNull();
    vi.spyOn(apiClient, "get").mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await intakeChatsApi.get("c1")).toBeNull();
  });

  it("gives the chat when the server has it", async () => {
    const chat = { id: "c1", title: "Bracket", named: false, pinned: false, made: null, updatedAt: "2026-12-01T00:00:00.000Z", chat: {} };
    vi.spyOn(apiClient, "get").mockResolvedValue(chat);
    expect(await intakeChatsApi.get("c1")).toEqual(chat);
  });
});
