import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type LinkOptions, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { addCuratedServerMutationOptions } from "@/lib/apps/mutations";
import { appsQueryOptions } from "@/lib/apps/queries";
import { type Failure, failureOf } from "@/lib/load-failure";
import {
  connectAccountMutationOptions,
  invalidatePlugins,
} from "@/lib/plugins/mutations";
import { useConsentTab } from "@/lib/plugins/consent-tab";
import { connectionsQueryOptions } from "@/lib/plugins/queries";

/**
 * One press of a tile on the personal edition's Connections: add the app if it isn't added yet,
 * then, for an app reached as you, go to its consent screen.
 *
 * Signing in needs an OAuth client to consent against. An app that registers its own (Notion) has
 * one the moment it is added; one that needs a client typed in first (Google Drive) is sent to its
 * page, which is where that is done, already added so the page opens on that step.
 *
 * The same press serves a team edition admin on an app's page under Connections, where `setUp` is
 * Admin's page for the app: that is where its client is typed in.
 */
export function useConnectApp(
  setUp: (key: string) => LinkOptions = (key) => ({
    to: "/connections/$key",
    params: { key },
  }),
) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const add = useMutation(addCuratedServerMutationOptions(queryClient));
  const connect = useMutation(connectAccountMutationOptions("settings"));
  // Embedded in another app's page, the sign-in opens in a tab of its own (lib/plugins/consent-tab.ts).
  const consent = useConsentTab();
  const [pending, setPending] = useState<string | null>(null);
  // The refusal itself, not its words: a hold is drawn calmly (`failureSaid`).
  const [error, setError] = useState<Failure | null>(null);

  const freshServer = async (key: string) =>
    (
      await queryClient.fetchQuery({
        ...appsQueryOptions(),
        staleTime: 0,
      })
    ).find((item) => item.id === key);

  async function run(key: string, action: "connect" | "add") {
    setError(null);
    setPending(key);
    // Claimed on the press: adding the app and asking for its sign-in come first.
    if (action === "connect") consent.claim();
    try {
      if (!(await freshServer(key))) await add.mutateAsync({ key });
      if (action === "add") {
        await invalidatePlugins(queryClient);
        return;
      }
      const server = await freshServer(key);
      if (!server?.hasCredential && !server?.dynamicClient) {
        await navigate(setUp(key));
        return;
      }
      const start = await connect.mutateAsync(key);
      if (start && "authorizationUrl" in start) {
        consent.go(start.authorizationUrl);
        return;
      }
      await queryClient.invalidateQueries({
        queryKey: connectionsQueryOptions().queryKey,
      });
    } catch (thrown) {
      setError(failureOf(thrown, "Couldn't connect that account."));
    } finally {
      // A tab claimed for a press that opened no sign-in (refused, a form first, connected at once).
      consent.drop();
      setPending(null);
    }
  }

  return { run, pending, error };
}
