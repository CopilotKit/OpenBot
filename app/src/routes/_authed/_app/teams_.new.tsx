import { createFileRoute, redirect } from "@tanstack/react-router";

/** New team moved into Settings with Teams. Old links still land on it. */
export const Route = createFileRoute("/_authed/_app/teams_/new")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/teams/new", replace: true });
  },
});
