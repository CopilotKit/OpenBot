import { createFileRoute, redirect } from "@tanstack/react-router";

/** A team's page moved into Settings with Teams. Old links still land on it. */
export const Route = createFileRoute("/_authed/_app/teams_/$teamId")({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/settings/teams/$teamId",
      params: { teamId: params.teamId },
      replace: true,
    });
  },
});
