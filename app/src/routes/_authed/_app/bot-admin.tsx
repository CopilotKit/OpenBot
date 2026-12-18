import { createFileRoute, redirect } from "@tanstack/react-router";
import { BotAdminFrame } from "@/components/bot-admin/layout";
import { botAdminOffered } from "@/lib/bot-admin/queries";

/**
 * Bot Admin: where the people who look after Bots set them up, share them and see how they are
 * used. Only where the organization has it (getDeployment's `botAdmin`); anywhere else its address
 * opens Bots, as it did before Bot Admin existed. Closed when unsure: a failed read is a no.
 *
 * Its sidebar and page are `BotAdminFrame`.
 */
export const Route = createFileRoute("/_authed/_app/bot-admin")({
  beforeLoad: async ({ context }) => {
    if (!(await botAdminOffered(context.queryClient)))
      throw redirect({ to: "/bots", replace: true });
  },
  component: BotAdminFrame,
});
