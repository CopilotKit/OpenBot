import { Redirect, router, useLocalSearchParams } from "expo-router";
import { authClient } from "../src/auth";
import { ItemCard } from "../src/check-ins";
import { NEW_CHECKS_WORDS } from "../src/checks-words";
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
import { useListedConversation } from "../src/use-listed-bots";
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
  // Every Bot this screen names goes through the one rule: the coordinator's is the checks across Bots.
  const names = useListedConversation(redesign, signedIn);
  // Which design it is: the same read useRedesign makes, held in the phone's cache.
  const design = useLoad(queries.deployment(), signedIn);
  if (!session && !isPending) return <Redirect href="/" />;

  // Nothing is named until the design and the coordinator's state are in, so its stored name never
  // shows for a moment before the checks' replaces it. A read that fails counts as in.
  const named =
    names.settled && (design.data !== undefined || Boolean(design.error));
  const value = named ? item.data : undefined;
  const seedOf = (botId: string) =>
    bots.data?.find((bot) => bot.id === botId)?.avatarSeed || undefined;
  const finishOf = (botId: string) =>
    bots.data?.find((bot) => bot.id === botId)?.finish;
  const bot = value
    ? bots.data?.find((one) => one.id === value.botId)
    : undefined;
  const said = bot ? names.shown(bot.id, bot.name) : undefined;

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
          botName={said?.name}
          highlighted
          seedOf={seedOf}
          finishOf={finishOf}
        />
      ) : null}
      {value && bot && said?.checks ? (
        // The checks across Bots raised it: no Bot's orb, and the row opens where the checks are set.
        <Section title="Raised by">
          <Rows>
            <Row
              title={said.name}
              description={NEW_CHECKS_WORDS.whatItIs}
              onPress={() => router.push("/chief-of-staff")}
            />
          </Rows>
        </Section>
      ) : value && bot && said ? (
        <Section title="Raised by">
          <Rows>
            <Row
              leading={
                <BotOrb
                  seed={bot.avatarSeed ?? null}
                  finish={bot.finish}
                  name={said.name}
                  size={32}
                />
              }
              title={said.name}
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
