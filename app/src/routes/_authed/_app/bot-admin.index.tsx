import { createFileRoute } from "@tanstack/react-router";
import { BotAdminHome } from "@/components/bot-admin/home";

/** Bot Admin home: every Bot the person looks after, its use over 30 days, and who it's shared with. */
export const Route = createFileRoute("/_authed/_app/bot-admin/")({
  component: BotAdminHome,
});
