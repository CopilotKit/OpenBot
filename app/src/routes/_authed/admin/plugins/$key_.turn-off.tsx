import { createFileRoute } from "@tanstack/react-router";
import { TurnAppOffPage } from "@/components/manage/turn-app-off-page";

/** The page turning a connector off for everyone is confirmed on, opened from its "Offer" switch. */
export const Route = createFileRoute("/_authed/admin/plugins/$key_/turn-off")({
  component: AdminTurnAppOffPage,
});

function AdminTurnAppOffPage() {
  const { key } = Route.useParams();
  return <TurnAppOffPage appId={key} />;
}
