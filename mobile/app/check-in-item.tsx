import { Redirect, router, useLocalSearchParams } from "expo-router";
import { authClient } from "../src/auth";
import { ItemCard } from "../src/check-ins";
import {
  BotOrb,
  Notice,
  Row,
  Rows,
  ScrollScreen,
  Section,
} from "../src/components";
import { InboxSearchHeader } from "../src/inbox/inbox-search";
import { queries } from "../src/queries";
import { useLoad } from "../src/use-load";
import { usePull } from "../src/use-pull";
import { useRedesign } from "../src/use-redesign";

/**
 * One thing a Bot's Proactivity raised, on its own: where a notification about it opens, as Slack's and Gemini's open
 * the one thing they were about. It shows the item as it stands now, so a notification tapped after the item was
 * worked on, hidden or cleared says what became of it instead of asking again.
 */
export default function CheckInItemScreen() {
  const { itemId = "" } = useLocalSearchParams<{ itemId: string }>();
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session && itemId);
  const item = useLoad(queries.checkInItem(itemId), signedIn);
  const bots = useLoad(queries.bots(), signedIn);
  const pull = usePull(item.refresh, bots.refresh);
  // In the new design a finding is a page of Inbox, and its bar ends in the Inbox's Search, as the design's does.
  const redesign = useRedesign(Boolean(session)).on;
  if (!session && !isPending) return <Redirect href="/" />;

  const value = item.data;
  const seedOf = (botId: string) =>
    bots.data?.find((bot) => bot.id === botId)?.avatarSeed || undefined;
  const finishOf = (botId: string) =>
    bots.data?.find((bot) => bot.id === botId)?.finish;
  const bot = value
    ? bots.data?.find((one) => one.id === value.botId)
    : undefined;

  return (
    <ScrollScreen
      refreshing={pull.refreshing}
      onRefresh={pull.onRefresh}
      className="gap-6"
    >
      {redesign ? <InboxSearchHeader /> : null}
      <Notice message={item.error} />
      {value ? (
        <ItemCard
          item={value}
          botName={bot?.name}
          highlighted
          seedOf={seedOf}
          finishOf={finishOf}
        />
      ) : null}
      {value && bot ? (
        <Section title="Raised by">
          <Rows>
            <Row
              leading={
                <BotOrb
                  seed={bot.avatarSeed ?? null}
                  finish={bot.finish}
                  name={bot.name}
                  size={32}
                />
              }
              title={bot.name}
              description="Its Proactivity, what it has learned, and what else it raised"
              onPress={() =>
                router.push({
                  pathname: "/bot-proactivity",
                  params: { botId: bot.id },
                })
              }
            />
          </Rows>
        </Section>
      ) : null}
    </ScrollScreen>
  );
}
