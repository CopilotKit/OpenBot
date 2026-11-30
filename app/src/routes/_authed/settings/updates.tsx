import { createFileRoute, Outlet } from "@tanstack/react-router";
export const Route = createFileRoute("/_authed/settings/updates")({
  component: Outlet,
});
