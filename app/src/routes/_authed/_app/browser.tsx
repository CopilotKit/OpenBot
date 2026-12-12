import { createFileRoute, redirect } from "@tanstack/react-router";
import { BrowserPage } from "@/components/browser/browser-page";
import { organizationOffersLearning } from "@/lib/learning/queries";

/**
 * The person's own browser, with the OpenBot Recorder in it.
 *
 * `_authed/_app`, beside Bots, Skills and Connections: it is somebody's own, like those, and a browser shown in the
 * page needs the app's full-height pane. Reached from Teach a Bot on the Skills page, which shows only where OpenBot can
 * run a browser for the person.
 *
 * Teach a Bot records a task for Learning, so it is there only where the organization has Learning (`learning` on the
 * deployment); anywhere else its address goes to Skills, where it is opened from.
 */
export const Route = createFileRoute("/_authed/_app/browser")({
  beforeLoad: async ({ context }) => {
    // A router built without the app's context, as some tests build, decides nothing here.
    if (!context.queryClient) return;
    if (!(await organizationOffersLearning(context.queryClient)))
      throw redirect({ to: "/skills" });
  },
  component: BrowserPage,
});
