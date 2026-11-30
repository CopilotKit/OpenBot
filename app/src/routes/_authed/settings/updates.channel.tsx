import { createFileRoute } from "@tanstack/react-router";
import { UpdateChannelPage } from "@/components/settings/update-channel-page";
export const Route = createFileRoute("/_authed/settings/updates/channel")({
  component: UpdateChannelPage,
});
