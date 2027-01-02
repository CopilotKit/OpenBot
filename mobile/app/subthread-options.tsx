import { router, useLocalSearchParams } from "expo-router";
import { authClient } from "../src/auth";
import { Notice, ScrollScreen, SheetTitle } from "../src/components";
import { backBotOf } from "../src/main-chat/back-bot";
import {
  barMenuKind,
  chatMenuLabel,
  chatMenuRows,
} from "../src/main-chat/chat-menu";
import { chatPlaceOf } from "../src/main-chat/place";
import { backToBot, runChatRow } from "../src/main-chat/run-chat-row";
import { queries } from "../src/queries";
import { opensAs, useSharedOffered } from "../src/shared-conversation/offered";
import { OptionsList } from "../src/subthreads/options-list";
import { useSubthreadMenu } from "../src/subthreads/use-subthread-menu";
import { useLoad } from "../src/use-load";

/**
 * All subthread options, from a row's menu in Subthreads: the design opens the subthread and shows its whole menu, the
 * same one its bar's more (...) menu has (src/main-chat/chat-menu.ts), so the row's menu opens the subthread and this
 * sheet over it. A system menu can't be opened from code on iOS, so the menu is this sheet: the same rows, in the same
 * order and groups, each doing what it does on the bar (src/main-chat/run-chat-row.ts). A press closes the sheet first.
 */
export default function SubthreadOptions() {
  const { channelId = "" } = useLocalSearchParams<{ channelId: string }>();
  const { data: session } = authClient.useSession();
  const signedIn = Boolean(session && channelId);
  const read = useLoad(queries.conversation(channelId), signedIn);
  const bots = useLoad(queries.bots(), Boolean(session));
  const deployment = useLoad(queries.deployment(), Boolean(session)).data;
  const offered = useSharedOffered(Boolean(session));
  const organizationId = useLoad(queries.organizations(), Boolean(session)).data
    ?.currentId;
  const conversation = read.data?.conversation;
  const place = conversation ? chatPlaceOf(conversation) : null;
  const leadId = place?.lead ?? conversation?.botIds[0];
  /*
   * A subthread, or any other conversation on the list (a shared one started from New chat, an older chat or group):
   * every one has its own rows here, as on its bar (src/main-chat/chat-menu.ts `barMenuKind`).
   * FOUND (1.5 restore, Jan 2027): this sheet drew its own rows only for a subthread, so a shared conversation's had
   * no Leave group, Pin, Rename or Archive.
   */
  const kind = conversation ? barMenuKind(conversation) : "subthread";
  // Where Back goes for this person (the one rule): a Bot of theirs, or none, never somebody else's.
  const back = conversation ? backBotOf(conversation, bots.data) : undefined;
  const own = useSubthreadMenu({
    conversation,
    leadId,
    enabled: kind !== "main",
    leave: () => {
      if (!conversation || !leadId) return;
      if (kind === "subthread" && back) backToBot(conversation, back.id);
      else router.dismissTo("/");
    },
  });
  const label = chatMenuLabel(kind);
  if (!conversation || !leadId)
    return (
      <ScrollScreen>
        <SheetTitle title={label} />
        <Notice message={read.error || bots.error} />
      </ScrollScreen>
    );
  const opens = opensAs(conversation, offered);
  const group = opens !== "one";
  const rows = chatMenuRows({
    kind,
    botName: back?.name ?? null,
    addPeople: offered && !group && own.input?.task !== true,
    files: deployment?.conversationFiles === true,
    group,
    shared: opens === "shared",
    ...(own.input ? { subthread: own.input } : {}),
  });
  return (
    <ScrollScreen className="gap-3">
      <SheetTitle title={label} />
      <OptionsList
        label={label}
        rows={rows}
        onPress={(row) => {
          router.back();
          runChatRow(row, {
            conversation,
            leadId: back?.id ?? leadId,
            runOwn: own.run,
            appUrl: deployment?.appUrl,
            organizationId,
            shared: opens === "shared",
          });
        }}
      />
    </ScrollScreen>
  );
}
