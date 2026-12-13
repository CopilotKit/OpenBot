import { useQuery } from "@tanstack/react-query";
import { desktopShell } from "@/lib/desktop/shell";
import { queryClient } from "@/query-client";
import { connectProviderAddress, PROVIDERS_ADDRESS } from "./paths";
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
  return useConnectProviderAddress(enabled, false) !== null;
}

/**
 * Where this person connects one more AI provider, or null where they can't
 * (`useCanConnectProviders`). The model picker's "Connect more providers" goes here.
 *
 * ONE PRESS TO THE CHOOSER, IN THE LIST THEIR RUNS USE. The picker offers the providers of the one
 * list a person's runs use: their own where they have any (OpenBot Cloud), else the organization's.
 * So a provider connected from it is put in that list, and is in the picker beside the others: their
 * own list, or, for whoever may change the organization's and runs on it, the organization's. A
 * person on OpenBot Cloud who can't change the organization's connects their own. The picker once
 * sent everyone to the list of providers, a press short of the chooser.
 *
 * `listed` false is a server older than several connections, whose chooser page can't read a list:
 * there, and inside an OpenBot Desktop that can only change its one connection in place, the list of
 * providers as before.
 */
export function useConnectProviderAddress(
  enabled = true,
  listed = true,
): string | null {
  const connection = useQuery(
    { ...aiConnectionQueryOptions(), enabled },
    queryClient,
  );
  const personal = useQuery(
    { ...personalAiConnectionQueryOptions(), enabled },
    queryClient,
  );
  if (!enabled) return null;
  if (connection.isPending || personal.isPending) return null;
  const own = personal.data?.available === true;
  const editable = connection.data?.editable === true;
  if (!own && !editable)
    return desktopShell() !== null ? PROVIDERS_ADDRESS : null;
  if (!listed) return PROVIDERS_ADDRESS;
  return connectProviderAddress(
    own && (personal.data?.uses === "personal" || !editable)
      ? "personal"
      : "organization",
  );
}
