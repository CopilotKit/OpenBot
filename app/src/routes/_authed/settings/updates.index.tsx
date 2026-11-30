import { createFileRoute } from "@tanstack/react-router";
import { UpdatesPage } from "@/components/settings/updates-page";
export const Route = createFileRoute("/_authed/settings/updates/")({
  component: UpdatesPage,
});
