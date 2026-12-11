import { useMemo } from "react";
import { isAdmin, type Offers } from "./bot-settings";
import { queries } from "./queries";
import { useLoad } from "./use-load";

/** What a Bot's screens need to know besides the Bot, which doesn't change while they are open. */
export type BotContext = {
  /** The personal edition: one person, nobody to share with. */
  personal: boolean;
  /** Whether the person runs their organization. */
  admin: boolean;
  /** What this OpenBot offers a Bot. Undefined until it has answered. */
  offers?: Offers;
  /** The organization's name, where it is known. */
  organizationName?: string;
};

/**
 * What this OpenBot offers, who the person is in their organization, and its name: read once and shared by every
 * screen that asks, so moving between a Bot's screens reads none of it again. A read that fails leaves its part
 * unknown: the screen offers the least it can, and the server decides every change either way.
 */
export function useBotContext(enabled: boolean): BotContext {
  const deployment = useLoad(queries.deployment(), enabled).data;
  const person = useLoad(queries.me(), enabled).data?.person;
  const organizations = useLoad(queries.organizations(), enabled).data;
  return useMemo(
    () => ({
      personal: deployment?.edition === "personal",
      admin: person ? isAdmin(person.role) : false,
      ...(deployment
        ? {
            offers: {
              isolatedBots: deployment.isolatedBots,
              hostedSignIn: deployment.hostedSignIn,
              partialBotChanges: deployment.partialBotChanges === true,
            },
          }
        : {}),
      organizationName: organizations?.organizations.find(
        (one) => one.id === organizations.currentId,
      )?.name,
    }),
    [deployment, person, organizations],
  );
}
