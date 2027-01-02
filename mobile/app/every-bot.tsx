import { Redirect, router } from "expo-router";
import { AccountRow } from "../src/account/account-list";
import { EVERY_BOT_PAGE } from "../src/account/every-bot";
import { authClient } from "../src/auth";
import { ScrollScreen } from "../src/components";
import { queries } from "../src/queries";
import { redesignOffer } from "../src/redesign";
import { useLoad } from "../src/use-load";

/**
 * Every Bot, in the new design, opened from Account's Your Bots: what is set once for all of a person's Bots, each a
 * row that opens the screen that already sets it, as the web app's Every Bot page does (../src/account/every-bot.ts
 * lists them). Without the new design these rows are Account's own, so its address goes to the tabs, once this
 * OpenBot has said so.
 */
export default function EveryBot() {
  const { data: session } = authClient.useSession();
  const deployment = useLoad(queries.deployment(), Boolean(session));
  if (deployment.data && !redesignOffer(deployment.data).on)
    return <Redirect href="/" />;
  return (
    <ScrollScreen className="gap-0 px-0 pt-2">
      {EVERY_BOT_PAGE.map((part) => (
        <AccountRow
          key={part.title}
          icon={part.icon}
          title={part.title}
          onPress={() => router.push(part.href)}
        />
      ))}
    </ScrollScreen>
  );
}
