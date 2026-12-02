import { createFileRoute } from "@tanstack/react-router";
import { ComponentBotsPage } from "@/components/manage/component-bots-page";

/** `$name_` opts this route out of nesting under `$name.tsx`, so the component's page stays a page. */
export const Route = createFileRoute("/_authed/admin/components/$name_/bots")({
  component: RouteComponent,
});

function RouteComponent() {
  const { name } = Route.useParams();
  return <ComponentBotsPage name={name} />;
}
