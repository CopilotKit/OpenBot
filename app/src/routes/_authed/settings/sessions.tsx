import { createFileRoute } from "@tanstack/react-router";
import { SessionsPage } from "@/components/settings/sessions";

export const Route = createFileRoute("/_authed/settings/sessions")({
  component: SessionsPage,
});
