import { Redirect, router, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";
import { authClient } from "../src/auth";
import { queries } from "../src/queries";
import { openBotSubthreads } from "../src/subthreads/use-scope";
import { useLoad } from "../src/use-load";
import { useRedesign } from "../src/use-redesign";

/**
 * One Bot's subthreads, at the address a Bot's Subthreads button in the Bots tab used to open. The design shows them
 * in the Subthreads tab, with its title set to that Bot, so this address goes there: links already sent keep landing
 * on that Bot's subthreads.
 *
 * Without the new design the address goes to the tabs, as it always did. Until the phone knows who is signed in and
 * what their OpenBot offers, it waits, so a link opened at launch isn't sent to every Bot's subthreads instead.
 */
export default function BotSubthreads() {
  const { botId } = useLocalSearchParams<{ botId?: string }>();
  const { data: session, isPending } = authClient.useSession();
  const deployment = useLoad(queries.deployment(), Boolean(session));
  const offer = useRedesign();
  const known =
    !isPending &&
    (!session || deployment.data !== undefined || Boolean(deployment.error));
  const shown = known && offer.on && botId ? botId : null;
  useEffect(() => {
    if (shown) openBotSubthreads(shown, (href) => router.replace(href));
  }, [shown]);
  if (!known || shown) return null;
  return <Redirect href="/" />;
}
