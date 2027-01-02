import { useMutation, useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import * as React from "react";
import {
  addCuratedServerMutationOptions,
  addDirectoryAppMutationOptions,
  addServerByUrlMutationOptions,
} from "@/lib/apps/mutations";
import {
  appsQueryOptions,
  catalogueQueryOptions,
  directoryAppsQueryOptions,
} from "@/lib/apps/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { CONNECT_PRESSED, useKeptPress } from "@/lib/connections/connect-press";
import { appPageReads } from "@/lib/connections/open-app-page";
import { useAppsOpen } from "@/lib/enterprise/apps-open";
import { cloudAppFor } from "@/lib/moves/moved-apps";
import { markReconnectReturn, useMovedApps } from "@/lib/moves/use-moved-apps";
import { readSettled } from "@/lib/settled-read";
import { queryClient } from "@/query-client";
import { ReconnectList } from "./reconnect";

/**
 * Connect one moved app again: remembers the reconnect list as where to come back to, then opens
 * the app's own page here, which offers the way back and takes the person back once it is connected.
 * The page starts the connect as it opens: the sign-in, or the key form. So Reconnect is one press,
 * never Reconnect and then the page's own Connect.
 *
 * `$appId` is the app as the move named it, which is not always its id here (`cloudAppFor`). An app
 * the organization hasn't added yet is added first when the person may add apps (an admin, or anybody
 * while apps are open), the way its own page adds it, whatever kind it is:
 * - one the directory lists, from the directory;
 * - an entry of OpenBot's own catalogue, from the catalogue, or, where it needs its instance host or
 *   its access token typed first, on the catalogue entry's own page with that form open, which comes
 *   back here once it's added;
 * - an app an import from another assistant named by its address, which OpenBot couldn't add then
 *   (it couldn't be reached, say), at that address;
 * - anything else is a server the person added by its address on their computer: Add custom MCP,
 *   with its name filled in, which comes back to the list once it's added.
 * Anybody else, or an add that is refused, goes back to the list, whose row says what is needed,
 * in the server's own words where it gave them.
 * Never an "App not found" page, and never home.
 *
 * A plain path with no search, because OpenBot Desktop opens it too, straight from its move screen,
 * and Desktop opens only plain paths. The list's Reconnect buttons use the same path.
 *
 * OPENING IT ADDS AND STARTS NOTHING; THE PRESS DOES. All of the above runs only for the list's
 * Reconnect (or the form that just added the app), whose press comes in router state
 * (`CONNECT_PRESSED`), which a link can't carry, or kept across a sign-in on the way here
 * (`useKeptPress`). A link (Desktop's move screen, one pasted from
 * elsewhere) lands on the list with this app's Reconnect focused, and that press goes on from here.
 */
export const Route = createFileRoute("/_authed/_app/reconnect_/$appId")({
  component: ReconnectOne,
});

function ReconnectOne() {
  const { appId } = Route.useParams();
  const carried = useRouterState({
    select: (state) => state.location.state.connectPressed === true,
  });
  // Or kept across a sign-in or a gate between the list's Reconnect and here.
  const kept = useKeptPress(`/reconnect/${appId}`);
  const pressed = carried || kept;
  // A link, not a press: the list, with this app's Reconnect ready.
  if (!pressed) return <ReconnectList ready={appId} />;
  return <ReconnectPressed appId={appId} />;
}

function ReconnectPressed({ appId }: { appId: string }) {
  React.useState(() => markReconnectReturn(appId));
  const navigate = useNavigate();
  const apps = useQuery(appsQueryOptions());
  const user = useQuery(currentUserQueryOptions());
  const moved = useMovedApps();
  const add = useMutation(addDirectoryAppMutationOptions(queryClient));
  const addCatalogue = useMutation(
    addCuratedServerMutationOptions(queryClient),
  );
  const addAtAddress = useMutation(addServerByUrlMutationOptions(queryClient));
  const started = React.useRef(false);

  const here = apps.data ? cloudAppFor(appId, apps.data) : undefined;
  const admin = isOrganizationAdmin(user.data?.role);
  // An admin adds it, and so does anybody while apps are open.
  const appsOpen = useAppsOpen();
  const mayAdd = admin || appsOpen === true;
  const onList = moved.apps.find((app) => app.appId === appId);
  // The move's name for it, which the directory is searched by, and which the form fills in.
  const name = onList?.appName ?? appId;
  /*
   * The address an import named it by, where OpenBot couldn't add it then (it couldn't be reached,
   * say): it is added at that address now, never looked for by its name again.
   */
  const address = onList?.address;
  // Asked only of somebody about to add an app the organization hasn't: is it one OpenBot lists?
  const lookUp = apps.isSuccess && !here && mayAdd && moved.ready && !address;
  const directory = useQuery({
    ...directoryAppsQueryOptions(name),
    enabled: lookUp,
  });
  const catalogue = useQuery({ ...catalogueQueryOptions(), enabled: lookUp });

  React.useEffect(() => {
    if (started.current || !readSettled(apps) || !readSettled(user)) return;
    // Back to the list, whose row says why: the server's own words where it gave them.
    const back = (said?: unknown) =>
      void navigate({
        to: "/reconnect",
        search: { notAdded: appId },
        replace: true,
        ...(typeof said === "string" && said
          ? { state: { reconnectRefused: said } }
          : {}),
      });
    /*
     * With the press carried on (`CONNECT_PRESSED`), so the page starts the connect: one Reconnect
     * is the whole press. The page opens once it has something to draw (`appPageReads`), and the
     * list stays until then.
     */
    const open = (key: string) =>
      void appPageReads(queryClient)
        .catch(() => undefined)
        .then(() =>
          navigate({
            to: "/connections/$key",
            params: { key },
            state: CONNECT_PRESSED,
            replace: true,
          }),
        );
    if (apps.error) {
      started.current = true;
      return back();
    }
    if (here) {
      started.current = true;
      return open(here.id);
    }
    // A member waits to know whether apps are open, which decides whether they add it.
    if (!admin && appsOpen === undefined) return;
    if (!mayAdd) {
      started.current = true;
      return back();
    }
    if (!moved.ready) return;
    /*
     * An app an import named by its address: added there now, and its page opened with its connect
     * started. One that still can't be reached, or is refused, comes back to the list, whose row
     * says why and offers Try again. A key it needs, or an allowlist that doesn't name it, is a step
     * Add custom MCP offers, so that form opens with its name and address filled in.
     */
    if (address) {
      started.current = true;
      /*
       * Just for the person, as the import adds what it can and as Add custom MCP offers by default:
       * an app they used on their own elsewhere is never added for everyone unasked. Always said, as
       * the server reads it left out as everyone for an admin (lib/audience.ts).
       */
      return addAtAddress.mutate(
        { title: name, url: address, visibility: "private" },
        {
          onSuccess: (outcome) => {
            if (outcome.added) return open(outcome.server.id);
            if (outcome.serverId) return open(outcome.serverId);
            if (outcome.code)
              return void navigate({
                to: "/connections/new",
                search: { title: name, url: address, reconnect: appId },
                replace: true,
              });
            back(outcome.error.message);
          },
          onError: back,
        },
      );
    }
    if (!readSettled(directory) || !readSettled(catalogue)) return;
    started.current = true;
    if (directory.error || catalogue.error) return back();
    const listed = directory.data.find(
      (entry) => entry.id === `directory:${appId}`,
    );
    /*
     * The directory names the app its entry was added as (`appId`), which is how an app added as its
     * sign-in is found when its id says nothing of the key app the move named. Here already: open it.
     */
    if (listed?.appId) return open(listed.appId);
    if (listed)
      return add.mutate(
        { directoryEntryId: `directory:${appId}` },
        { onSuccess: open, onError: back },
      );
    const entry = (catalogue.data ?? []).find((item) => item.key === appId);
    // OpenBot's own catalogue: what it needs typed first opens on its own page, else it's added now.
    if (entry) {
      const needs = entry.perInstance
        ? ("instance" as const)
        : entry.auth === "deployment-bearer"
          ? ("token" as const)
          : null;
      // Typed on Admin's page for it, so an admin's; anybody else is sent back to the list.
      if (needs && !admin) return back();
      if (needs)
        return void navigate({
          to: "/admin/plugins/$key",
          params: { key: entry.key },
          search: { add: needs, reconnect: appId },
          replace: true,
        });
      return addCatalogue.mutate(
        { key: entry.key },
        { onSuccess: (app) => open(app.id), onError: back },
      );
    }
    navigate({
      to: "/connections/new",
      search: { title: name, reconnect: appId },
      replace: true,
    });
  }, [
    apps,
    user,
    moved.ready,
    directory,
    catalogue,
    here,
    admin,
    appsOpen,
    mayAdd,
    name,
    add,
    addCatalogue,
    addAtAddress,
    address,
    appId,
    navigate,
  ]);

  // The list stays on screen with this app's row saying it is under way.
  return <ReconnectList working={appId} />;
}
