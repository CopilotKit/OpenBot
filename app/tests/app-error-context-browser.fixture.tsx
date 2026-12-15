import "@/lib/trusted-types";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { reportRoutesOf } from "@/lib/error-context";
import {
  installAppErrorReporting,
  reportAppError,
} from "@/lib/error-reporting";

/**
 * A screen that throws as it draws, under the app's router and its error reporting, for
 * app-error-reporting-browser.test.ts to bundle. As the app's router does (`router.tsx`), the router
 * is handed to the reporting, and the route's error screen reports what it caught, as
 * `ReportedErrorComponent` does. The page is opened at a Bot's address with an ID, a query and a
 * fragment, none of which may reach the report.
 */

installAppErrorReporting();

function BrokenBot(): never {
  throw new TypeError("Failed to draw the Bot's page");
}

function Reported({ error }: { error: Error }) {
  useEffect(() => reportAppError("error_boundary", error), [error]);
  return <p>This page couldn't be shown</p>;
}

const root = createRootRoute({ component: Outlet });
const bot = createRoute({
  getParentRoute: () => root,
  path: "/bots/$botId",
  component: BrokenBot,
  errorComponent: Reported,
});
const router = createRouter({ routeTree: root.addChildren([bot]) });
reportRoutesOf(router);

const element = document.getElementById("root");
if (!element) throw new Error("no root");
createRoot(element).render(<RouterProvider router={router} />);
