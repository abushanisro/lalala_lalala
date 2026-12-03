import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { onAiUsage } from "@/lib/ai/usage-events";
import { aiUsageApi } from "@/lib/api/ai-usage";

import { useAuthEnabled } from "./useAuthEnabled";

const KEY = ["ai-usage"] as const;
const ACCOUNT_KEY = ["ai-account"] as const;
const PROJECT_KEY = ["ai-usage-project"] as const;
const CALLS_KEY = ["ai-usage-calls"] as const;
/** How many of the person's latest calls the usage display reads. */
const CALLS_SHOWN = 8;
/** Anthropic's reports change a few times an hour at most, and the server keeps one reading for five minutes. */
const ACCOUNT_POLL_MS = 5 * 60_000;
/** Other members spend AI too, and so do other tabs: the figures are read again this often while the page is in view. */
const POLL_MS = 15_000;

/**
 * The organization's AI tokens, kept current: read again the moment anything in this window spends AI (notifyAiUsage), when the
 * window comes back into view, and on a timer for what other members and tabs spend.
 */
export function useAiUsage() {
  const queryClient = useQueryClient();
  useEffect(() => onAiUsage(() => { void queryClient.invalidateQueries({ queryKey: KEY }); }), [queryClient]);
  return useQuery({
    queryKey: KEY,
    queryFn: () => aiUsageApi.get(),
    enabled: useAuthEnabled(),
    staleTime: 5_000,
    refetchInterval: POLL_MS,
    refetchOnWindowFocus: true,
  });
}

/**
 * The signed-in person's own latest AI calls, one by one, the newest first. Read again the moment a call finishes anywhere in this
 * window (notifyAiUsage: every model call of a streamed answer tells it, not only the answer's end) and when the window comes back
 * into view. Not on a timer: a person's own calls are made here.
 */
export function useAiCalls() {
  const queryClient = useQueryClient();
  useEffect(() => onAiUsage(() => { void queryClient.invalidateQueries({ queryKey: CALLS_KEY }); }), [queryClient]);
  return useQuery({
    queryKey: CALLS_KEY,
    queryFn: () => aiUsageApi.calls(CALLS_SHOWN),
    enabled: useAuthEnabled(),
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

/** The Anthropic account's own spend and usage. Read every few minutes: Anthropic's reports run behind and change slowly. */
export function useAiAccount() {
  return useQuery({
    queryKey: ACCOUNT_KEY,
    queryFn: () => aiUsageApi.account(),
    enabled: useAuthEnabled(),
    staleTime: ACCOUNT_POLL_MS,
    refetchInterval: ACCOUNT_POLL_MS,
    retry: false,
  });
}


/**
 * What a project has cost in AI, in all and for each of its BOMs. Read again when anything in this window spends AI (the chat beside
 * a part, Copilot) and when the window comes back into view; not on a timer, because a project's spend moves only when it is worked on.
 */
export function useProjectAiSpend(projectId: string | undefined) {
  const queryClient = useQueryClient();
  useEffect(() => onAiUsage(() => { void queryClient.invalidateQueries({ queryKey: PROJECT_KEY }); }), [queryClient]);
  const signedIn = useAuthEnabled();
  return useQuery({
    queryKey: [...PROJECT_KEY, projectId],
    queryFn: () => aiUsageApi.project(projectId ?? ""),
    enabled: signedIn && Boolean(projectId),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    retry: false,
  });
}
