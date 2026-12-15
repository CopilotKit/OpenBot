import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { appsQueryOptions } from "@/lib/apps/queries";
import { confirmBrokeredConnectionMutationOptions } from "./mutations";
import { fromDirectory } from "./provider-vocabulary";
import { connectionsQueryOptions, personalConnections } from "./queries";

/** How often the tab asks whether the account is listed yet, while it waits. */
const ASK_EVERY_MS = 2000;

/**
 * Where an app's sign-in came back to, when the app's own page is not drawn (onboarding's tab, see
 * `ConnectedTab`): the confirm that page runs on arrival, and whether the account is now listed.
 *
 * THE RETURN PROVES NOTHING BY ITSELF. A brokered app's account is asked of the vendor once, with
 * the same write the app's page makes (`confirmBrokeredConnectionMutationOptions`), and that write
 * is what records it. Any other app's sign-in was recorded by the server's own callback, so it is
 * only read. `app` null is a sign-in that came back failed.
 */
export function useConfirmReturnedConnection(app: string | null): {
  state: "confirming" | "connected" | "failed";
} {
  const queryClient = useQueryClient();
  const apps = useQuery({ ...appsQueryOptions(), enabled: app !== null });
  const server = apps.data?.find((each) => each.id === app);
  const brokered =
    server !== undefined &&
    fromDirectory(server) &&
    server.accountMode !== "shared";
  const confirm = useMutation(
    confirmBrokeredConnectionMutationOptions(queryClient),
  );
  const asked = useRef(false);
  const ask = confirm.mutate;
  useEffect(() => {
    if (!app || !brokered || asked.current) return;
    asked.current = true;
    ask(app);
  }, [app, brokered, ask]);

  const failed =
    app === null ||
    apps.isError ||
    confirm.isError ||
    confirm.data?.connected === false;
  const listedIn = (rows: Parameters<typeof personalConnections>[0]) =>
    personalConnections(rows).some(
      (row) => row.serverId === app && row.revoked !== true,
    );
  const connections = useQuery({
    ...connectionsQueryOptions(),
    enabled: app !== null,
    // Only while the account is on its way: not once it is listed, and not once it failed.
    refetchInterval: (query) =>
      failed || listedIn(query.state.data?.connections ?? [])
        ? false
        : ASK_EVERY_MS,
  });
  const listed = listedIn(connections.data?.connections ?? []);
  if (listed) return { state: "connected" };
  if (failed) return { state: "failed" };
  return { state: "confirming" };
}
