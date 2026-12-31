import { Redirect, router, Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { authClient } from "../src/auth";
import { Notice, Screen } from "../src/components";
import { queries } from "../src/queries";
import { SubthreadList } from "../src/subthreads/list";
import { useLoad } from "../src/use-load";
import { useRedesign } from "../src/use-redesign";

/**
 * One Bot's subthreads, in the new design: what the Subthreads button on a Bot's row in the Bots tab opens, as the
 * design's "Subthreads for {Bot}". The same list as the Subthreads tab, Pinned, For review and Subthreads, with only
 * that Bot's; its title is the Bot's name and Back returns to the Bots tab.
 *
 * Without the new design there is no such screen: its address goes to the tabs.
 */
export default function BotSubthreads() {
  const { botId } = useLocalSearchParams<{ botId?: string }>();
  const { data: session } = authClient.useSession();
  const offer = useRedesign();
  const bots = useLoad(queries.bots(), Boolean(session));
  const [error, setError] = useState("");
  if (!offer.on || !botId) return <Redirect href="/" />;
  const bot = bots.data?.find((one) => one.id === botId);
  return (
    <Screen>
      <Stack.Screen options={{ title: bot?.name ?? "" }} />
      <SubthreadList
        offer={offer}
        botId={botId}
        working={Boolean(session)}
        wide={false}
        open={null}
        onOpen={(channelId) =>
          router.push({ pathname: "/conversation", params: { channelId } })
        }
        onFirst={() => {}}
        query=""
        searchOpen={false}
        setError={setError}
        notices={error ? <Notice message={error} /> : undefined}
        refreshOrganizations={async () => {}}
      />
    </Screen>
  );
}
