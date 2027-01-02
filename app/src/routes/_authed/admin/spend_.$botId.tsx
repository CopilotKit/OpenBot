import { createFileRoute } from "@tanstack/react-router";
import { BotSpendLimitPage } from "@/components/org-pages/bot-spend-limit-page";

/** Admin settings, Monthly spend, one Bot: its spend this month and the limit an admin sets. */
export const Route = createFileRoute("/_authed/admin/spend_/$botId")({
  component: SpendLimit,
});

function SpendLimit() {
  const { botId } = Route.useParams();
  return <BotSpendLimitPage botId={botId} />;
}
