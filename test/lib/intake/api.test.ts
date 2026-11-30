import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn<(bom: { name: string; projectId: string }) => Promise<{ id: string }>>();
const linkChat = vi.fn<(chatId: string, bomId: string) => Promise<{ linkedCalls: number }>>();
vi.mock("@/lib/api/bom", () => ({ bomApi: { create: (bom: { name: string; projectId: string }) => create(bom) } }));
vi.mock("@/lib/api/ai-usage", () => ({ aiUsageApi: { linkChat: (chatId: string, bomId: string) => linkChat(chatId, bomId) } }));
vi.mock("@/lib/api/cad-uploads", () => ({ cadUploadsApi: {} }));
vi.mock("@/lib/api/client", () => ({ apiClient: {} }));
vi.mock("@/lib/api/hooks/useBOMItems", () => ({ createBOMItem: vi.fn() }));
vi.mock("@/lib/api/projects", () => ({ projectsApi: {} }));

import { provideAiSubject } from "@/lib/ai/subject";
import { intakeApi } from "@/lib/intake/api";

beforeEach(() => {
  create.mockReset().mockResolvedValue({ id: "B1" });
  linkChat.mockReset().mockResolvedValue({ linkedCalls: 2 });
});
afterEach(() => { provideAiSubject(null); });

describe("the New page creating its BOM", () => {
  it("says the open chat made it, so what the chat spent on AI so far is the BOM's", async () => {
    provideAiSubject(() => ({ chatId: "chat-1", bomId: null }));
    expect(await intakeApi.createBom("P1", "Parts from drawings")).toEqual({ id: "B1" });
    expect(create).toHaveBeenCalledWith({ name: "Parts from drawings", projectId: "P1" });
    expect(linkChat).toHaveBeenCalledWith("chat-1", "B1");
  });

  it("says nothing when no chat is open", async () => {
    await intakeApi.createBom("P1", "Imported parts");
    expect(linkChat).not.toHaveBeenCalled();
  });

  it("creates the BOM all the same when that cannot be said", async () => {
    provideAiSubject(() => ({ chatId: "chat-1" }));
    linkChat.mockRejectedValue(new Error("offline"));
    await expect(intakeApi.createBom("P1", "Imported parts")).resolves.toEqual({ id: "B1" });
  });

  it("links nothing when the BOM itself could not be created", async () => {
    provideAiSubject(() => ({ chatId: "chat-1" }));
    create.mockRejectedValue(new Error("refused"));
    await expect(intakeApi.createBom("P1", "Imported parts")).rejects.toThrow("refused");
    expect(linkChat).not.toHaveBeenCalled();
  });
});
