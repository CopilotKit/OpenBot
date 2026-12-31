import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { PluginPage } from "@/components/manage/plugin-page";
import { useDropBrokerReturn } from "@/lib/connections/broker-return";
import {
  CONNECT_PRESSED,
  useConnectArrival,
} from "@/lib/connections/connect-press";
import { searchTextEntry } from "@/lib/search-text";

export const Route = createFileRoute("/_authed/admin/plugins/$key")({
  component: RouteComponent,
  /*
   * `?add=instance|token&reconnect=<appId>` is the list of apps to reconnect after a move opening a
   * catalogue entry the organization hasn't added, which needs its instance host or its access token
   * first: that form opens on arrival, and once the app is added the moved app's Reconnect goes on
   * from where it stopped (`/reconnect/<appId>`). Read as text, as every report here is.
   *
   * `?connect=true` is a link asking for the connect: the page lands with its Connect ready, and
   * starts nothing until it is pressed. A card's Connect or Reconnect the shared account, which opens
   * this page in a new tab, leaves its press for that tab, so that press is the whole of it
   * (lib/connections/connect-press.ts). Read once and dropped, so a reload, or coming back from the
   * sign-in, does not start it again.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): { add?: "instance" | "token"; reconnect?: string; connect?: true } => ({
    ...(search.add === "instance" || search.add === "token"
      ? { add: search.add }
      : {}),
    ...searchTextEntry("reconnect", search.reconnect),
    ...(search.connect === true || search.connect === "true"
      ? { connect: true as const }
      : {}),
  }),
});

function RouteComponent() {
  const { key } = Route.useParams();
  const { add, reconnect, connect } = Route.useSearch();
  const navigate = useNavigate();
  // Held for this visit, keyed on the app, and dropped from the address and the state below.
  const arrival = useConnectArrival(
    `/admin/plugins/${key}`,
    key,
    connect === true,
  );
  const { toDrop } = arrival;
  useEffect(() => {
    if (!toDrop) return;
    // No `state`: the press carried in it goes with it.
    void navigate({
      to: "/admin/plugins/$key",
      params: { key },
      search: ({ connect: _c, ...rest }) => rest,
      replace: true,
    });
  }, [toDrop, key, navigate]);
  useDropBrokerReturn();
  return (
    <PluginPage
      connectReady={arrival.ready}
      onAdded={
        reconnect
          ? () =>
              /*
               * Added on the press of this page's form: the moved app's Reconnect goes on from where
               * it stopped, with that press (`CONNECT_PRESSED`).
               */
              void navigate({
                to: "/reconnect/$appId",
                params: { appId: reconnect },
                replace: true,
                state: CONNECT_PRESSED,
              })
          : undefined
      }
      pluginKey={key}
      startAdd={add}
      startConnect={arrival.pressed}
    />
  );
}
