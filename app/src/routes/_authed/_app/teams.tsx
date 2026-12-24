import { createFileRoute, redirect } from "@tanstack/react-router";

/** Teams moved into Settings, next to the organization they are part of. Old links still land there. */
export const Route = createFileRoute("/_authed/_app/teams")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/teams", replace: true });
  },
});
