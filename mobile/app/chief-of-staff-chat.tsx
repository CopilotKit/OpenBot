import { Redirect, router } from "expo-router";
import { useEffect } from "react";
import { authClient } from "../src/auth";
import { Notice, ScrollScreen } from "../src/components";
import { queries } from "../src/queries";
import { useLoad } from "../src/use-load";

/**
 * The Chief of Staff's conversation, by name rather than by its id: what the morning brief's notification opens
 * (`openbotmobile://chief-of-staff`, src/links.ts), and the Tasks tab's button. It goes on to the conversation itself,
 * in its place, so the way back is where the person came from. A person with no Chief of Staff yet goes to its page,
 * which sets it up; an OpenBot from before Chief of Staff answers that it has none, and the person lands on Tasks.
 */
export default function ChiefOfStaffChat() {
  const { data: session, isPending } = authClient.useSession();
  const state = useLoad(queries.chiefOfStaff(), Boolean(session));
  const set = state.data?.chiefOfStaff;
  const answered = state.data !== undefined;
  useEffect(() => {
    if (!answered) return;
    if (set)
      router.replace({
        pathname: "/conversation",
        params: { channelId: set.conversationId, agentId: set.botId },
      });
    else if (state.data) router.replace("/chief-of-staff");
    else router.replace("/approvals");
  }, [answered, set, state.data]);
  if (!session && !isPending) return <Redirect href="/" />;
  return (
    <ScrollScreen>
      <Notice message={state.error} />
    </ScrollScreen>
  );
}
