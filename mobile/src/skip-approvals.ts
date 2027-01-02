/**
 * Skip approvals in one of the person's conversations: whether their Bots act there without asking, and the change of
 * it (getApprovalMode, updateApprovalMode). The server says whether it may be on at all: never in a shared
 * conversation or a task from proactivity, nor where the organization has it off.
 *
 * The screen says what the server last said and never what was only asked for: a conversation must not read as asking
 * again while a Bot there still acts without it. The read is under `approvals`, so it is read again when the person
 * changes it somewhere else, a Bot's settings tool changes it, or an admin turns it off (./live-updates.ts).
 */
import {
  type QueryClient,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { ME, ORGANIZATION_ID } from "./api";
import { updateApprovalMode } from "./api/generated/approvals/approvals";
import { KINDS, queries } from "./queries";
import { conversationSkipChoice } from "./shared-copy/approval-settings-words";
import { pressSaid } from "./unsent";
import { useLoad } from "./use-load";

/** Turn it on or off for one conversation, and hold what the server answers. */
export async function saveConversationSkip(
  client: QueryClient,
  threadId: string,
  on: boolean,
) {
  const saved = await updateApprovalMode(ORGANIZATION_ID, ME, threadId, {
    skipApprovals: on,
  });
  const { queryKey } = queries.conversationSkip(threadId);
  // A read sent before the change must not land after it.
  await client.cancelQueries({ queryKey });
  client.setQueryData(queryKey, saved.skipApprovals ?? null);
  // Turning it on closes the waiting cards it covers.
  void client.invalidateQueries({ queryKey: KINDS.approvals });
}

export type SkipApprovals = {
  on: boolean;
  /** Turned on for the Bot, in every conversation the person has with it. */
  forBot: boolean;
  /** Whether it may be turned on here. */
  available: boolean;
  /** Why it can't be on here, in words; undefined where it can. */
  unavailable?: string;
  saving: boolean;
  error?: string;
  change: (on: boolean) => void;
};

/** What a conversation shows of it, or undefined from an OpenBot without it. */
export function useSkipApprovals(
  threadId: string | undefined,
): SkipApprovals | undefined {
  const client = useQueryClient();
  const skip = useLoad(
    queries.conversationSkip(threadId ?? ""),
    Boolean(threadId),
  ).data;
  const save = useMutation({
    mutationFn: (on: boolean) =>
      saveConversationSkip(client, threadId ?? "", on),
  });
  if (!skip) return undefined;
  // The rule the web's approvals menu and a Bot's settings keep too (shared `conversationSkipChoice`).
  const choice = conversationSkipChoice(skip);
  return {
    on: choice.kind === "choose" && choice.on,
    forBot: choice.kind === "choose" && choice.forBot,
    available: choice.kind === "choose",
    ...(choice.kind === "unavailable" ? { unavailable: choice.why } : {}),
    saving: save.isPending,
    error: save.error
      ? pressSaid(save.error, "Couldn't save your choice. Try again.")
      : undefined,
    change: (on) => {
      if (!save.isPending) save.mutate(on);
    },
  };
}
