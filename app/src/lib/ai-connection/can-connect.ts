import { useQuery } from "@tanstack/react-query";
import { desktopShell } from "@/lib/desktop/shell";
import { queryClient } from "@/query-client";
import {
  aiConnectionQueryOptions,
  personalAiConnectionQueryOptions,
} from "./queries";

/**
 * Whether this person can connect an AI provider themselves, in Settings → AI providers: on OpenBot
 * Cloud, where everybody may bring their own; where the organization's connection is theirs to
 * change; or inside OpenBot Desktop, which changes it in place. Anyone else (a member of a team
 * OpenBot whose admin set the AI, in a browser) finds only "Set by your organization" there, so
 * nothing should send them to it. False until both answers are in.
 *
 * On the app's own query client, as the voice controls read theirs, so a picker drawn anywhere
 * (a settings field, a test) needs no provider above it. `enabled` false asks nothing, and is
 * false.
 */
export function useCanConnectProviders(enabled = true): boolean {
  const connection = useQuery(
    { ...aiConnectionQueryOptions(), enabled },
    queryClient,
  );
  const personal = useQuery(
    { ...personalAiConnectionQueryOptions(), enabled },
    queryClient,
  );
  if (!enabled) return false;
  if (connection.isPending || personal.isPending) return false;
  return (
    personal.data?.available === true ||
    connection.data?.editable === true ||
    desktopShell() !== null
  );
}
