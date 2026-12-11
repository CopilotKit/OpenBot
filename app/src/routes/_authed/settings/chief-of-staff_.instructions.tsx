import { createFileRoute, redirect } from "@tanstack/react-router";

/** The instructions' old address: they are part of the Chief of Staff's own settings now. */
export const Route = createFileRoute(
  "/_authed/settings/chief-of-staff_/instructions",
)({
  beforeLoad: () => {
    throw redirect({
      to: "/chief-of-staff/settings/instructions",
      replace: true,
    });
  },
});
